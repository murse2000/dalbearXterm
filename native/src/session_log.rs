use chrono::{SecondsFormat, Utc};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Write},
    path::Path,
};
use vte::{Parser, Perform};

use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use windows_sys::Win32::Storage::FileSystem::*;

// Expire only handles created by this log, never a name which may have been reused.
fn expire(file: &File) -> io::Result<()> {
    let info = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&info as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
pub struct SessionLog {
    keep: usize,
    previous: std::collections::VecDeque<(BufWriter<File>, BufWriter<File>)>,
    base: std::path::PathBuf,
    limit: u64,
    bytes: u64,
    day: chrono::NaiveDate,
    daily: bool,
    part: u32,
    raw: BufWriter<File>,
    text: BufWriter<File>,
    parser: Parser,
    line_start: bool,
}

impl SessionLog {
    pub fn open(path: &Path, limit: u64, daily: bool, keep: usize) -> io::Result<Self> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        if keep > 0 {
            options.access_mode(FILE_GENERIC_WRITE | DELETE);
        }
        let raw = options.open(path)?;
        let mut text_path = path.as_os_str().to_os_string();
        text_path.push(".txt");
        match options.open(text_path) {
            Ok(text) => Ok(Self {
                base: path.to_owned(),
                keep,
                previous: Default::default(),
                limit,
                bytes: 0,
                day: Utc::now().date_naive(),
                daily,
                part: 0,
                raw: BufWriter::new(raw),
                text: BufWriter::new(text),
                parser: Parser::new(),
                line_start: true,
            }),
            Err(error) => {
                drop(raw);
                let _ = fs::remove_file(path);
                Err(error)
            }
        }
    }

    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        let mut pending = bytes;
        while !pending.is_empty() {
            let rollover = self.daily && self.day != Utc::now().date_naive();
            if self.bytes > 0 && (rollover || self.bytes >= self.limit) {
                self.raw.flush()?;
                self.text.flush()?;
                self.part += 1;
                let mut name = self.base.as_os_str().to_owned();
                name.push(format!(".{:04}", self.part));
                let next = Self::open(Path::new(&name), self.limit, self.daily, self.keep)?;
                let old = (
                    std::mem::replace(&mut self.raw, next.raw),
                    std::mem::replace(&mut self.text, next.text),
                );
                if self.keep > 0 {
                    self.previous.push_back(old);
                    if self.previous.len() >= self.keep {
                        let (raw, text) = self.previous.pop_front().unwrap();
                        expire(raw.get_ref())?;
                        expire(text.get_ref())?;
                    }
                }
                self.day = next.day;
                self.bytes = 0;
                self.line_start = true;
            }
            let n = pending.len().min((self.limit - self.bytes) as usize);
            self.raw.write_all(&pending[..n])?;
            self.bytes += n as u64;
            self.write_text(&pending[..n])?;
            pending = &pending[n..];
        }
        Ok(())
    }
    fn write_text(&mut self, bytes: &[u8]) -> io::Result<()> {
        let plain = terminal_text(&mut self.parser, bytes);
        for line in plain.split_inclusive('\n') {
            if self.line_start {
                write!(
                    self.text,
                    "[{}] ",
                    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
                )?;
            }
            self.text.write_all(line.as_bytes())?;
            self.line_start = line.ends_with('\n');
        }
        Ok(())
    }

    pub fn finish(mut self) -> io::Result<()> {
        let raw = self.raw.flush();
        let text = self.text.flush();
        raw.and(text)
    }
}

pub fn terminal_text(parser: &mut Parser, bytes: &[u8]) -> String {
    let mut plain = PlainText(String::new());
    parser.advance(&mut plain, bytes);
    plain.0
}

struct PlainText(String);
impl Perform for PlainText {
    fn print(&mut self, c: char) {
        self.0.push(c);
    }
    fn execute(&mut self, byte: u8) {
        if matches!(byte, b'\r' | b'\n' | b'\t' | 8) {
            self.0.push(byte.into());
        }
    }
}

#[test]
fn log_parts_preserve_bytes_and_never_replace_existing_files() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("test.bin");
    let mut log = SessionLog::open(&path, 4, false, 0).unwrap();
    log.write("한글".as_bytes()).unwrap();
    log.write(b"123").unwrap();
    log.finish().unwrap();
    let all = ["test.bin", "test.bin.0001", "test.bin.0002"]
        .map(|n| fs::read(tmp.path().join(n)).unwrap())
        .concat();
    assert_eq!(all, "한글123".as_bytes());
    assert!(SessionLog::open(&path, 4, false, 0).is_err());
}

#[test]
fn retention_keeps_only_selected_parts_of_this_log() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().join("log");
    let mut log = SessionLog::open(&base, 2, false, 2).unwrap();
    log.write(b"123456").unwrap();
    log.finish().unwrap();
    assert!(!base.exists() && !dir.path().join("log.txt").exists());
    assert_eq!(fs::read(dir.path().join("log.0001")).unwrap(), b"34");
    assert_eq!(fs::read(dir.path().join("log.0002")).unwrap(), b"56");
}
