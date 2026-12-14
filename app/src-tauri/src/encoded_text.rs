//! 源文件编码合同：严格解码、显式旧编码、原始字节身份与无损回写。
use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE, UTF_8};
use serde::Serialize;
use sha2::{Digest, Sha256};

pub const LABELS: &[&str] = &[
    "UTF-8",
    "UTF-16LE",
    "UTF-16BE",
    "GBK",
    "gb18030",
    "Big5",
    "Shift_JIS",
    "windows-1252",
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextIdentity {
    pub encoding: String,
    pub bom_bytes: usize,
    pub guessed: bool,
    pub roundtrip: bool,
    pub raw_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_sha256: Option<String>,
    pub source_bytes: usize,
}

#[derive(Debug)]
pub struct Document {
    pub text: String,
    pub identity: TextIdentity,
    charset: &'static Encoding,
    bom: Vec<u8>,
}

pub fn charset(label: &str) -> Result<&'static Encoding, String> {
    let value = Encoding::for_label(label.trim().as_bytes())
        .ok_or("TEXT_ENCODING_UNSUPPORTED: 不支持此文本编码")?;
    if !LABELS.contains(&value.name()) {
        return Err("TEXT_ENCODING_UNSUPPORTED: 此编码未纳入无损文件合同".into());
    }
    Ok(value)
}

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn decode(bytes: &[u8], requested: Option<&str>) -> Result<Document, String> {
    if bytes.starts_with(&[0xff, 0xfe, 0, 0]) || bytes.starts_with(&[0, 0, 0xfe, 0xff]) {
        return Err("TEXT_ENCODING_UNSUPPORTED: UTF-32 尚未纳入无损文件合同".into());
    }
    let explicit = requested
        .filter(|value| !value.is_empty() && *value != "auto")
        .map(charset)
        .transpose()?;
    let detected = Encoding::for_bom(bytes);
    if let (Some(selected), Some((bom, _))) = (explicit, detected) {
        if selected != bom {
            return Err("TEXT_ENCODING_BOM_CONFLICT: 指定编码与文件BOM不一致，未读取或写入".into());
        }
    }
    let (encoding, prefix, guessed) = if let Some((encoding, size)) = detected {
        (encoding, size, false)
    } else if let Some(encoding) = explicit {
        (encoding, 0, false)
    } else if bytes.contains(&0) {
        return Err("TEXT_ENCODING_REQUIRED: 无BOM的UTF-16或二进制文件，请显式指定encoding".into());
    } else if std::str::from_utf8(bytes).is_ok() {
        (UTF_8, 0, false)
    } else {
        (GB18030, 0, true)
    };
    // UTF-8沿用既有read_file的BOM字符行为；UTF-16将标记与正文分开。
    let payload = if encoding == UTF_8 {
        bytes
    } else {
        &bytes[prefix..]
    };
    let text = encoding
        .decode_without_bom_handling_and_without_replacement(payload)
        .ok_or_else(|| {
            format!(
                "TEXT_ENCODING_INVALID: 无法按{}严格解码；请指定正确encoding，不会替换坏字节",
                encoding.name()
            )
        })?
        .into_owned();
    if text.chars().any(|value| {
        value == '\0' || value.is_control() && !matches!(value, '\r' | '\n' | '\t' | '\u{c}')
    }) {
        return Err("TEXT_BINARY_REJECTED: 文件包含二进制控制字符，不能当作源码处理".into());
    }
    let mut document = Document {
        text,
        charset: encoding,
        bom: bytes[..prefix].to_vec(),
        identity: TextIdentity {
            encoding: encoding.name().into(),
            bom_bytes: prefix,
            guessed,
            roundtrip: false,
            raw_sha256: digest(bytes),
            read_sha256: None,
            source_bytes: bytes.len(),
        },
    };
    document.identity.roundtrip = document
        .encode(&document.text, bytes.len())
        .is_ok_and(|encoded| encoded == bytes);
    Ok(document)
}

impl Document {
    pub fn encode(&self, text: &str, limit: usize) -> Result<Vec<u8>, String> {
        if text.len() > limit.saturating_mul(3) {
            return Err("TEXT_ENCODE_LIMIT: 转码内容超过有界预算".into());
        }
        let mut bytes = if self.charset == UTF_8 && text.starts_with('\u{feff}') {
            Vec::new()
        } else {
            self.bom.clone()
        };
        if self.charset == UTF_16LE || self.charset == UTF_16BE {
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&if self.charset == UTF_16LE {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
                if bytes.len() > limit {
                    return Err("TEXT_ENCODE_LIMIT: 编码后文件超过编辑上限".into());
                }
            }
        } else {
            let (encoded, _, errors) = self.charset.encode(text);
            if errors {
                return Err("TEXT_UNMAPPABLE: 新文本含原编码无法表示的字符，文件未改动".into());
            }
            bytes.extend_from_slice(&encoded);
        }
        if bytes.len() > limit {
            return Err("TEXT_ENCODE_LIMIT: 编码后文件超过编辑上限".into());
        }
        Ok(bytes)
    }

    pub fn confirm_edit(
        &self,
        expected_sha256: Option<&str>,
        full_write: bool,
    ) -> Result<(), String> {
        if !self.identity.roundtrip {
            return Err("TEXT_NOT_ROUNDTRIPPABLE: 原始字节不能无损往返，文件未改动".into());
        }
        if self.identity.guessed {
            return Err(format!(
                "TEXT_ENCODING_CONFIRM_REQUIRED: 当前{}仅为推测，请显式指定encoding后重试",
                self.identity.encoding
            ));
        }
        if let Some(expected) = expected_sha256 {
            if expected.len() != 64 || expected != self.identity.raw_sha256 {
                return Err("TEXT_PREIMAGE_CONFLICT: 原始字节SHA-256已变化，文件未改动".into());
            }
        } else if full_write && self.charset != UTF_8 {
            return Err("TEXT_PREIMAGE_REQUIRED: 完整覆盖旧编码文件须提供读取结果的expected_sha256；局部修改优先replace_text".into());
        }
        Ok(())
    }
}

pub fn write_bytes(
    existing: Option<&[u8]>,
    text: &str,
    encoding: Option<&str>,
    expected: Option<&str>,
    limit: usize,
) -> Result<Vec<u8>, String> {
    if let Some(bytes) = existing {
        let document = decode(bytes, encoding)?;
        document.confirm_edit(expected, true)?;
        document.encode(text, limit)
    } else {
        if expected.is_some() {
            return Err("TEXT_PREIMAGE_CONFLICT: 预期文件不存在，未创建新文件".into());
        }
        let selected = encoding.filter(|value| *value != "auto").unwrap_or("UTF-8");
        let mut document = decode(&[], Some(selected))?;
        if document.charset == UTF_16LE {
            document.bom = vec![0xff, 0xfe];
        }
        if document.charset == UTF_16BE {
            document.bom = vec![0xfe, 0xff];
        }
        document.encode(text, limit)
    }
}

pub fn replace_bytes(
    bytes: &[u8],
    old: &str,
    new: &str,
    all: bool,
    encoding: Option<&str>,
    expected: Option<&str>,
    limit: usize,
) -> Result<(Vec<u8>, usize), String> {
    let document = decode(bytes, encoding)?;
    document.confirm_edit(expected, false)?;
    let (text, count) = crate::text_edit::replace_exact(&document.text, old, new, all, limit)?;
    Ok((document.encode(&text, limit)?, count))
}

#[cfg(test)]
#[path = "encoded_text_tests.rs"]
mod tests;
