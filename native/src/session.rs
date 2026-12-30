use crate::{
    App, emit,
    mcp::Bridge,
    session_log::SessionLog,
    settings::{flag, number, string},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use russh::{
    ChannelMsg, client,
    keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate, load_secret_key},
};
use russh_sftp::client::SftpSession;
use serde_json::{Value, json};
use serialport::{DataBits, FlowControl, Parity, SerialPort, SerialPortType, StopBits};
use std::{
    io::{self, Read, Write},
    os::windows::io::AsRawHandle,
    path::Path,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    },
    time::Duration,
};
use tokio::{
    sync::{Notify, OnceCell, mpsc, oneshot},
    time::timeout,
};
use tokio_util::sync::CancellationToken;
mod local;
mod serial;
mod tools;
use local::local;
use serial::run_serial;

type Request = (Operation, oneshot::Sender<Result<()>>, usize);
pub enum Operation {
    Write(Vec<u8>),
    Resize(u16, u16),
    Signals(bool, bool, bool),
}

pub struct Session {
    pub shell_pid: OnceLock<u32>,
    job: OnceLock<std::sync::Weak<std::os::windows::io::OwnedHandle>>,
    tunnels: Arc<tools::Tunnels>,
    pub id: String,
    pub stop: CancellationToken,
    pub done: CancellationToken,
    pub log_error: OnceLock<String>,
    pub connected: AtomicBool,
    generation: AtomicUsize,
    tx: mpsc::Sender<Request>,
    pending: AtomicUsize,
    drained: Notify,
    log: Mutex<Option<SessionLog>>,
    mcp: Arc<Bridge>,
    ssh: OnceLock<client::Handle<HostCheck>>,
    sftp: OnceCell<Arc<SftpSession>>,
}

impl Session {
    pub fn new(id: String, mcp: Arc<Bridge>) -> (Arc<Self>, mpsc::Receiver<Request>) {
        let (tx, rx) = mpsc::channel(16);
        (
            Arc::new(Self {
                shell_pid: OnceLock::new(),
                job: OnceLock::new(),
                tunnels: Arc::default(),
                id,
                tx,
                stop: CancellationToken::new(),
                done: CancellationToken::new(),
                log_error: OnceLock::new(),
                connected: AtomicBool::new(false),
                generation: AtomicUsize::new(0),
                pending: AtomicUsize::new(0),
                drained: Notify::new(),
                log: Mutex::new(None),
                mcp,
                ssh: OnceLock::new(),
                sftp: OnceCell::new(),
            }),
            rx,
        )
    }

    pub fn state(&self, state: &str, message: &str) {
        emit(
            json!({"kind":"event", "event":{"type":"state", "id":self.id, "state":state, "message":message}}),
        );
    }

    fn log_event(&self, active: bool, message: &str) {
        emit(
            json!({"kind":"event", "event":{"type":"log", "id":self.id, "active":active, "message":message}}),
        );
    }

    pub fn start_log(&self, path: &Path, limit:u64, daily:bool, keep:usize) -> Result<()> {
        let mut log = self.log.lock().unwrap();
        ensure!(
            !self.stop.is_cancelled() && self.connected.load(Relaxed),
            "연결된 세션이 아닙니다."
        );
        ensure!(log.is_none(), "이미 로그를 저장 중입니다.");
        *log = Some(SessionLog::open(path,limit,daily,keep).context("로그 파일을 만들지 못했습니다.")?);
        self.log_event(true, &path.to_string_lossy());
        Ok(())
    }

    pub fn stop_log(&self) -> Result<()> {
        let mut log = self.log.lock().unwrap();
        if let Some(log) = log.take() {
            let result = log.finish();
            self.log_event(
                false,
                if result.is_ok() {
                    "로그 저장 종료"
                } else {
                    "로그 파일 마무리에 실패했습니다."
                },
            );
            result?;
        }
        Ok(())
    }

