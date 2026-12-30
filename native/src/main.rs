mod automation;
mod environment;
mod mcp;
mod monitor;
mod session;
mod session_log;
mod settings;
mod transfer;

use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use session::{Operation, Session};
use settings::{Store, clean, flag, id, number, string};
use std::{
    collections::HashMap,
    io::{self, BufRead, Write},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
};
use tokio::sync::{mpsc, oneshot};

struct App {
    monitored: Arc<Mutex<monitor::Tracked>>,
    store: Mutex<Store>,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    transfers: Mutex<HashMap<String, transfer::Transfer>>,
    dialogs: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    sequence: AtomicU64,
    closing: AtomicBool,
    mcp: Arc<mcp::Bridge>,
}

impl App {
    async fn dialog(&self, method: &str, options: Value) -> Result<Value> {
        struct Pending<'a>(&'a App, u64);
        impl Drop for Pending<'_> {
            fn drop(&mut self) {
                self.0.dialogs.lock().unwrap().remove(&self.1);
            }
        }
        let id = self.sequence.fetch_add(1, Relaxed);
        let (send, receive) = oneshot::channel();
        {
            let mut dialogs = self.dialogs.lock().unwrap();
            ensure!(!self.closing.load(Relaxed), "앱 종료 중입니다.");
            dialogs.insert(id, send);
        }
        let _pending = Pending(self, id);
        emit(json!({"kind":"dialog","dialogId":id,"method":method,"options":options}));
        Ok(receive.await?)
    }

    fn entry(&self, id: &str) -> Result<Arc<Session>> {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("연결된 세션이 아닙니다.")
    }

    async fn close_session(&self, session: Arc<Session>) -> Result<()> {
        let transfers: Vec<_> = self
            .transfers
            .lock()
            .unwrap()
            .values()
            .filter(|item| item.session == session.id)
            .map(|item| {
                item.cancel.cancel();
                item.done.clone()
            })
            .collect();
        for transfer in transfers {
            transfer.cancelled().await;
        }
        session.stop.cancel();
        session.done.cancelled().await;
        if let Some(error) = session.log_error.get() {
            bail!("{error}");
        }
        Ok(())
    }

    async fn shutdown(self: &Arc<Self>) -> Result<()> {
        self.closing.store(true, Relaxed);
        self.dialogs.lock().unwrap().clear();
        self.mcp.disable();
        let sessions: Vec<_> = self.sessions.lock().unwrap().values().cloned().collect();
        let mut tasks = tokio::task::JoinSet::new();
        for session in sessions {
            let app = self.clone();
            tasks.spawn(async move { app.close_session(session).await });
        }
        // 한 세션의 로그 저장이 실패해도 나머지 세션의 정리를 기다린다.
        let mut outcome = Ok(());
        while let Some(task) = tasks.join_next().await {
            outcome = outcome.and(task.map_err(anyhow::Error::from).and_then(|result| result));
        }
        outcome
    }

    async fn invoke(self: &Arc<Self>, action: &str, body: Value) -> Result<Value> {
        ensure!(!self.closing.load(Relaxed), "앱 종료 중입니다.");
        let field = match action {
            "home-appearance" | "home-appearance-set" => "home",
            _ => action.trim_end_matches("-set"),
        };
        match action {
            "profiles" | "workspaces" | "theme" | "commands" | "display" | "highlights"
            | "home-appearance" | "ai-startup" => Ok(self.store.lock().unwrap().get(field)),
            "theme-set" | "display-set" | "home-appearance-set" | "ai-startup-set" => {
                let result = self.store.lock().unwrap().set(field, body)?;
                if action == "theme-set" {
                    emit(json!({"kind":"theme","theme":result}));
                }
                Ok(result)
            }
            "profile-save" | "profile-delete" => {
                self.store
                    .lock()
                    .unwrap()
                    .edit("profiles", body, action.ends_with("save"), 1000)
            }
            "workspace-save" | "workspace-delete" => {
                self.store
                    .lock()
                    .unwrap()
                    .edit("workspaces", body, action.ends_with("save"), 50)
            }
            "command-save" | "command-delete" => {
                self.store
                    .lock()
                    .unwrap()
                    .edit("commands", body, action.ends_with("save"), 500)
            }
            "highlight-save" | "highlight-delete" => {
                self.store
                    .lock()
                    .unwrap()
                    .edit("highlights", body, action.ends_with("save"), 100)
            }
            "seal-environment" => Ok(json!(environment::seal(string(&body, "value", 1, 4096)?)?)),
            "open-environment" => Ok(json!(environment::open(string(&body, "value", 1, 32768)?)?)),
            "ssh-config" => {
                let home = std::env::var_os("USERPROFILE").context("사용자 폴더 없음")?;
                let path = std::path::PathBuf::from(&home).join(".ssh").join("config");
                ensure!(tokio::fs::metadata(&path).await?.len()<=524288,"SSH 설정 파일이 너무 큽니다.");
                let text=tokio::fs::read_to_string(path).await?;
                Ok(json!({"home":home.to_string_lossy(),"text":text}))
            }
            "ports" => tokio::task::spawn_blocking(session::ports).await?,
            "process-snapshot" => {
                let roots = self.sessions.lock().unwrap().iter()
                    .filter(|(_, session)| !session.done.is_cancelled())
                    .filter_map(|(id, session)| Some((*session.shell_pid.get()?, id.clone())))
                    .collect();
                let monitored = self.monitored.clone();
                tokio::task::spawn_blocking(move || monitor::snapshot(roots, &mut monitored.lock().unwrap(), &body)).await?
            }
            "workflow-step" => self.mcp.workflow_step(&body).await,
            "tool-profile" | "tool-profile-set" | "mcp-clients" | "mcp-status" | "mcp-enable" | "mcp-disable" | "mcp-share" | "mcp-clear"
            | "mcp-claim" | "mcp-resolve" | "mcp-approve-sends" | "mcp-approve-actions" | "mcp-watch-all"
            | "mcp-tab-rename" | "mcp-tab-close" => self.mcp.invoke(action, &body),
            "mcp-watch" => {
                if body["enabled"] == true {
                    self.entry(id(&body, "id")?)?;
                }
                self.mcp.invoke(action, &body)
            }
            "connect" => {
                let id = id(&body, "id")?.to_owned();
                let profile = clean("profiles", body["profile"].clone())?;
                let (cols, rows) = size(&body)?;
                let show_ipv4 = match body.get("showIpv4") {
                    None => false,
                    Some(Value::Bool(value)) if profile["kind"] == "local" => *value,
                    _ => bail!("로컬 PowerShell에서만 IPv4를 표시할 수 있습니다."),
                };
                let credentials = body["credentials"].clone();
                ensure!(
                    credentials.is_object()
                        && ["password", "passphrase"]
                            .iter()
                            .all(|key| credentials[*key].is_null()
                                || string(&credentials, key, 0, 4096).is_ok()),
                    "인증 정보를 확인하세요."
                );
                let (entry, rx) = Session::new(id.clone(), self.mcp.clone());
                {
                    let mut sessions = self.sessions.lock().unwrap();
                    ensure!(
                        !self.closing.load(Relaxed) && !sessions.contains_key(&id),
                        "연결을 시작할 수 없습니다."
                    );
                    // 셸의 초기 출력이 나오기 전에 전역 공유 여부를 적용한다.
                    self.mcp.register_tab(&id, string(&profile, "name", 1, 100)?);
                    sessions.insert(id, entry.clone());
                }
                entry.state("connecting", "연결 중");
                let (reply, received) = oneshot::channel();
                tokio::spawn(session::run(
                    self.clone(),
                    entry,
                    profile,
                    credentials,
                    cols,
                    rows,
                    show_ipv4,
                    rx,
                    reply,
                ));
                received.await.context("연결이 취소되었습니다.")??;
                Ok(Value::Null)
            }
            "choose-key" => {
                let directory =
                    std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".ssh"));
                self.dialog(
                    "open",
                    json!({"title":"SSH 개인키 선택", "directory":directory}),
                )
                .await
            }
            "transfer-cancel" => {
                if let Some(transfer) = self.transfers.lock().unwrap().get(id(&body, "transferId")?)
                {
                    transfer.cancel.cancel();
                }
                Ok(Value::Null)
            }
            _ => {
                let id = id(&body, "id")?;
                if action == "ack" {
                    let count = number(&body, "count", 1, 4 * 1024 * 1024)?;
                    if let Ok(entry) = self.entry(id) {
                        entry.ack(count as usize);
                    }
                    return Ok(Value::Null);
                }
                if action == "disconnect" {
                    if let Ok(entry) = self.entry(id) {
                        self.close_session(entry).await?;
                    }
                    return Ok(Value::Null);
                }
                let entry = self.entry(id)?;
                match action {
                    "child-stop" | "tunnel" | "remote-editor" => return entry.tools(action, &body).await,
                    "ssh-exec" => return entry.exec(
                        string(&body, "command", 1, 4096)?,
                        number(&body, "timeoutMs", 1, 60000)? as u64,
                    ).await,
                    "file-operation" => return transfer::automation(self, &entry, &body).await,
                    "write" => {
                        let bytes: Vec<u8> = serde_json::from_value(body["bytes"].clone())
                            .context("송신 바이트를 확인하세요.")?;
                        ensure!(
                            (1..=65536).contains(&bytes.len()),
                            "송신 크기를 확인하세요."
                        );
                        entry.apply(Operation::Write(bytes)).await?;
                    }
                    "command-run" => {
                        let command_id = settings::id(&body, "commandId")?;
                        let commands = self.store.lock().unwrap().get("commands");
                        let command = commands
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|v| v["id"] == command_id)
                            .context("저장된 명령이 없습니다.")?;
                        entry
                            .apply(Operation::Write(command_bytes(command)?))
                            .await?;
                    }
                    "resize" => {
                        let (cols, rows) = size(&body)?;
                        if entry.connected.load(Relaxed) {
                            entry.apply(Operation::Resize(cols, rows)).await?;
                        }
                    }
                    "signals" => {
                        entry
                            .apply(Operation::Signals(
                                flag(&body, "dtr")?,
                                flag(&body, "rts")?,
                                flag(&body, "brk")?,
                            ))
                            .await?
                    }
                    "log-start" => {
                        let date = chrono::Utc::now().format("%Y-%m-%dT%H-%M-%S%.3fZ");
                        let path = self.dialog("save", json!({"title":"원본 수신 로그 저장", "name":format!("{date}.bin")})).await?;
                        if let Some(path) = path.as_str() {
                            let limit=body["mib"].as_u64().filter(|n|(1..=4096).contains(n)).map_or(u64::MAX,|n|n*1048576);
                            entry.start_log(std::path::Path::new(path),limit,body["daily"]==true,body["keep"].as_u64().filter(|n|(1..=64).contains(n)).unwrap_or_default() as usize)?;
                        }
                        return Ok(path);
                    }
                    "log-stop" => entry.stop_log()?,
                    "files" => {
                        return transfer::list(
                            entry.sftp().await?.as_ref(),
                            string(&body, "path", 1, 4096)?,
                        )
                        .await;
                    }
                    "upload" | "download" => {
                        return transfer::run(
                            self,
                            &entry,
                            string(&body, "path", 1, 4096)?,
                            action == "upload",
                        )
                        .await;
                    }
                    _ => bail!("지원하지 않는 요청입니다."),
                }
                Ok(Value::Null)
            }
        }
    }
}

