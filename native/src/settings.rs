use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub struct Store {
    file: PathBuf,
    data: Value,
}

impl Store {
    pub fn load(directory: PathBuf) -> Result<Self> {
        let file = directory.join("settings.json");
        let mut data = match fs::read(&file) {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({
                "version": 1, "profiles": [], "knownHosts": {}
            }),
            Err(error) => return Err(error.into()),
        };
        ensure!(
            data["version"] == 1 && data["knownHosts"].is_object(),
            "지원하지 않는 설정 파일입니다."
        );
        let legacy = data["profiles"].as_array().is_some_and(|profiles| profiles.iter().any(|p| p.get("environment").is_some()))
            || data["workspaces"].as_array().is_some_and(|spaces| spaces.iter().any(|space|
                space["tabs"].as_array().is_some_and(|tabs| tabs.iter().any(|p| p.get("environment").is_some()))));
        crate::environment::transform(&mut data, false)?;
        let defaults = json!({
            "theme": "light", "home": {"background": null, "logoDataUrl": null},
            "commands": [], "highlights": [], "workspaces": [],
            "ai-startup": {"enabled": false, "approveAllSends": false, "approveAllActions": false, "shareAllOutput": false},
            "display": {
                "fontFamily": "Cascadia Mono, Consolas, \"Malgun Gothic\", monospace", "fontSize": 13,
                "lineHeight": 1.15, "cursorStyle": "block", "cursorBlink": true, "scrollback": 5000
            }
        });
        let object = data.as_object_mut().context("설정 형식 오류")?;
        for (key, value) in defaults.as_object().unwrap() {
            object.entry(key.clone()).or_insert_with(|| value.clone());
        }
        for (field, maximum) in [
            ("profiles", 1000),
            ("commands", 500),
            ("highlights", 100),
            ("workspaces", 50),
        ] {
            let items = data[field].as_array_mut().context("설정 목록 형식 오류")?;
            ensure!(items.len() <= maximum, "설정 목록 한도 초과");
            for item in items {
                *item = clean(field, item.clone())?;
            }
        }
        for field in ["theme", "home", "display", "ai-startup"] {
            data[field] = clean(field, data[field].clone())?;
        }
        let mut store = Self { file, data };
        if legacy { store.update(|_| Ok(()))?; }
        Ok(store)
    }

    pub fn get(&self, key: &str) -> Value {
        self.data[key].clone()
    }

    fn update(&mut self, change: impl FnOnce(&mut Value) -> Result<()>) -> Result<()> {
        let mut next = self.data.clone();
        change(&mut next)?;
        let directory = self.file.parent().context("설정 경로 오류")?;
        fs::create_dir_all(directory)?;
        let mut temp = tempfile::NamedTempFile::new_in(directory)?;
        let mut disk = next.clone();
        crate::environment::transform(&mut disk, true)?;
        serde_json::to_writer_pretty(&mut temp, &disk)?;
        temp.flush()?;
        temp.as_file().sync_all()?;
        temp.persist(&self.file)?;
        self.data = next;
        Ok(())
    }

    pub fn set(&mut self, field: &str, value: Value) -> Result<Value> {
        let value = clean(field, value)?;
        self.update(|data| {
            data[field] = value.clone();
            Ok(())
        })?;
        Ok(value)
    }

    pub fn edit(&mut self, field: &str, body: Value, save: bool, max: usize) -> Result<Value> {
        let id = id(&body, "id")?.to_owned();
        let item = save.then(|| clean(field, body)).transpose()?;
        self.update(|data| {
            let items = data[field].as_array_mut().unwrap();
            items.retain(|existing| existing["id"] != id);
            if let Some(item) = item {
                ensure!(items.len() < max, "저장 목록이 가득 찼습니다.");
                items.push(item);
            }
            Ok(())
        })?;
        Ok(self.get(field))
    }

    pub fn fingerprint(&self, host: &str, port: u16) -> Option<String> {
        self.data["knownHosts"][host_index(host, port)]
            .as_str()
            .map(str::to_owned)
    }

    pub fn trust(&mut self, host: &str, port: u16, fingerprint: String) -> Result<()> {
        self.update(|data| {
            data["knownHosts"][host_index(host, port)] = json!(fingerprint);
            Ok(())
        })
    }
}

fn host_index(host: &str, port: u16) -> String {
    json!([host.to_lowercase(), port]).to_string()
}

pub fn id<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    let id = string(value, key, 36, 36)?;
    ensure!(Uuid::parse_str(id).is_ok(), "잘못된 ID입니다.");
    Ok(id)
}

