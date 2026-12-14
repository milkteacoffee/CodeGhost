//! 原始Git补丁用于校验/应用，解码后的完整材料用于审查；二者显式绑定。
use crate::{
    batch_transaction::FileChange, encoded_text, refactor_fs::RefactorResult, refactor_git,
    source_files::context_policy,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidatePatch {
    #[serde(skip)]
    bytes: Vec<u8>,
    pub content: String,
    pub raw_base64: String,
    pub raw_sha256: String,
}
impl CandidatePatch {
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
    pub fn len(&self) -> usize {
        self.content.len()
    }
    pub fn counts(&self) -> (usize, usize) {
        let lines = self.bytes.split(|byte| *byte == b'\n');
        (
            lines
                .clone()
                .filter(|line| line.starts_with(b"+") && !line.starts_with(b"+++"))
                .count(),
            lines
                .filter(|line| line.starts_with(b"-") && !line.starts_with(b"---"))
                .count(),
        )
    }
}

fn view(bytes: Option<&[u8]>, hint: Option<&str>) -> RefactorResult<serde_json::Value> {
    let Some(bytes) = bytes else {
        return Ok(serde_json::Value::Null);
    };
    let selected = if encoding_rs::Encoding::for_bom(bytes).is_some()
        || !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok()
    {
        None
    } else {
        hint
    };
    let document = encoded_text::decode(bytes, selected)?;
    if !document.identity.roundtrip {
        return Err("候选无法无损解码，保留工作树供人工检查".into());
    }
    Ok(serde_json::json!({"text":document.text,"identity":document.identity}))
}

pub fn create(
    path: &Path,
    root: &Path,
    baseline: &str,
    changes: &[FileChange],
    bytes: Vec<u8>,
) -> RefactorResult<CandidatePatch> {
    let raw_sha256 = encoded_text::digest(&bytes);
    let raw_base64 = STANDARD.encode(&bytes);
    let requires_view = std::str::from_utf8(&bytes).is_err()
        || changes.iter().any(|change| {
            change.content_base64.is_some()
                || change
                    .content
                    .as_ref()
                    .is_some_and(|text| text.contains('\0'))
        });
    let content = if !requires_view {
        String::from_utf8(bytes.clone()).map_err(|_| "Git补丁编码不一致")?
    } else {
        if bytes.len() > 120_000 {
            return Err("候选超过完整解码审查容量；保留工作树，未自动合并".into());
        }
        let policy = context_policy::load(root)?;
        let mut files = Vec::new();
        let mut retained = raw_base64.len();
        for change in changes {
            let before = if change.expected_hash == "missing" {
                None
            } else {
                Some(refactor_git::checked(
                    path,
                    &["show", &format!("{baseline}:{}", change.path)],
                    None,
                )?)
            };
            let after = change.after_bytes()?;
            let file = serde_json::json!({"path":change.path,"before":view(before.as_deref(),policy.source_encoding.as_deref())?,
                "after":view(after.as_deref(),policy.source_encoding.as_deref())?});
            retained += serde_json::to_vec(&file)
                .map_err(|_| "候选审查材料编码失败")?
                .len();
            if retained > 120_000 {
                return Err("完整解码审查材料超过容量；保留工作树，不能省略后合并".into());
            }
            files.push(file);
        }
        serde_json::to_string(&serde_json::json!({"format":"codeghost-encoded-review-v1",
            "note":"原始Git补丁以base64保留，decodedFiles是完整无损解码视图；显示文本不能直接作为git apply输入。guessed为推测，不是已确认编码。",
            "rawPatchBase64":raw_base64,"rawPatchSha256":raw_sha256,"decodedFiles":files})).map_err(|_|"候选审查材料编码失败")?
    };
    Ok(CandidatePatch {
        bytes,
        content,
        raw_base64,
        raw_sha256,
    })
}

pub fn retained(value: serde_json::Value) -> RefactorResult<String> {
    if let Some(text) = value.as_str() {
        return Ok(text.into());
    }
    let content = value
        .get("content")
        .and_then(|value| value.as_str())
        .ok_or("归档补丁正文缺失")?;
    let encoded = value
        .get("rawBase64")
        .and_then(|value| value.as_str())
        .ok_or("归档原始补丁缺失")?;
    let bytes = STANDARD.decode(encoded).map_err(|_| "归档原始补丁损坏")?;
    if value.get("rawSha256").and_then(|value| value.as_str())
        != Some(encoded_text::digest(&bytes).as_str())
    {
        return Err("归档原始补丁散列不匹配".into());
    }
    Ok(content.into())
}
