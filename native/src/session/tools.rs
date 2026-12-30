use super::*;
use russh_sftp::protocol::OpenFlags;
use std::collections::HashMap;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

const LOOP: &str = "127.0.0.1";
type Route = (u16, CancellationToken);
#[derive(Default)]
pub(super) struct Tunnels {
    routes: Mutex<HashMap<(bool, u16), Route>>,
    changes: tokio::sync::Mutex<()>,
}
impl Tunnels {
    pub(super) fn cancel_all(&self) {
        for (_, (_, cancel)) in self.routes.lock().unwrap().drain() {
            cancel.cancel();
        }
    }
    pub(super) async fn forward(
        &self,
        channel: russh::Channel<client::Msg>,
        address: &str,
        port: u32,
        reply: client::ChannelOpenHandle,
    ) {
        if address != LOOP || port > 65535 {
            return;
        }
        let route = self
            .routes
            .lock()
            .unwrap()
            .get(&(true, port as u16))
            .cloned();
        if let Some((dest, stop)) = route {
            reply.accept().await;
            tokio::spawn(async move {
                tokio::select! {
                    _ = stop.cancelled()=>{},
                    _ = async {
                        if let Ok(mut socket)=TcpStream::connect((LOOP,dest)).await {
                            let _=tokio::io::copy_bidirectional(&mut socket,&mut channel.into_stream()).await;
                        }
                    }=>{}
                }
            });
        }
    }
}