fn command_bytes(command: &Value) -> Result<Vec<u8>> {
    let body = string(command, "body", 1, 4096)?;
    if command["mode"] == "hex" {
        let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
        ensure!(
            !compact.is_empty()
                && compact.len().is_multiple_of(2)
                && compact.bytes().all(|b| b.is_ascii_hexdigit()),
            "HEX는 두 자리 바이트로 입력하세요."
        );
        return Ok((0..compact.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&compact[i..i + 2], 16).unwrap())
            .collect());
    }
    let mut data = body.as_bytes().to_vec();
    data.extend_from_slice(match command["eol"].as_str() {
        Some("cr") => b"\r",
        Some("lf") => b"\n",
        Some("crlf") => b"\r\n",
        _ => b"",
    });
    Ok(data)
}

fn size(v: &Value) -> Result<(u16, u16)> {
    Ok((
        number(v, "cols", 2, 1000)? as u16,
        number(v, "rows", 1, 500)? as u16,
    ))
}

fn emit(message: Value) {
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let _ = writeln!(out, "{message}");
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    kind: String,
    #[serde(default)]
    action: String,
    request_id: Option<i64>,
    dialog_id: Option<u64>,
    #[serde(default)]
    result: Value,
    #[serde(default)]
    body: Value,
}

fn reply(id: Option<i64>, result: Result<Value>) {
    if let Some(id) = id {
        emit(match result {
            Ok(value) => json!({"kind":"reply","requestId":id,"ok":true,"value":value}),
            Err(error) => {
                json!({"kind":"reply","requestId":id,"ok":false,"error":error.to_string()})
            }
        });
    }
}