    async fn output(&self, data: &[u8], received: bool) {
        if self.stop.is_cancelled() {
            return;
        }
        if received {
            self.mcp.capture(&self.id, data);
            let mut log = self.log.lock().unwrap();
            if let Some(error) = log.as_mut().and_then(|log| log.write(data).err()) {
                *log = None;
                self.log_event(false, &format!("로그 저장 실패: {error}"));
            }
        }
        for chunk in data.chunks(32768) {
            while self.pending.load(Relaxed) >= 256 * 1024 {
                tokio::select! {
                    _ = self.stop.cancelled() => return,
                    _ = self.drained.notified() => {},
                }
            }
            self.pending.fetch_add(chunk.len(), Relaxed);
            emit(
                json!({"kind":"event", "event":{"type":"data", "id":self.id, "received":received, "base64":STANDARD.encode(chunk)}}),
            );
        }
    }

    pub fn ack(&self, count: usize) {
        let _ = self.pending.try_update(Relaxed, Relaxed, |current| {
            Some(current.saturating_sub(count))
        });
        self.drained.notify_one();
    }

    pub async fn apply(&self, operation: Operation) -> Result<()> {
        let generation = self.generation.load(Relaxed);
        ensure!(
            self.connected.load(Relaxed) && !self.stop.is_cancelled(),
            "연결된 세션이 아닙니다."
        );
        let (tx, rx) = oneshot::channel();
        let shell_write = self.shell_pid.get().is_some() && matches!(operation, Operation::Write(_));
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(15)), if shell_write =>
                bail!("PowerShell 송신 대기 시간 초과. 이미 시작한 입력은 전송됐을 수 있으니 탭을 확인하세요."),
            _ = self.stop.cancelled() => bail!("연결이 종료되었습니다."),
            result = async { self.tx.send((operation, tx, generation)).await?; rx.await? } => result,
        }
    }

    pub async fn exec(&self, command: &str, timeout_ms: u64) -> Result<Value> {
        let ssh = self.ssh.get().context("SSH 탭이 필요합니다.")?;
        ensure!(!command.chars().any(char::is_control), "명령은 한 줄로 입력하세요.");
        let run = async {
            let mut channel = ssh.channel_open_session().await?;
            self.output(format!("\r\n[AI SSH] {command}\r\n").as_bytes(), false).await;
            channel.exec(true, command).await?;
            channel.eof().await?;
            let mut output = Vec::new();
            let mut truncated = false;
            let mut code = None;
            while let Some(message) = channel.wait().await {
                match message {
                    ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                        self.output(&data, true).await;
                        let keep = data.len().min(12000 - output.len());
                        output.extend_from_slice(&data[..keep]);
                        truncated |= keep != data.len();
                    }
                    ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                    ChannelMsg::Failure => bail!("SSH 서버가 명령 실행을 거절했습니다."),
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            let code = code.context("SSH 명령 종료 코드를 받지 못했습니다.")?;
            self.output(format!("\r\n[AI SSH] 종료 코드 {code}\r\n").as_bytes(), false).await;
            Ok(json!({"exitCode":code,"output":String::from_utf8_lossy(&output),"truncated":truncated}))
        };
        tokio::select! {
            _ = self.stop.cancelled() => bail!("SSH 연결이 종료되었습니다."),
            result = timeout(Duration::from_millis(timeout_ms), run) =>
                result.context("SSH 응답 시간 초과. 원격 작업 종료 여부를 확인하세요.")?,
        }
    }

    pub async fn sftp(&self) -> Result<Arc<SftpSession>> {
        let ssh = self
            .ssh
            .get()
            .context("SSH 세션에서만 사용할 수 있습니다.")?;
        tokio::select! {
            _ = self.stop.cancelled() => bail!("연결이 종료되었습니다."),
            value = self.sftp.get_or_try_init(|| async {
                let channel = ssh.channel_open_session().await?;
                channel.request_subsystem(true, "sftp").await?;
                Ok(Arc::new(SftpSession::new(channel.into_stream()).await?))
            }) => value.cloned(),
        }
    }
}

