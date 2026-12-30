use super::*;

type WriteRequest = (Vec<u8>, oneshot::Sender<Result<()>>);

// Keep blocking ConPTY I/O off the runtime. The reader and cancellation must
// still make progress when the shell stops accepting input.
fn writer_queue(
    mut writer: impl Write + Send + 'static,
    stop: CancellationToken,
) -> io::Result<mpsc::Sender<WriteRequest>> {
    let (send, mut queue) = mpsc::channel::<WriteRequest>(16);
    std::thread::Builder::new()
        .name("pty-write".into())
        .spawn(move || {
            while let Some((data, reply)) = queue.blocking_recv() {
                if stop.is_cancelled() {
                    break;
                }
                if reply.is_closed() {
                    continue;
                }
                let _ = reply.send(writer.write_all(&data).map_err(Into::into));
            }
        })?;
    Ok(send)
}

// The GUI's outer job survives tab disconnects. Give each shell its own nested job.
fn shell_job() -> io::Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::JobObjects::*;
    unsafe {
        let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::addr_of!(limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

pub(super) async fn local(
    session: &Session,
    cols: u16,
    rows: u16,
    show_ipv4: bool,
    profile: &serde_json::Value,
    mut rx: mpsc::Receiver<Request>,
    ready: &mut Option<oneshot::Sender<Result<()>>>,
) -> Result<()> {
    let size = |cols, rows| PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    };
    let pair = native_pty_system().openpty(size(cols, rows))?;
    let mut command = CommandBuilder::new("powershell.exe");
    command.arg("-NoLogo");
    let startup_script = profile["startupScript"].as_str();
    if let Some(env) = profile["environment"].as_str() {
        for line in env.lines() {
            if let Some((key, value)) = line.split_once('=') {
                command.env(key, value);
            }
        }
    }
    let init = if show_ipv4 {
        // 요청의 문자열과 관계없이 새 로컬 셸에서 고정 조회만 실행한다.
        command.arg("-NoProfile");
        concat!(
            "Write-Output 'Local IPv4'; ",
            "$connections = Get-NetIPConfiguration | Where-Object { ",
            "$_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway }; ",
            "if ($connections) { $connections | Select-Object InterfaceAlias, ",
            "@{Name='IPv4';Expression={$_.IPv4Address.IPAddress -join ', '}} | Format-Table -AutoSize } ",
            "else { Write-Output '(No active interface with an IPv4 default gateway)' }",
        )
    } else if let Some(script) = startup_script {
        ensure!(
            Path::new(script).is_file(),
            "PowerShell 시작 스크립트 파일을 찾을 수 없습니다."
        );
        command.env("DALBEAR_XTERM_STARTUP_SCRIPT", script);
        // 파일 경로를 명령 문자열에 넣지 않고 현재 셸에 스크립트를 불러온다.
        command.arg("-NoProfile");
        "$dalbearScript = $env:DALBEAR_XTERM_STARTUP_SCRIPT; Remove-Item Env:DALBEAR_XTERM_STARTUP_SCRIPT; . $dalbearScript"
    } else {
        ""
    };
    // Windows PowerShell의 외부 프로그램 입출력을 이 탭에서만 BOM 없는 UTF-8로 맞춘다.
    // 저장한 시작 스크립트에서 별도로 지정한 인코딩은 그대로 유지한다.
    command.args(["-NoExit", "-Command"]);
    command.arg(format!(
        "$OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::InputEncoding = $OutputEncoding; [Console]::OutputEncoding = $OutputEncoding; {init}"
    ));
    if let Some(cwd) = profile["cwd"].as_str() {
        ensure!(Path::new(cwd).is_dir(), "시작 폴더를 찾지 못했습니다.");
        command.cwd(cwd);
    } else if let Some(home) = std::env::var_os("USERPROFILE") {
        command.cwd(home);
    }
    let mut reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;
    let job = Arc::new(shell_job()?);
    let _ = session.job.set(Arc::downgrade(&job));
    let mut child = pair.slave.spawn_command(command)?;
    let assigned = child.as_raw_handle().is_some_and(|handle| unsafe {
        windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(
            job.as_raw_handle(),
            handle,
        ) != 0
    });
    if !assigned {
        let error = io::Error::last_os_error();
        let _ = child.kill();
        return Err(error).context("PowerShell 프로세스 그룹을 만들 수 없습니다.");
    }
    if let Some(pid) = child.process_id() {
        let _ = session.shell_pid.set(pid);
    }
    drop(pair.slave);
    let writes = writer_queue(writer, session.stop.clone())?;
    let (send, mut output) = mpsc::channel(8);
    std::thread::spawn(move || {
        let mut buf = [0; 32768];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || send.blocking_send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    connected(session, ready.take().unwrap());
    loop {
        tokio::select! {
            _ = session.stop.cancelled() => { let _ = child.kill(); break; },
            chunk = output.recv() => match chunk { Some(chunk) => session.output(&chunk, true).await, None => break },
            Some((op, reply, _)) = rx.recv() => {
                if reply.is_closed() { continue; }
                let result = match op {
                    Operation::Write(data) => {
                        if let Err(err) = writes.try_send((data, reply)) {
                            let (_, reply) = err.into_inner();
                            let _ = reply.send(Err(anyhow::anyhow!("PowerShell 송신 대기열이 가득 찼거나 닫혔습니다.")));
                        }
                        continue;
                    }
                    Operation::Resize(cols, rows) => pair.master.resize(size(cols, rows)),
                    _ => Err(anyhow::anyhow!("시리얼 세션에서만 사용할 수 있습니다.")),
                };
                let _ = reply.send(result);
            }
        }
    }
    drop(job);
    drop(output);
    if let Some(status) = child.try_wait()? {
        ensure!(
            status.success() || session.stop.is_cancelled(),
            "로컬 셸 종료 코드: {}",
            status.exit_code()
        );
    }
    drop(writes);
    Ok(())
}

#[tokio::test]
async fn queued_stale_writes_are_not_sent() {
    let (read, mut received) = mpsc::unbounded_channel();
    struct Capture(mpsc::UnboundedSender<Vec<u8>>);
    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.send(buf.to_vec()).unwrap();
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let queue = writer_queue(Capture(read), CancellationToken::new()).unwrap();
    let (stale, rx) = oneshot::channel();
    drop(rx);
    queue.send((vec![1], stale)).await.unwrap();
    let (reply, rx) = oneshot::channel();
    queue.send((vec![2], reply)).await.unwrap();
    rx.await.unwrap().unwrap();
    assert_eq!(received.recv().await.unwrap(), vec![2]);
}
