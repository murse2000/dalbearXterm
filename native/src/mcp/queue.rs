use super::{
    Arc, Bridge, CancellationToken, HashMap, Mutex, Value, emit, forward, json, tool_result,
};
use anyhow::{Result, ensure};
use std::path::Path;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

// A wait must not consume the last slot needed to inspect or stop the job.
// The app shares these limits across clients. Each stdio process is bounded too.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Lane {
    Action,
    Wait,
    Status,
    Cancel,
}

impl Lane {
    pub fn for_tool(tool: &str) -> Self {
        match tool {
            "cancel_command" | "cancel_job" => Self::Cancel,
            "get_terminal_state"
            | "list_tabs"
            | "list_jobs"
            | "get_job_output"
            | "get_workflow_status"
            | "get_context"
            | "list_events"
            | "read_live_output"
            | "read_shared_output"
            | "search_output" => Self::Status,
            "wait_for_job" | "wait_for_event" | "wait_for_output" | "wait_for_device"
            | "wait_for_agent" | "wait_for_pattern" | "monitor_process" => Self::Wait,
            _ => Self::Action,
        }
    }
    pub const fn limit(self) -> usize {
        match self {
            Self::Action => 12,
            Self::Wait | Self::Status => 8,
            Self::Cancel => 4,
        }
    }
    pub fn busy(self) -> &'static str {
        match self {
            Self::Action => {
                "처리 중인 앱 요청이 많습니다. 승인 대기 항목과 실행 중인 작업을 확인하세요. 새 요청은 실행되지 않았습니다."
            }
            Self::Wait => {
                "대기 요청이 많습니다. 중복 대기 대신 list_jobs 또는 get_job_output으로 확인하세요."
            }
            Self::Status => "조회 요청이 많습니다. 잠시 후 다시 조회하세요.",
            Self::Cancel => "중단 요청이 많습니다. 작업 상태를 확인하세요.",
        }
    }
}

// Drop also runs when the requesting pipe disconnects before the user approves.
pub(super) struct PendingGuard<'a>(pub &'a Bridge, pub &'a str);
impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().pending.remove(self.1);
        emit(json!({"kind":"mcp-request-end","id":self.1}));
    }
}

type Active = Arc<Mutex<HashMap<String, CancellationToken>>>;

pub(super) struct Calls {
    active: Active,
    limits: [Arc<Semaphore>; 4],
}
impl Calls {
    pub fn new() -> Self {
        Self {
            active: Active::default(),
            limits: [Lane::Action, Lane::Wait, Lane::Status, Lane::Cancel]
                .map(|lane| Arc::new(Semaphore::new(lane.limit()))),
        }
    }
    pub fn begin(&self, id: &Value, lane: Lane) -> Result<Call> {
        let permit = self.limits[lane as usize]
            .clone()
            .try_acquire_owned()
            .map_err(|_| anyhow::anyhow!(lane.busy()))?;
        let mut active = self.active.lock().unwrap();
        let key = id.to_string();
        ensure!(!active.contains_key(&key), "이미 처리 중인 요청 ID입니다.");
        let stop = CancellationToken::new();
        active.insert(key, stop.clone());
        Ok(Call {
            id: id.clone(),
            active: self.active.clone(),
            stop,
            _permit: permit,
        })
    }
    pub fn cancel(&self, id: &Value) {
        if let Some(stop) = self.active.lock().unwrap().get(&id.to_string()) {
            stop.cancel();
        }
    }
}

pub(super) struct Call {
    id: Value,
    active: Active,
    stop: CancellationToken,
    _permit: OwnedSemaphorePermit,
}
impl Call {
    pub async fn run(self, dir: &Path, name: &str, args: &Value) {
        tokio::select! {
            biased;
            _ = self.stop.cancelled() => {}
            result = forward(dir, name, args) => {
                emit(json!({"jsonrpc":"2.0","id":self.id,"result":tool_result(result)}));
            }
        }
    }
}
impl Drop for Call {
    fn drop(&mut self) {
        self.active.lock().unwrap().remove(&self.id.to_string());
    }
}
