use chrono::{SecondsFormat, Utc};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Write},
    path::Path,
};
use vte::{Parser, Perform};

pub struct SessionLog {
    raw: BufWriter<File>,
    text: BufWriter<File>,
    parser: Parser,
    line_start: bool,
}

impl SessionLog {
    pub fn open(path: &Path) -> io::Result<Self> {
        let raw = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut text_path = path.as_os_str().to_os_string();
        text_path.push(".txt");
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(text_path)
        {
            Ok(text) => Ok(Self {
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
        self.raw.write_all(bytes)?;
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
