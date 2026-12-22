use crate::{App, emit, session::Session};
use anyhow::{Context, Result, bail, ensure};
use russh_sftp::{client::SftpSession, protocol::OpenFlags};
use serde_json::{Value, json};
use std::{
    io,
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

pub struct Transfer {
    pub session: String,
    pub cancel: CancellationToken,
    pub done: CancellationToken,
}

pub async fn list(sftp: &SftpSession, path: &str) -> Result<Value> {
    let path = sftp.canonicalize(path).await?;
    let mut entries: Vec<_> = sftp
        .read_dir(path.clone())
        .await?
        .map(|entry| {
            let meta = entry.metadata();
            (
                entry.file_type().is_dir(),
                entry.file_name(),
                meta.size.unwrap_or_default(),
                meta.mtime.unwrap_or_default(),
            )
        })
        .collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let entries: Vec<_> = entries.into_iter().map(|(directory,name,size,modified)| json!({"directory":directory,"name":name,"size":size,"modified":modified})).collect();
    Ok(json!({"path":path,"entries":entries}))
}

pub async fn run(app: &App, session: &Session, remote: &str, upload: bool) -> Result<Value> {
    let options = if upload {
        json!({"title":"업로드 파일 선택"})
    } else {
        json!({"title":"다운로드 위치 선택", "name": remote.rsplit('/').next().unwrap_or(remote)})
    };
    let choice = app
        .dialog(if upload { "open" } else { "save" }, options)
        .await?;
    let Some(local) = choice.as_str().map(PathBuf::from) else {
        return Ok(Value::Null);
    };
    let sftp = session.sftp().await?;
    let remote = if upload {
        let name = local
            .file_name()
            .and_then(|s| s.to_str())
            .context("유효한 파일명이 아닙니다.")?;
        format!("{}/{name}", remote.trim_end_matches('/'))
    } else {
        remote.to_owned()
    };
    let overwrite = if upload {
        let exists = sftp.try_exists(remote.as_str()).await?;
        if exists && app.dialog("confirm", json!({"title":"파일 교체 확인", "message":format!("같은 이름의 원격 파일을 교체할까요?\n{remote}")})).await? != true {
            return Ok(Value::Null);
        }
        exists
    } else {
        tokio::fs::try_exists(&local).await?
    };
    copy_file(app, session, local, remote, upload, overwrite).await
}

async fn copy_file(
    app: &App,
    session: &Session,
    local: PathBuf,
    remote: String,
    upload: bool,
    overwrite: bool,
) -> Result<Value> {
    let sftp = session.sftp().await?;
    let id = uuid::Uuid::new_v4().to_string();
    let cancel = session.stop.child_token();
    let done = CancellationToken::new();
    {
        let mut running = app.transfers.lock().unwrap();
        ensure!(!session.stop.is_cancelled(), "연결이 종료되었습니다.");
        running.insert(
            id.clone(),
            Transfer {
                session: session.id.clone(),
                cancel: cancel.clone(),
                done: done.clone(),
            },
        );
    }
    let mut meter = Meter {
        session: &session.id,
        id: &id,
        bytes: 0,
        total: 0,
        cancel,
        last: Instant::now(),
    };
    let result = if upload {
        meter.upload(&sftp, &local, &remote, overwrite).await
    } else {
        meter.download(&sftp, &local, &remote, overwrite).await
    };
    let outcome = match result {
        Ok(()) => {
            meter.event("completed", "전송 완료");
            Ok(if upload { json!(remote) } else { json!(local) })
        }
        Err(error) if meter.cancel.is_cancelled() => {
            meter.event("cancelled", &format!("전송 취소: {error}"));
            Ok(Value::Null)
        }
        Err(error) => {
            meter.event("error", &error.to_string());
            Err(error)
        }
    };
    app.transfers.lock().unwrap().remove(&id);
    done.cancel();
    outcome
}

async fn same_file(sftp: &SftpSession, local: &std::path::Path, remote: &str) -> Result<bool> {
    let mut file = tokio::fs::File::open(local).await?;
    let meta = file.metadata().await?;
    ensure!(meta.is_file(), "비교할 일반 파일을 지정하세요.");
    if sftp.metadata(remote).await?.size != Some(meta.len()) {
        return Ok(false);
    }
    let mut other = sftp.open(remote).await?;
    let (mut left, mut right) = (vec![0; 32768], vec![0; 32768]);
    loop {
        let n = file.read(&mut left).await?;
        if n == 0 {
            return Ok(other.read(&mut right[..1]).await? == 0);
        }
        other.read_exact(&mut right[..n]).await?;
        if left[..n] != right[..n] {
            return Ok(false);
        }
    }
}

pub async fn automation(app: &App, session: &Session, body: &Value) -> Result<Value> {
    use crate::settings::string;
    use std::os::windows::fs::MetadataExt;
    let op = string(body, "operation", 1, 32)?;
    let request = string(body, "request", 36, 36)?;
    let active = || app.mcp.active_request(request) && !session.stop.is_cancelled();
    ensure!(active(), "파일 작업 요청이 종료되었습니다.");
    let local = PathBuf::from(string(body, "localPath", 1, 4096)?);
    ensure!(
        local.is_absolute()
            && matches!(local.components().next(),
        Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))),
        "로컬 드라이브의 전체 경로를 지정하세요."
    );
    let remote = string(body, "remotePath", 1, 4096)?.to_owned();
    ensure!(
        remote.starts_with('/') && !remote.split('/').any(|s| s == ".."),
        "원격 절대 경로를 지정하세요."
    );
    let overwrite = body["overwrite"] == true;
    let sftp = session.sftp().await?;
    match op {
        "compare_files" => return Ok(json!({"equal":same_file(&sftp,&local,&remote).await?})),
        "download_file" | "upload_file" => {
            let upload = op == "upload_file";
            let exists = if upload {
                sftp.try_exists(remote.as_str()).await?
            } else {
                tokio::fs::try_exists(&local).await?
            };
            ensure!(
                !exists || overwrite,
                "대상 파일이 이미 있습니다. 교체하려면 overwrite를 지정하세요."
            );
            ensure!(active(), "파일 작업 요청이 종료되었습니다.");
            return copy_file(app, session, local, remote, upload, exists).await;
        }
        "sync_directory" => {}
        _ => bail!("지원하지 않는 파일 작업입니다."),
    }
    let apply = body["apply"] == true;
    let mut dirs = vec![(local, remote)];
    let mut changes = Vec::new();
    let mut changed = 0;
    let (mut scanned, mut conflicts, mut copied) = (0, 0, 0);
    while let Some((dir, destination)) = dirs.pop() {
        ensure!(active(), "동기화가 중지되었습니다.");
        ensure!(
            tokio::fs::symlink_metadata(&dir).await?.file_attributes() & 0x400 == 0,
            "연결된 폴더는 동기화할 수 없습니다."
        );
        if sftp.try_exists(destination.as_str()).await? {
            ensure!(
                sftp.symlink_metadata(destination.as_str()).await?.is_dir(),
                "원격 디렉터리를 확인하세요."
            );
        } else if apply {
            sftp.create_dir(destination.as_str()).await?;
        }
        let mut entries = tokio::fs::read_dir(dir).await?;
        while let Some(entry) = entries.next_entry().await? {
            ensure!(active(), "동기화가 중지되었습니다.");
            let path = entry.path();
            let meta = tokio::fs::symlink_metadata(&path).await?;
            // 재분석 지점은 원본 폴더 외부를 가리킬 수 있다.
            if meta.file_attributes() & 0x400 != 0 {
                continue;
            }
            let file = entry
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("파일 이름을 확인하세요."))?;
            let target = format!("{}/{file}", destination.trim_end_matches('/'));
            if meta.is_dir() {
                dirs.push((path, target));
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            scanned += 1;
            let exists = sftp.try_exists(target.as_str()).await?;
            if exists {
                ensure!(
                    sftp.symlink_metadata(target.as_str()).await?.is_regular(),
                    "원격 일반 파일이 아닙니다."
                );
                if same_file(&sftp, &path, &target).await? {
                    continue;
                }
            }
            let blocked = exists && !overwrite;
            changed += 1;
            if blocked {
                conflicts += 1;
            }
            if changes.len() < 30 {
                changes.push(json!({"target":target.chars().take(180).collect::<String>(),"conflict":blocked}));
            }
            if apply && !blocked {
                ensure!(active(), "동기화가 중지되었습니다.");
                ensure!(
                    !copy_file(app, session, path, target, true, exists)
                        .await?
                        .is_null(),
                    "파일 전송이 취소되었습니다."
                );
                copied += 1;
            }
        }
    }
    Ok(
        json!({"preview":!apply,"scanned":scanned,"changed":changed,"copied":copied,"conflicts":conflicts,"changes":changes}),
    )
}

