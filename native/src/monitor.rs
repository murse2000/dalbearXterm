use anyhow::Result;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    mem::{size_of, zeroed},
};
use windows_sys::Wdk::System::Threading::NtQueryInformationProcess;
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::*,
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::{
            GetProcessHandleCount, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

// ProcessConsoleHostProcess의 하위 두 비트는 플래그다. 연결된 콘솔만 인정한다.
fn console_pid(value: usize) -> Option<u32> {
    let pid = (value & !3) as u32;
    (value & 1 != 0 && pid != 0).then_some(pid)
}

fn console_host(pid: u32) -> Option<u32> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut value = 0usize;
        let status = NtQueryInformationProcess(
            h,
            49,
            std::ptr::addr_of_mut!(value).cast(),
            size_of::<usize>() as u32,
            std::ptr::null_mut(),
        );
        CloseHandle(h);
        if status < 0 {
            return None;
        }
        console_pid(value)
    }
}

fn ticks(t: FILETIME) -> u64 {
    ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64
}

// 스냅샷에서 필요한 프로세스만 열고 명령줄과 환경 변수는 읽지 않는다.
fn sample(pid: u32) -> Option<(u64, u64, Option<usize>, Option<u32>)> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let (mut start, mut end, mut kernel, mut user) = zeroed();
        let ok = GetProcessTimes(h, &mut start, &mut end, &mut kernel, &mut user);
        let mut mem: PROCESS_MEMORY_COUNTERS = zeroed();
        let ram =
            (K32GetProcessMemoryInfo(h, &mut mem, size_of::<PROCESS_MEMORY_COUNTERS>() as u32)
                != 0)
                .then_some(mem.WorkingSetSize);
        let mut count = 0;
        let handles = (GetProcessHandleCount(h, &mut count) != 0).then_some(count);
        CloseHandle(h);
        (ok != 0).then_some((
            ticks(start),
            (ticks(kernel) + ticks(user)) / 10000,
            ram,
            handles,
        ))
    }
}

pub type Tracked = HashMap<u32, (u64, String)>;

pub fn snapshot(
    mut roots: HashMap<u32, String>,
    tracked: &mut Tracked,
    filter: &Value,
) -> Result<Value> {
    let mut entries = HashMap::new();
    unsafe {
        let h = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if h == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().into());
        }
        let mut e: PROCESSENTRY32W = zeroed();
        e.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(h, &mut e);
        while ok != 0 {
            let len = e
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..len]);
            entries.insert(e.th32ProcessID, (e.th32ParentProcessID, name, e.cntThreads));
            ok = Process32NextW(h, &mut e);
        }
        CloseHandle(h);
    }
    anyhow::ensure!(!entries.is_empty(), "프로세스 목록을 읽지 못했습니다.");
    roots.insert(std::process::id(), "백엔드".into());
    // 셸이 사라져도 앞서 관찰한 자식은 실제로 종료될 때까지 추적한다.
    let previous = std::mem::take(tracked);
    let mut rows = Vec::new();
    let mut hosts: Option<HashSet<u32>> = None;
    for (&pid, (parent, name, threads)) in &entries {
        let mut ancestor = pid;
        let mut tab = None;
        for _ in 0..32 {
            if let Some(id) = roots.get(&ancestor) {
                tab = Some(id.clone());
                break;
            }
            let Some((next, _, _)) = entries.get(&ancestor) else {
                break;
            };
            if *next == 0 || *next == ancestor {
                break;
            }
            ancestor = *next;
        }
        let lower = name.to_ascii_lowercase();
        let app = matches!(lower.as_str(), "dalbearxterm.exe" | "dalbear-backend.exe");
        let console = matches!(
            lower.as_str(),
            "conhost.exe" | "node.exe" | "pwsh.exe" | "powershell.exe" | "cmd.exe" | "codex.exe"
        );
        let selected = filter["pid"] == pid
            || filter["processName"]
                .as_str()
                .is_some_and(|s| name.eq_ignore_ascii_case(s));
        if !selected && tab.is_none() && !app && !console && !previous.contains_key(&pid) {
            continue;
        }
        let Some((start, cpu, ram, handles)) = sample(pid) else {
            continue;
        };
        // 부모 PID가 재사용된 경우에도 원래 부모는 이미 종료됐다.
        let missing_parent = *parent != 0
            && (!entries.contains_key(parent) || sample(*parent).is_some_and(|p| p.0 > start));
        // 실행기가 끝나도 자신의 백엔드가 살아 있는 창은 정상이다. PID 재사용도 확인한다.
        let active_gui = missing_parent
            && lower == "dalbearxterm.exe"
            && entries.iter().any(|(&child, (ppid, exe, _))| {
                *ppid == pid
                    && exe.eq_ignore_ascii_case("dalbear-backend.exe")
                    && sample(child).is_some_and(|p| p.0 >= start)
            });
        // 부모가 사라진 콘솔이 있을 때만 스냅샷당 한 번 연결된 클라이언트를 조사한다.
        let active_console = missing_parent
            && lower == "conhost.exe"
            && hosts
                .get_or_insert_with(|| entries.keys().copied().filter_map(console_host).collect())
                .contains(&pid);
        let orphan = missing_parent && !active_gui && !active_console;
        if let Some((created, label)) = previous.get(&pid)
            && *created == start
        {
            tab = Some(label.clone());
        }
        if let Some(label) = &tab {
            tracked.insert(pid, (start, label.clone()));
        }
        if !selected && tab.is_none() && !app && !orphan {
            continue;
        }
        rows.push(
            json!({"pid":pid,"parent":parent,"name":name,"threads":threads,"tab":tab,
            "start":start.to_string(),"cpu":cpu,"ram":ram,"handles":handles,"orphan":orphan}),
        );
    }
    Ok(json!({"rows":rows,"cores":std::thread::available_parallelism().map_or(1, |n| n.get())}))
}

#[test]
fn distinguishes_console_clients_from_parent_flags() {
    assert_eq!(console_pid(26697), Some(26696));
    assert_eq!(console_pid(30462), None);
    assert_eq!(console_pid(0), None);
}

#[test]
fn snapshots_identify_backend_and_measure_handles() {
    let mut tracked = Tracked::new();
    let value = snapshot(HashMap::new(), &mut tracked, &Value::Null).unwrap();
    let row = value["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["pid"] == std::process::id())
        .unwrap();
    assert_eq!(row["tab"], "백엔드");
    assert!(row["handles"].as_u64().unwrap() > 0);
    assert!(row["ram"].as_u64().unwrap() > 0);
}