pub fn ports() -> Result<Value> {
    let list: Vec<_> = serialport::available_ports()?
        .into_iter()
        .map(|port| {
            let mut value = json!({"path": port.port_name});
            if let SerialPortType::UsbPort(usb) = port.port_type {
                value["vid"] = json!(usb.vid);
                value["pid"] = json!(usb.pid);
                if let Some(manufacturer) = usb.manufacturer {
                    value["manufacturer"] = json!(manufacturer);
                }
                if let Some(serial) = usb.serial_number.filter(|value| !value.trim().is_empty()) {
                    value["serialNumber"] = json!(serial);
                    value["usbDevice"] =
                        json!({"vid": usb.vid, "pid": usb.pid, "serialNumber": serial});
                }
            }
            value
        })
        .collect();
    Ok(json!(list))
}

pub async fn run(
    app: Arc<App>,
    session: Arc<Session>,
    profile: Value,
    credentials: Value,
    cols: u16,
    rows: u16,
    show_ipv4: bool,
    rx: mpsc::Receiver<Request>,
    ready: oneshot::Sender<Result<()>>,
) {
    let mut ready = Some(ready);
    let result = match profile["kind"].as_str() {
        Some("ssh") => {
            ssh(
                app.clone(),
                &session,
                &profile,
                &credentials,
                cols,
                rows,
                rx,
                &mut ready,
            )
            .await
        }
        Some("serial") => {
            let serial = session.clone();
            let signal = ready.take().unwrap();
            tokio::task::spawn_blocking(move || run_serial(serial, profile, rx, signal))
                .await
                .unwrap_or_else(|error| Err(error.into()))
        }
        _ => {
            local(
                &session,
                cols,
                rows,
                show_ipv4,
                &profile,
                rx,
                &mut ready,
            )
            .await
        }
    };
    session.connected.store(false, Relaxed);
    session.stop.cancel();
    session.tunnels.cancel_all();
    let log = session.stop_log();
    if let Err(error) = &log {
        let _ = session.log_error.set(format!("로그 파일 마무리에 실패했습니다. {error}"));
    }
    let result = result.and(log);
    if let Some(ready) = ready {
        let _ = ready.send(
            result
                .as_ref()
                .map(|_| ())
                .map_err(|error| anyhow::anyhow!(error.to_string())),
        );
    }
    if let Err(error) = result {
        session.state("error", &error.to_string());
    } else {
        session.state("disconnected", "연결 종료");
    }
    app.sessions.lock().unwrap().remove(&session.id);
    session.done.cancel();
}

fn connected(session: &Session, ready: oneshot::Sender<Result<()>>) {
    session.connected.store(true, Relaxed);
    session.state("connected", "연결됨");
    let _ = ready.send(Ok(()));
}

struct HostCheck {
    tunnels: Arc<tools::Tunnels>,
    app: Arc<App>,
    host: String,
    port: u16,
}
impl client::Handler for HostCheck {
    type Error = anyhow::Error;
    async fn server_channel_open_forwarded_tcpip(&mut self, channel: russh::Channel<client::Msg>,
        address: &str, port: u32, _: &str, _: u32, reply: client::ChannelOpenHandle, _: &mut client::Session) -> Result<()> {
        self.tunnels.forward(channel, address, port, reply).await;
        Ok(())
    }
    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool> {
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let previous = self
            .app
            .store
            .lock()
            .unwrap()
            .fingerprint(&self.host, self.port);
        if previous.as_deref() == Some(&fingerprint) {
            return Ok(true);
        }
        let (title, warning) = if previous.is_some() {
            (
                "SSH 호스트 키 변경",
                "저장된 호스트 키와 다릅니다. 서버 관리자가 확인한 경우에만 승인하세요.",
            )
        } else {
            (
                "SSH 서버 확인",
                "처음 연결하는 서버입니다. 지문을 확인하세요.",
            )
        };
        let previous_line = previous
            .map(|p| format!("\n기존 지문: {p}"))
            .unwrap_or_default();
        let message = format!(
            "{warning}\n\n{}:{}\n새 지문: {fingerprint}{previous_line}",
            self.host, self.port
        );
        if self
            .app
            .dialog("confirm", json!({"title":title,"message":message}))
            .await?
            != true
        {
            return Ok(false);
        }
        self.app
            .store
            .lock()
            .unwrap()
            .trust(&self.host, self.port, fingerprint)?;
        Ok(true)
    }
}

