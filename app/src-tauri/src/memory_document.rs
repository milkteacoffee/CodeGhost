//! 可读 Markdown 是记忆正文的唯一新格式；元数据和长度边界保护任意 Markdown 内容的无损往返。
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

const HEADER: &str = "<!-- codeghost-memory-v1 -->\n\n";
const ENTRY: &str = "<!-- codeghost-entry ";
const END: &str = " -->\n";

pub fn is_memory_key(key: &str) -> bool {
    matches!(key, "codeghost.user-memory.v1" | "codeghost.project-memory.v1")
}

pub fn encode(raw: &str) -> Result<String, String> {
    let records: Vec<Value> = serde_json::from_str(raw).map_err(|_| "记忆列表损坏，未覆盖原数据")?;
    let mut document = String::from(HEADER);
    for record in records {
        let mut metadata = record.as_object().cloned().ok_or("记忆条目格式无效")?;
        let content = metadata.remove("content").and_then(|value| value.as_str().map(String::from)).ok_or("记忆正文格式无效")?;
        let frame = json!({"record":metadata,"contentBytes":content.len()}).to_string()
            .replace('<', "\\u003c").replace('>', "\\u003e");
        document.push_str(ENTRY); document.push_str(&frame); document.push_str(END);
        document.push_str(&content); document.push_str("\n\n");
    }
    Ok(document)
}

pub fn decode(document: &str) -> Result<String, String> {
    Ok(Value::Array(decode_records(document)?).to_string())
}

fn decode_records(document: &str) -> Result<Vec<Value>, String> {
    let mut rest = document.strip_prefix(HEADER).ok_or("Markdown 记忆头损坏，未按空记忆处理")?;
    let mut records = Vec::new();
    while !rest.is_empty() {
        let entry = rest.strip_prefix(ENTRY).ok_or("Markdown 记忆条目边界损坏")?;
        let (header, body) = entry.split_once(END).ok_or("Markdown 记忆元数据不完整")?;
        let frame: Value = serde_json::from_str(header).map_err(|_| "Markdown 记忆元数据损坏")?;
        let bytes = frame["contentBytes"].as_u64().and_then(|n|usize::try_from(n).ok()).ok_or("Markdown 记忆正文长度无效")?;
        let content = body.get(..bytes).ok_or("Markdown 记忆正文不完整")?;
        rest = body.get(bytes..).and_then(|value|value.strip_prefix("\n\n")).ok_or("Markdown 记忆结束边界损坏")?;
        let mut record = frame["record"].as_object().cloned().ok_or("Markdown 记忆条目无效")?;
        if record.contains_key("content") { return Err("Markdown 记忆正文重复定义".into()); }
        record.insert("content".into(), Value::String(content.into()));
        records.push(Value::Object(record));
    }
    Ok(records)
}

fn storage_error(error: std::io::Error) -> String { format!("Markdown 记忆存储失败：{error}") }

/// 事实新版本保存为内容寻址 Markdown，历史 JSON 版本仍可读取和校验。
pub fn write_fact(root: &Path, record: &Value) -> Result<String, String> {
    let document = encode(&json!([record]).to_string())?;
    let digest = crate::history_catalog::hash(document.as_bytes());
    let directory = crate::history_catalog::directory(root, "fact-versions")?;
    let path = directory.join(format!("{digest}.md"));
    if path.exists() { read_fact(root, &digest)?; return Ok(digest); }
    let mut file = tempfile::NamedTempFile::new_in(&directory).map_err(storage_error)?;
    file.write_all(document.as_bytes()).map_err(storage_error)?;
    file.as_file().sync_all().map_err(storage_error)?;
    file.persist(path).map_err(|error|storage_error(error.error))?;
    Ok(digest)
}

pub fn read_fact(root: &Path, digest: &str) -> Result<Value, String> {
    use crate::history_catalog as data;
    data::checked_hash(digest)?;
    let path = data::directory(root, "fact-versions")?.join(format!("{digest}.md"));
    if !path.exists() {
        return serde_json::from_slice(&data::read(root, "fact-versions", digest)?).map_err(|_| "事实版本损坏".into());
    }
    data::unlinked(&path)?;
    if fs::metadata(&path).map_err(storage_error)?.len() > data::MAX_PAGE_BYTES { return Err("事实版本超限".into()); }
    let text = fs::read_to_string(path).map_err(storage_error)?;
    if data::hash(text.as_bytes()) != digest { return Err("事实版本散列不匹配".into()); }
    let records = decode_records(&text)?;
    if records.len() != 1 { return Err("事实版本条目数无效".into()); }
    Ok(records.into_iter().next().unwrap())
}

#[cfg(test)]
#[path = "memory_document_tests.rs"]
mod tests;
