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
use windows_sys::Win32::Devices::Communication::{DCB, GetCommState, SetCommState};

type Request = (Operation, oneshot::Sender<Result<()>>, usize);
pub enum Operation {
    Write(Vec<u8>),
    Resize(u16, u16),
    Signals(bool, bool, bool),
}

pub struct Session {
    pub shell_pid: OnceLock<u32>,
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

    pub fn start_log(&self, path: &Path) -> Result<()> {
        let mut log = self.log.lock().unwrap();
        ensure!(
            !self.stop.is_cancelled() && self.connected.load(Relaxed),
            "연결된 세션이 아닙니다."
        );
        ensure!(log.is_none(), "이미 로그를 저장 중입니다.");
        *log = Some(SessionLog::open(path).context("로그 파일을 만들지 못했습니다.")?);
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
        tokio::select! {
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
    app: Arc<App>,
    host: String,
    port: u16,
}
impl client::Handler for HostCheck {
    type Error = anyhow::Error;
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
                Some(ChannelMsg::Close | ChannelMsg::Eof) | None => break,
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

fn open_serial(profile: &Value, name: &str) -> Result<serialport::COMPort> {
    let baud = number(profile, "baudRate", 50, 4_000_000)? as u32;
    let bits = match number(profile, "dataBits", 5, 8)? {
        5 => DataBits::Five,
        6 => DataBits::Six,
        7 => DataBits::Seven,
        _ => DataBits::Eight,
    };
    let parity = match profile["parity"].as_str() {
        Some("even") => Parity::Even,
        Some("odd") => Parity::Odd,
        _ => Parity::None,
    };
    let flow = match profile["flowControl"].as_str() {
        Some("hardware") => FlowControl::Hardware,
        Some("software") => FlowControl::Software,
        _ => FlowControl::None,
    };
    let stop = if profile["stopBits"] == 2 {
        StopBits::Two
    } else {
        StopBits::One
    };
    let port = serialport::new(name, baud)
        .data_bits(bits)
        .parity(parity)
        .flow_control(flow)
        .stop_bits(stop)
        .timeout(Duration::from_millis(25))
        .open_native()?;
    let parity = match profile["parity"].as_str() {
        Some("mark") => Some(3),
        Some("space") => Some(4),
        _ => None,
    };
    if profile["stopBits"] == 1.5 || parity.is_some() {
        let mut config = DCB {
            DCBlength: size_of::<DCB>() as u32,
            ..Default::default()
        };
        // serialport 열거형에 없는 Windows DCB 옵션을 열린 포트에 적용한다.
        unsafe {
            if GetCommState(port.as_raw_handle(), &mut config) == 0 {
                return Err(io::Error::last_os_error().into());
            }
            if profile["stopBits"] == 1.5 {
                config.StopBits = 1;
            }
            if let Some(parity) = parity {
                config.Parity = parity;
                config._bitfield |= 1 << 1;
            }
            if SetCommState(port.as_raw_handle(), &config) == 0 {
                return Err(io::Error::last_os_error().into());
            }
        }
    }
    Ok(port)
}

fn matching_serial_port(device: &Value, ports: &Value) -> Result<Option<String>> {
    let mut matches = ports
        .as_array()
        .unwrap()
        .iter()
        .filter(|port| &port["usbDevice"] == device);
    let path = matches.next().and_then(|port| port["path"].as_str());
    ensure!(
        matches.next().is_none(),
        "같은 USB 식별자가 여러 포트에 있습니다. 포트를 직접 선택하세요."
    );
    Ok(path.map(str::to_owned))
}

#[cfg(test)]
#[test]
fn reconnect_matches_the_same_usb_device_on_a_new_port() {
    let device = json!({"vid": 1, "pid": 2, "serialNumber": "board-a"});
    let other = json!({"vid": 1, "pid": 2, "serialNumber": "board-b"});
    let ports = json!([
        {"path":"COM3", "usbDevice":other},
        {"path":"COM7", "usbDevice":device}
    ]);
    assert_eq!(
        matching_serial_port(&device, &ports).unwrap().as_deref(),
        Some("COM7")
    );
    assert_eq!(
        matching_serial_port(&device, &json!([{"path":"COM3"}])).unwrap(),
        None
    );
    let duplicate = json!([
        {"path":"COM7", "usbDevice":device},
        {"path":"COM8", "usbDevice":device}
    ]);
    assert!(matching_serial_port(&device, &duplicate).is_err());
}

fn run_serial(
    session: Arc<Session>,
    profile: Value,
    mut rx: mpsc::Receiver<Request>,
    ready: oneshot::Sender<Result<()>>,
) -> Result<()> {
    let device = profile.get("usbDevice");
    let initial = (|| -> Result<_> {
        let path = match device {
            Some(device) => matching_serial_port(device, &ports()?)?
                .context("저장된 USB 장치를 찾을 수 없습니다. 포트를 확인하세요.")?,
            None => string(&profile, "path", 1, 256)?.to_owned(),
        };
        Ok((open_serial(&profile, &path)?, path))
    })();
    let (mut port, mut path) = match initial {
        Ok(connection) => connection,
        Err(error) => {
            let _ = ready.send(Err(anyhow::anyhow!(error.to_string())));
            return Err(error);
        }
    };
    if session.stop.is_cancelled() {
        return Ok(());
    }
    let runtime = tokio::runtime::Handle::current();
    session.connected.store(true, Relaxed);
    emit(
        json!({"kind":"event","event":{"type":"state","id":session.id,"state":"connected","message":"연결됨","port":path}}),
    );
    let _ = ready.send(Ok(()));
    loop {
        let result = serial_io(&session, &profile, &mut port, &mut rx, &runtime);
        session.connected.store(false, Relaxed);
        if session.stop.is_cancelled() || result.is_ok() {
            return Ok(());
        }
        let Some(device) = device else {
            return result;
        };
        drop(port);
        session.state("reconnecting", "USB 장치 다시 연결 대기 중");
        loop {
            while let Ok((_, reply, _)) = rx.try_recv() {
                let _ = reply.send(Err(anyhow::anyhow!("USB 장치 연결이 끊어졌습니다.")));
            }
            let stopped = runtime.block_on(async {
                tokio::select! {
                    _ = session.stop.cancelled() => true,
                    _ = tokio::time::sleep(Duration::from_secs(1)) => false,
                }
            });
            if stopped || session.stop.is_cancelled() {
                return Ok(());
            }
            let Ok(available) = ports() else {
                continue;
            };
            let Some(next) = matching_serial_port(device, &available)? else {
                continue;
            };
            let Ok(reopened) = open_serial(&profile, &next) else {
                continue;
            };
            port = reopened;
            path = next;
            break;
        }
        if session.stop.is_cancelled() {
            return Ok(());
        }
        // 끊어지기 전에 대기하던 송신 요청을 새 연결에서 실행하지 않는다.
        session.generation.fetch_add(1, Relaxed);
        session.connected.store(true, Relaxed);
        emit(
            json!({"kind":"event","event":{"type":"state","id":session.id,"state":"connected","message":"다시 연결됨","port":path}}),
        );
    }
}

fn serial_io(
    session: &Session,
    profile: &Value,
    port: &mut serialport::COMPort,
    rx: &mut mpsc::Receiver<Request>,
    runtime: &tokio::runtime::Handle,
) -> Result<()> {
    let mut buf = [0; 32768];
    while !session.stop.is_cancelled() {
        while let Ok((operation, reply, generation)) = rx.try_recv() {
            let result = (|| -> Result<()> {
                ensure!(
                    generation == session.generation.load(Relaxed),
                    "USB 장치 연결이 변경되었습니다."
                );
                match operation {
                    Operation::Write(data) => {
                        port.write_all(&data)?;
                        if flag(profile, "localEcho")? {
                            runtime.block_on(session.output(&data, false));
                        }
                    }
                    Operation::Signals(dtr, rts, brk) => {
                        port.write_data_terminal_ready(dtr)?;
                        port.write_request_to_send(rts)?;
                        if brk {
                            port.set_break()?;
                        } else {
                            port.clear_break()?;
                        }
                    }
                    Operation::Resize(..) => {}
                }
                Ok(())
            })();
            let _ = reply.send(result);
        }
        match port.read(&mut buf) {
            Ok(n) => runtime.block_on(session.output(&buf[..n], true)),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
                ) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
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
        ) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

async fn local(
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
            if let Some((key, value)) = line.split_once('=') { command.env(key, value); }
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
    let mut writer = pair.master.take_writer()?;
    let job = shell_job()?;
    let mut child = pair.slave.spawn_command(command)?;
    let assigned = child.as_raw_handle().is_some_and(|handle| unsafe {
        windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(job.as_raw_handle(), handle) != 0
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
                let result = match op {
                    Operation::Write(data) => writer.write_all(&data).map_err(Into::into),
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
    drop(writer);
    Ok(())
}