pub fn string<'a>(v: &'a Value, key: &str, min: usize, max: usize) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|s| (min..=max).contains(&s.encode_utf16().count()))
        .context("입력값을 확인하세요.")
}

pub fn number(v: &Value, key: &str, min: u64, max: u64) -> Result<u64> {
    v[key]
        .as_u64()
        .filter(|n| (min..=max).contains(n))
        .context("입력값을 확인하세요.")
}

pub fn flag(v: &Value, key: &str) -> Result<bool> {
    v[key].as_bool().context("입력값을 확인하세요.")
}

fn choice<'a>(v: &'a Value, choices: &[&str]) -> Result<&'a str> {
    v.as_str()
        .filter(|s| choices.contains(s))
        .context("입력값을 확인하세요.")
}

fn color(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
    })
}

pub fn clean(field: &str, mut v: Value) -> Result<Value> {
    let fields: &[&str] = match field {
        "theme" => {
            choice(&v, &["light", "dark"])?;
            return Ok(v);
        }
        "home" => {
            ensure!(
                v.get("background").is_some_and(|v| v.is_null() || color(v)),
                "배경색을 확인하세요."
            );
            ensure!(
                v.get("logoDataUrl").is_some_and(|v| v.is_null()
                    || v.as_str().is_some_and(|s| {
                        s.len() <= 400000
                            && s.strip_prefix("data:image/png;base64,").is_some_and(|b| {
                                !b.is_empty()
                                    && b.bytes()
                                        .all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c))
                            })
                    })),
                "로고 형식을 확인하세요."
            );
            &["background", "logoDataUrl"]
        }
        "display" => {
            let font = string(&v, "fontFamily", 1, 200)?.trim();
            ensure!(!font.is_empty(), "글꼴 이름을 확인하세요.");
            v["fontFamily"] = json!(font);
            number(&v, "fontSize", 8, 32)?;
            ensure!(
                v["lineHeight"]
                    .as_f64()
                    .is_some_and(|x| (1.0..=2.0).contains(&x)),
                "줄 간격을 확인하세요."
            );
            choice(&v["cursorStyle"], &["block", "underline", "bar"])?;
            flag(&v, "cursorBlink")?;
            number(&v, "scrollback", 100, 200000)?;
            &[
                "fontFamily",
                "fontSize",
                "lineHeight",
                "cursorStyle",
                "cursorBlink",
                "scrollback",
            ]
        }
        "highlights" => {
            id(&v, "id")?;
            string(&v, "pattern", 1, 200)?;
            ensure!(color(&v["color"]), "하이라이트 색상을 확인하세요.");
            for key in ["caseSensitive", "regex", "enabled"] {
                flag(&v, key)?;
            }
            &[
                "id",
                "pattern",
                "color",
                "caseSensitive",
                "regex",
                "enabled",
            ]
        }
        "commands" => {
            name_and_id(&mut v)?;
            string(&v, "body", 1, 4096)?;
            choice(&v["mode"], &["text", "hex"])?;
            choice(&v["eol"], &["none", "cr", "lf", "crlf"])?;
            &["id", "name", "body", "mode", "eol"]
        }
        "ai-startup" => {
            // 이전 버전의 시작 설정에는 앱 조작 승인 항목이 없다.
            v.as_object_mut().context("시작 설정 형식 오류")?
                .entry("approveAllActions").or_insert(json!(false));
            for key in ["enabled", "approveAllSends", "approveAllActions", "shareAllOutput"] {
                flag(&v, key)?;
            }
            &["enabled", "approveAllSends", "approveAllActions", "shareAllOutput"]
        }
        "workspaces" => {
            name_and_id(&mut v)?;
            let tabs = v["tabs"]
                .as_array_mut()
                .context("작업 공간 탭을 확인하세요.")?;
            ensure!(
                (1..=50).contains(&tabs.len()),
                "작업 공간은 탭을 1~50개 저장할 수 있습니다."
            );
            for tab in tabs.iter_mut() {
                *tab = clean("profiles", tab.take())?;
            }
            let last = tabs.len() as u64 - 1;
            let active = number(&v, "active", 0, last)?;
            if !v["secondary"].is_null() {
                ensure!(
                    number(&v, "secondary", 0, last)? != active,
                    "작업 공간의 분할 탭을 확인하세요."
                );
            }
            if v.get("secondaryFirst").is_some() {
                flag(&v, "secondaryFirst")?;
            }
            if let Some(panes) = v.get("panes") {
                let panes = panes.as_array().context("작업 공간의 분할 배치를 확인하세요.")?;
                let active = Value::from(active);
                ensure!(
                    (2..=4).contains(&panes.len()) && panes.contains(&active)
                        && panes.iter().enumerate().all(|(index, pane)| {
                            pane.as_u64().is_some_and(|position| position <= last)
                                && !panes[..index].contains(pane)
                        }),
                    "작업 공간의 분할 배치를 확인하세요."
                );
            }
            &[
                "id",
                "name",
                "tabs",
                "active",
                "secondary",
                "secondaryFirst",
                "panes",
                "project",
            ]
        }
        "profiles" => {
            name_and_id(&mut v)?;
            match choice(&v["kind"], &["serial", "ssh", "local"])? {
                "serial" => {
                    string(&v, "path", 1, 256)?;
                    number(&v, "baudRate", 50, 4_000_000)?;
                    number(&v, "dataBits", 5, 8)?;
                    ensure!(
                        matches!(v["stopBits"].as_f64(), Some(1.0 | 1.5 | 2.0)),
                        "정지 비트를 확인하세요."
                    );
                    choice(&v["parity"], &["none", "even", "odd", "mark", "space"])?;
                    choice(&v["flowControl"], &["none", "hardware", "software"])?;
                    choice(&v["eol"], &["none", "cr", "lf", "crlf"])?;
                    flag(&v, "localEcho")?;
                    if let Some(usb) = v.get("usbDevice") {
                        v["usbDevice"] = json!({
                            "vid": number(usb, "vid", 0, 65535)?,
                            "pid": number(usb, "pid", 0, 65535)?,
                            "serialNumber": string(usb, "serialNumber", 1, 256)?
                        });
                    }
                    &[
                        "id",
                        "name",
                        "kind",
                        "path",
                        "baudRate",
                        "dataBits",
                        "stopBits",
                        "parity",
                        "flowControl",
                        "eol",
                        "usbDevice",
                        "localEcho",
                    ]
                }
                "ssh" => {
                    let host = string(&v, "host", 1, 253)?.trim();
                    ensure!(!host.is_empty(), "SSH 호스트 이름을 확인하세요.");
                    v["host"] = json!(host);
                    number(&v, "port", 1, 65535)?;
                    string(&v, "username", 1, 128)?;
                    string(&v, "privateKeyPath", 0, 4096)?;
                    choice(&v["auth"], &["key", "password"])?;
                    &[
                        "id",
                        "name",
                        "kind",
                        "host",
                        "port",
                        "username",
                        "auth",
                        "privateKeyPath",
                    ]
                }
                _ => {
                    if v.get("startupScript").is_some() {
                        let script = string(&v, "startupScript", 1, 4096)?;
                        ensure!(
                            matches!(script.as_bytes(), [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic())
                                && Path::new(script)
                                    .extension()
                                    .is_some_and(|ext| ext.eq_ignore_ascii_case("ps1"))
                                && !script.chars().any(char::is_control),
                            "PowerShell 스크립트의 전체 .ps1 경로를 입력하세요."
                        );
                    }
                    if v.get("cwd").is_some() {
                        let cwd = string(&v, "cwd", 1, 4096)?;
                        ensure!(Path::new(cwd).is_absolute() && !cwd.chars().any(char::is_control), "시작 폴더를 확인하세요.");
                    }
                    if v.get("environment").is_some() {
                        for line in string(&v, "environment", 1, 4096)?.split('\n') {
                            let (key, val) = line.split_once('=').context("환경 변수 형식을 확인하세요.")?;
                            ensure!(key.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                                && !val.contains(['\r','\0']), "환경 변수 형식을 확인하세요.");
                        }
                    }
                    &["id", "name", "kind", "startupScript", "cwd", "environment"]
                }
            }
        }
        _ => bail!("지원하지 않는 설정입니다."),
    };
    // 요청과 기존 설정에서 비밀번호 등 저장 스키마 밖의 필드를 제거한다.
    v.as_object_mut()
        .context("설정 형식 오류")?
        .retain(|key, _| fields.contains(&key.as_str()));
    Ok(v)
}

fn name_and_id(v: &mut Value) -> Result<()> {
    id(v, "id")?;
    let name = string(v, "name", 1, 100)?.trim();
    ensure!(!name.is_empty(), "이름을 입력하세요.");
    v["name"] = json!(name);
    Ok(())
}
