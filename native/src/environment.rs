//! Only the current Windows user can restore saved environment values.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

fn dpapi(mut data: Vec<u8>, encrypt: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len().try_into()?,
        pbData: data.as_mut_ptr(),
    };
    let mut label = *b"dalbearXterm/local-environment/v1";
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: label.len() as u32,
        pbData: label.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // Both input buffers live until the call returns. DPAPI allocates the result.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        ensure!(
            ok != 0,
            "Windows 계정에서 환경 변수를 보호하거나 복원할 수 없습니다."
        );
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(bytes)
    }
}

pub fn seal(text: &str) -> Result<String> {
    Ok(STANDARD.encode(dpapi(text.as_bytes().to_vec(), true)?))
}
pub fn open(text: &str) -> Result<String> {
    String::from_utf8(dpapi(STANDARD.decode(text)?, false)?).context("환경 변수 복원 실패")
}

pub fn transform(data: &mut Value, encrypt: bool) -> Result<()> {
    fn profile(p: &mut Value, encrypt: bool) -> Result<()> {
        if p["kind"] != "local" {
            return Ok(());
        }
        let fields = p.as_object_mut().unwrap();
        if encrypt {
            if let Some(text) = fields.remove("environment") {
                fields.insert(
                    "protectedEnvironment".into(),
                    Value::String(seal(text.as_str().context("환경 변수 형식 오류")?)?),
                );
            }
        } else if let Some(blob) = fields.remove("protectedEnvironment") {
            fields.insert(
                "environment".into(),
                Value::String(open(blob.as_str().context("환경 변수 형식 오류")?)?),
            );
        }
        Ok(())
    }
    if let Some(items) = data.get_mut("profiles").and_then(Value::as_array_mut) {
        for item in items {
            profile(item, encrypt)?;
        }
    }
    if let Some(items) = data.get_mut("workspaces").and_then(Value::as_array_mut) {
        for item in items {
            if let Some(tabs) = item.get_mut("tabs").and_then(Value::as_array_mut) {
                for tab in tabs {
                    profile(tab, encrypt)?;
                }
            }
        }
    }
    Ok(())
}

#[test]
fn roundtrip_saved_environments() {
    let p = serde_json::json!({"kind":"local","environment":"BOARD=한글"});
    let original = serde_json::json!({"profiles":[p],"workspaces":[{"tabs":[p]}]});
    let mut saved = original.clone();
    transform(&mut saved, true).unwrap();
    assert!(!saved.to_string().contains("BOARD"));
    transform(&mut saved, false).unwrap();
    assert_eq!(saved, original);
}