#[cfg(test)]
#[tokio::test]
async fn shutdown_reports_log_failure_after_all_sessions_stop() {
    let dir = tempfile::tempdir().unwrap();
    let bridge = mcp::Bridge::new(dir.path().to_owned());
    let (failed, _) = Session::new("failed".into(), bridge.clone());
    let (other, _) = Session::new("other".into(), bridge.clone());
    let app = Arc::new(App {
        monitored: Default::default(),
        store: Mutex::new(Store::load(dir.path().to_owned()).unwrap()),
        sessions: Mutex::new(HashMap::from([
            (failed.id.clone(), failed.clone()),
            (other.id.clone(), other.clone()),
        ])),
        transfers: Mutex::new(HashMap::new()),
        dialogs: Mutex::new(HashMap::new()),
        sequence: AtomicU64::new(1),
        closing: AtomicBool::new(false),
        mcp: bridge,
    });
    failed.log_error.set("로그 저장 실패".into()).unwrap();
    failed.done.cancel();
    other.done.cancel();
    assert_eq!(app.shutdown().await.unwrap_err().to_string(), "로그 저장 실패");
    assert!(failed.stop.is_cancelled() && other.stop.is_cancelled());
}

async fn run(directory: PathBuf) -> Result<()> {
    let store = Store::load(directory.clone()).context(
        "설정 파일을 읽지 못했습니다. 원본을 보존한 상태로 파일 형식과 권한을 확인하세요.",
    )?;
    emit(json!({"kind":"theme","theme":store.get("theme")}));
    let app = Arc::new(App {
        monitored: Default::default(),
        store: Mutex::new(store),
        sessions: Mutex::new(HashMap::new()),
        transfers: Mutex::new(HashMap::new()),
        dialogs: Mutex::new(HashMap::new()),
        sequence: AtomicU64::new(1),
        closing: AtomicBool::new(false),
        mcp: mcp::Bridge::new(directory),
    });
    let (send, mut inbox) = mpsc::channel(64);
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if send.blocking_send(line).is_err() {
                break;
            }
        }
    });
    let mut shutdown = None;
    while let Some(line) = inbox.recv().await {
        let Ok(request) = serde_json::from_str::<Request>(&line) else {
            continue;
        };
        if line.len() > 4 * 1024 * 1024 && request.kind == "invoke" {
            reply(request.request_id, Err(anyhow::anyhow!("요청이 4 MiB를 초과했습니다.")));
            continue;
        }
        if request.kind == "dialog-reply" {
            if let Some(tx) = request
                .dialog_id
                .and_then(|id| app.dialogs.lock().unwrap().remove(&id))
            {
                let _ = tx.send(request.result);
            }
        } else if request.kind == "invoke" {
            if request.action == "shutdown" {
                shutdown = request.request_id;
                break;
            }
            let app = app.clone();
            tokio::spawn(async move {
                reply(
                    request.request_id,
                    app.invoke(&request.action, request.body).await,
                );
            });
        }
    }
    reply(shutdown, app.shutdown().await.map(|_| Value::Null));
    if shutdown.is_some() {
        // 호스트가 종료 응답을 처리하고 파이프를 닫을 때까지 기다린다.
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while inbox.recv().await.is_some() {}
        })
        .await;
    }
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    let mcp = std::env::args().nth(1).as_deref() == Some("--mcp");
    let result = async {
        let directory = std::env::var_os("DALBEAR_TEST_DATA")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("APPDATA").map(|p| PathBuf::from(p).join("dalbear-xterm")))
            .context("설정 경로를 찾지 못했습니다.")?;
        if std::env::args().nth(1).as_deref() == Some("--install-mcp") {
            println!("{}", mcp::install_bridge()?.display());
            Ok(())
        } else if mcp {
            mcp::serve(directory).await
        } else {
            run(directory).await
        }
    }
    .await;
    if let Err(error) = result {
        if mcp {
            eprintln!("{error}");
        } else {
            emit(json!({"kind":"fatal","message":error.to_string()}));
        }
        std::process::exit(1);
    }
}