impl Session {
    pub async fn tools(self: &Arc<Self>, action: &str, body: &Value) -> Result<Value> {
        ensure!(
            self.connected.load(Relaxed) && !self.stop.is_cancelled(),
            "연결된 탭이 필요합니다."
        );
        match action {
            "child-stop" => self.stop_child(body),
            "remote-editor" => self.edit_remote(body).await,
            _ => self.tunnel(body).await,
        }
    }
    fn stop_child(&self, body: &Value) -> Result<Value> {
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::{JobObjects::IsProcessInJob, Threading::*};
        let pid = number(body, "pid", 1, u32::MAX as u64)? as u32;
        let start = string(body, "start", 1, 24)?.parse::<u64>()?;
        let root = self.shell_pid.get().context("로컬 셸이 아닙니다.")?;
        ensure!(pid != *root, "셸은 탭 닫기로 종료하세요.");
        let job = self
            .job
            .get()
            .and_then(|w| w.upgrade())
            .context("이미 종료된 탭입니다.")?;
        unsafe {
            let raw = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
                0,
                pid,
            );
            ensure!(!raw.is_null(), "프로세스 접근 불가");
            let _handle = OwnedHandle::from_raw_handle(raw);
            let mut member = 0;
            ensure!(
                IsProcessInJob(raw, job.as_raw_handle(), &mut member) != 0 && member != 0,
                "이 탭의 자식 프로세스가 아닙니다."
            );
            let (mut created, mut end, mut kernel, mut user) = std::mem::zeroed();
            ensure!(
                GetProcessTimes(raw, &mut created, &mut end, &mut kernel, &mut user) != 0
                    && ((created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64)
                        == start,
                "PID가 변경되었습니다."
            );
            ensure!(TerminateProcess(raw, 1) != 0, "종료 실패");
        }
        Ok(Value::Null)
    }
    async fn tunnel(self: &Arc<Self>, body: &Value) -> Result<Value> {
        let ssh = self.ssh.get().context("SSH 탭이 필요합니다.")?;
        let t = &self.tunnels;
        let _change = t.changes.lock().await;
        if body["op"] != "list" {
            let remote = body["remote"].as_bool().context("방향 오류")?;
            let port = number(body, "port", 1, 65535)? as u16;
            let key = (remote, port);
            if body["op"] == "stop" {
                ensure!(
                    t.routes.lock().unwrap().contains_key(&key),
                    "이미 닫힌 터널"
                );
                if remote {
                    timeout(
                        Duration::from_secs(10),
                        ssh.cancel_tcpip_forward(LOOP, port.into()),
                    )
                    .await??;
                }
                if let Some((_, stop)) = t.routes.lock().unwrap().remove(&key) {
                    stop.cancel();
                }
            } else {
                ensure!(body["op"] == "start", "터널 요청 오류");
                let dest = number(body, "dest", 1, 65535)? as u16;
                {
                    let routes = t.routes.lock().unwrap();
                    ensure!(
                        routes.len() < 16 && !routes.contains_key(&key),
                        "포트가 사용 중이거나 터널이 16개입니다."
                    );
                }
                let stop = self.stop.child_token();
                if remote {
                    timeout(
                        Duration::from_secs(10),
                        ssh.tcpip_forward(LOOP, port.into()),
                    )
                    .await??;
                } else {
                    let listen = TcpListener::bind((LOOP, port)).await?;
                    let session = Arc::downgrade(self);
                    let cancel = stop.clone();
                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                _=cancel.cancelled()=>break,
                                next=listen.accept()=>{
                                    let Ok((mut socket,peer))=next else {break};
                                    let Some(s)=session.upgrade() else {break};
                                    let token=cancel.clone();
                                    tokio::spawn(async move {
                                        tokio::select! {
                                            _=token.cancelled()=>{},
                                            _=async {
                                                if let Ok(ch)=s.ssh.get().unwrap().channel_open_direct_tcpip(LOOP,dest.into(),LOOP,peer.port().into()).await {
                                                    let _=tokio::io::copy_bidirectional(&mut socket,&mut ch.into_stream()).await;
                                                }
                                            }=>{}
                                        }
                                    });
                                }
                            }
                        }
                    });
                }
                t.routes.lock().unwrap().insert(key, (dest, stop));
            }
        }
        Ok(Value::Array(t.routes.lock().unwrap().iter().map(|(&(remote,port),&(dest,_))|json!({"remote":remote,"port":port,"dest":dest})).collect()))
    }
    async fn edit_remote(&self, body: &Value) -> Result<Value> {
        let path = string(body, "path", 1, 2048)?;
        ensure!(
            path.starts_with('/') && !path.contains('\0'),
            "원격 절대 경로를 입력하세요."
        );
        let sftp = self.sftp().await?;
        let read = || async {
            let attr = sftp.symlink_metadata(path).await?;
            ensure!(
                attr.is_regular() && attr.size.unwrap_or(0) <= 262144,
                "256 KiB 이하 일반 파일만 편집할 수 있습니다."
            );
            let mut bytes = Vec::new();
            sftp.open(path)
                .await?
                .take(262145)
                .read_to_end(&mut bytes)
                .await?;
            ensure!(
                bytes.len() <= 262144 && !bytes.contains(&0),
                "텍스트 파일만 지원합니다."
            );
            Ok::<_, anyhow::Error>((String::from_utf8(bytes)?, attr.permissions))
        };
        let (original, permissions) = read().await?;
        if body["op"] == "read" {
            return Ok(json!(original));
        }
        let text = body["text"].as_str().context("본문이 없습니다.")?;
        ensure!(
            body["op"] == "save" && text.len() <= 262144 && body["original"] == original,
            "내용이 변경됐거나 크기를 초과했습니다. 다시 열어 주세요."
        );
        let tmp = format!("{path}.{}.tmp", uuid::Uuid::new_v4());
        let mode = permissions.context("기존 파일 권한을 확인할 수 없습니다.")? & 0o777;
        let attrs = russh_sftp::protocol::FileAttributes {
            permissions: Some(0o600),
            ..Default::default()
        };
        let mut out = sftp
            .open_with_flags_and_attributes(
                tmp.as_str(),
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE,
                attrs,
            )
            .await?;
        let result = async {
            out.write_all(text.as_bytes()).await?;
            out.shutdown().await?;
            sftp.set_metadata(
                tmp.as_str(),
                russh_sftp::protocol::FileAttributes {
                    permissions: Some(mode),
                    ..Default::default()
                },
            )
            .await?;
            ensure!(
                read().await? == (original, permissions),
                "편집 중 파일이 변경되었습니다."
            );
            ensure!(
                sftp.posix_rename(tmp.as_str(), path).await?,
                "서버의 원자적 교체 지원이 필요합니다."
            );
            Ok(Value::Null)
        }
        .await;
        if result.is_err() {
            let _ = sftp.remove_file(tmp.as_str()).await;
        }
        result
    }
}