async fn ssh(
    app: Arc<App>,
    session: &Session,
    profile: &Value,
    credentials: &Value,
    cols: u16,
    rows: u16,
    mut rx: mpsc::Receiver<Request>,
    ready: &mut Option<oneshot::Sender<Result<()>>>,
) -> Result<()> {
    let host = string(profile, "host", 1, 253)?;
    let port = number(profile, "port", 1, 65535)? as u16;
    let user = string(profile, "username", 1, 128)?;
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 3,
        ..Default::default()
    });
    let setup = async {
        let mut ssh = client::connect(
            config,
            (host, port),
            HostCheck {
                tunnels: session.tunnels.clone(),
                app,
                host: host.to_owned(),
                port,
            },
        )
        .await?;
        let auth = if profile["auth"] == "key" {
            let key_path = string(profile, "privateKeyPath", 1, 4096)?.to_owned();
            let passphrase = credentials["passphrase"].as_str().map(str::to_owned);
            let key = tokio::task::spawn_blocking(move || {
                load_secret_key(key_path, passphrase.as_deref())
            })
            .await??;
            let hash = ssh.best_supported_rsa_hash().await?.flatten();
            ssh.authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                .await?
        } else {
            ssh.authenticate_password(user, string(credentials, "password", 1, 4096)?)
                .await?
        };
        ensure!(
            auth.success(),
            "SSH 인증에 실패했습니다. 사용자명과 서버에 등록된 키 또는 비밀번호를 확인하세요."
        );
        let mut channel = ssh.channel_open_session().await?;
        channel
            .request_pty(true, "xterm-256color", cols.into(), rows.into(), 0, 0, &[])
            .await?;
        wait_ssh_success(&mut channel).await?;
        channel.request_shell(true).await?;
        wait_ssh_success(&mut channel).await?;
        Ok::<_, anyhow::Error>((ssh, channel))
    };
    let (ssh, mut channel) = tokio::select! {
        _ = session.stop.cancelled() => return Ok(()),
        result = timeout(Duration::from_secs(30), setup) => result.context("SSH 연결 시간이 초과되었습니다.")??,
    };
    let _ = session.ssh.set(ssh);
    connected(session, ready.take().unwrap());
    loop {
        tokio::select! {
            _ = session.stop.cancelled() => break,
            message = channel.wait() => match message {
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => session.output(&data, true).await,
                Some(ChannelMsg::Close | ChannelMsg::Eof) => break,
                None if !session.stop.is_cancelled() => bail!("SSH 전송 연결이 끊어졌습니다."),
                None => break,
                _ => {},
            },
            Some((op, reply, _)) = rx.recv() => {
                let result = tokio::select! {
                    _ = session.stop.cancelled() => break,
                    result = async { match op {
                        Operation::Write(data) => channel.data_bytes(data).await.map_err(Into::into),
                        Operation::Resize(cols, rows) => channel.window_change(cols.into(), rows.into(), 0, 0).await.map_err(Into::into),
                        _ => bail!("시리얼 세션에서만 사용할 수 있습니다."),
                    } } => result,
                };
                let _ = reply.send(result);
            }
        }
    }
    let _ = timeout(
        Duration::from_secs(1),
        session
            .ssh
            .get()
            .unwrap()
            .disconnect(russh::Disconnect::ByApplication, "", ""),
    )
    .await;
    Ok(())
}

async fn wait_ssh_success(channel: &mut russh::Channel<client::Msg>) -> Result<()> {
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Success) => return Ok(()),
            Some(ChannelMsg::Failure | ChannelMsg::Close | ChannelMsg::Eof) | None => {
                bail!("SSH 서버에서 터미널 열기를 거부했습니다.")
            }
            _ => {}
        }
    }
}