struct Meter<'a> {
    session: &'a str,
    id: &'a str,
    bytes: u64,
    total: u64,
    cancel: CancellationToken,
    last: Instant,
}

impl Meter<'_> {
    fn event(&self, state: &str, message: &str) {
        emit(
            json!({"kind":"event", "event":{"type":"transfer", "id":self.session, "transferId":self.id,
            "bytes":self.bytes,"total":self.total,"state":state,"message":message}}),
        );
    }

    async fn copy(
        &mut self,
        mut source: impl AsyncRead + Unpin,
        mut target: impl AsyncWrite + Unpin,
    ) -> Result<()> {
        let mut buf = [0; 32768];
        let cancel = self.cancel.clone();
        tokio::select! {
            _ = cancel.cancelled() => bail!("중단했습니다."),
            result = async {
                loop {
                    let n = source.read(&mut buf).await?;
                    if n == 0 { break; }
                    target.write_all(&buf[..n]).await?;
                    self.bytes += n as u64;
                    if self.last.elapsed() >= Duration::from_millis(100) { self.event("running", "전송 중"); self.last = Instant::now(); }
                }
                target.shutdown().await?;
                Ok(())
            } => result,
        }
    }

    async fn upload(
        &mut self,
        sftp: &SftpSession,
        local: &std::path::Path,
        remote: &str,
        overwrite: bool,
    ) -> Result<()> {
        let source = tokio::fs::File::open(local).await?;
        self.total = source.metadata().await?.len();
        self.event("running", &format!("업로드: {remote}"));
        ensure!(!self.cancel.is_cancelled(), "중단했습니다.");
        let temporary = format!("{remote}.dalbear-{}.part", self.id);
        let target = sftp
            .open_with_flags(
                temporary.as_str(),
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::EXCLUDE,
            )
            .await?;
        let result = async {
            self.copy(source, target).await?;
            ensure!(!self.cancel.is_cancelled(), "중단했습니다.");
            if overwrite {
                ensure!(
                    sftp.posix_rename(temporary.as_str(), remote).await?,
                    "서버가 원격 파일의 원자적 교체를 지원하지 않습니다."
                );
            } else {
                sftp.rename(temporary.as_str(), remote).await?;
            }
            Ok(())
        }
        .await;
        if result.is_err() && sftp.remove_file(temporary.as_str()).await.is_err() {
            return result.with_context(|| format!("미완료 파일을 확인하세요: {temporary}"));
        }
        result
    }

    async fn download(
        &mut self,
        sftp: &SftpSession,
        local: &std::path::Path,
        remote: &str,
        overwrite: bool,
    ) -> Result<()> {
        self.total = sftp.metadata(remote).await?.size.unwrap_or_default();
        self.event("running", &format!("다운로드: {remote}"));
        ensure!(!self.cancel.is_cancelled(), "중단했습니다.");
        let temporary =
            tempfile::NamedTempFile::new_in(local.parent().context("잘못된 저장 경로입니다.")?)?;
        let target = tokio::fs::File::from_std(temporary.reopen()?);
        self.copy(sftp.open(remote).await?, target).await?;
        ensure!(!self.cancel.is_cancelled(), "중단했습니다.");
        if overwrite {
            temporary.persist(local)?;
        } else {
            temporary
                .persist_noclobber(local)
                .map_err(|error| io::Error::from(error.error.kind()))?;
        }
        Ok(())
    }
}
