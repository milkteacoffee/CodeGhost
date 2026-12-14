//! KV会话键的兼容层：旧数据只在首次写入时迁移，旧源文件保留独立备份。
use crate::history_catalog::{self as data, Catalog, MessageInfo, Page, Session, PAGE_MESSAGES};
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path};

fn preview(message: &Value) -> Value {
    let mut value = json!({});
    for key in ["t", "id", "runId", "createdAt", "time", "usage", "usageByRoute", "commandWarnings", "compaction"] {
        if let Some(field) = message.get(key) { value[key] = field.clone(); }
    }
    value
}
fn checkpoint(message: &Value) -> bool {
    message["contextMessages"].as_array().is_some_and(|items| items.iter().any(|item|
        item["contextCheckpoint"] == true && item["role"] == "user" && item["content"].as_str()
            .is_some_and(|text| text.starts_with("<conversation_summary>\n") && text.ends_with("\n</conversation_summary>"))))
}
fn load_reference(root: &Path, old: &Catalog, reference: &Value, target: &Value,
    cache: &mut HashMap<String, Vec<Value>>) -> Result<Value, String> {
    let id = reference["sessionId"].as_str().ok_or("历史引用缺少会话")?;
    let source = data::session(old, id, target["workspacePath"].as_str().unwrap_or(""))?;
    let hash = reference["page"].as_str().ok_or("历史引用缺少页面")?;
    let page = source.pages.iter().find(|p| p.hash == hash).ok_or("历史引用已失效，请重新加载")?;
    let index = reference["index"].as_u64().ok_or("历史引用位置无效")? as usize;
    if page.messages.get(index).is_none_or(|m| m.digest != reference["digest"]) { return Err("历史引用内容不匹配".into()); }
    if !cache.contains_key(hash) { cache.insert(hash.into(), data::page_values(root, page)?); }
    Ok(cache[hash][index].clone())
}
pub(crate) fn encode_session(root: &Path, input: &Value, old: &Catalog) -> Result<Session, String> {
    let id = input["id"].as_str().filter(|v| !v.is_empty() && v.len() <= 256).ok_or("历史会话ID无效")?;
    let messages = input["messages"].as_array().ok_or("历史消息列表无效")?;
    let mut pages = Vec::new();
    let mut cache = HashMap::new();
    let original = data::session(old, id, input["workspacePath"].as_str().unwrap_or("")).ok();
    for (page_number, block) in messages.chunks(PAGE_MESSAGES).enumerate() {
        let reuse = block[0].get("historyRef").and_then(|reference| {
            let source = data::session(old, reference["sessionId"].as_str()?, input["workspacePath"].as_str().unwrap_or("")).ok()?;
            let page = source.pages.iter().find(|p| p.hash == reference["page"])?;
            (page.messages.len() == block.len() && block.iter().enumerate().all(|(index, message)| {
                let r = &message["historyRef"];
                r["page"] == page.hash && r["index"] == index && r["digest"] == page.messages[index].digest
                    && r["sessionId"] == reference["sessionId"]
            })).then(|| page.clone())
        });
        if let Some(page) = reuse { pages.push(page); continue; }
        let mut values = Vec::with_capacity(block.len());
        for (index, message) in block.iter().enumerate() {
            let mut body = if let Some(reference) = message.get("historyRef") {
                load_reference(root, old, reference, input, &mut cache)?
            } else { message.clone() };
            if !body["t"].is_string() { return Err("历史消息类型无效，原文未覆盖".into()); }
            if !body["id"].is_string() {
                body["id"] = json!(format!("history-{}", &data::hash(format!("{id}:{}:{}", pages.len(), index).as_bytes())[..24]));
            }
            values.push(body);
        }
        // 已展开的历史也按内容复用，不在每次追加时重写和重建旧页索引。
        if let Some(page) = original.and_then(|session| session.pages.get(page_number)) {
            if page.messages.len() == values.len() && values.iter().zip(&page.messages).all(|(value, info)|
                data::hash(value.to_string().as_bytes()) == info.digest) {
                pages.push(page.clone());
                continue;
            }
        }
        let hash = data::write(root, "pages", &serde_json::to_vec(&values).map_err(|e| e.to_string())?)?;
        let infos = values.iter().map(|message| Ok(MessageInfo { digest: data::hash(&serde_json::to_vec(message).map_err(|e| e.to_string())?),
            preview: preview(message), checkpoint: checkpoint(message) })).collect::<Result<Vec<_>, String>>()?;
        let index = crate::history_search::build_index(root, &values)?;
        pages.push(Page { hash, index, messages: infos });
    }
    let mut meta = input.clone();
    meta.as_object_mut().ok_or("会话格式无效")?.remove("messages");
    if meta["turnCount"].is_null() { meta["turnCount"] = json!(messages.iter().filter(|m| m["t"] == "user").count()); }
    meta["id"] = json!(id);
    Ok(Session { meta, pages })
}
pub fn prepare(root: &Path, previous: Option<&str>, incoming: &str) -> Result<Option<String>, String> {
    let paged = previous.map(data::parse).transpose()?.flatten();
    let value = match serde_json::from_str::<Value>(incoming) {
        Ok(value) => value,
        Err(_) if paged.is_some() => return Err("历史快照损坏，未覆盖原记录".into()),
        Err(_) => return Ok(None),
    };
    let eligible = ["work", "code"].iter().any(|key| value[key].as_array().is_some_and(|items| !items.is_empty()
        && items.iter().all(|s| s["id"].is_string() && s["messages"].is_array())));
    if paged.is_none() && !eligible { return Ok(None); }
    if !value.is_object() || ["work", "code"].iter().any(|key| value.get(key).is_some_and(|items| !items.is_array()))
        || value.as_object().unwrap().keys().any(|key| !["work", "code", "historyStore"].contains(&key.as_str())) {
        return Err("历史快照格式无效，未覆盖原记录".into());
    }
    if let Some(old) = &paged {
        let revision = data::hash(&serde_json::to_vec(old).map_err(|e| e.to_string())?);
        if value["historyStore"]["revision"] != revision { return Err("STORAGE_CONFLICT: 历史已被其他进程更新，原记录未覆盖，请重新载入".into()); }
    }
    let old = paged.unwrap_or_default();
    let encode = |key: &str| -> Result<Vec<Session>, String> {
        value[key].as_array().map(|items| items.iter().map(|s| encode_session(root, s, &old)).collect()).unwrap_or_else(|| Ok(Vec::new()))
    };
    let catalog = Catalog { history_format: 1, work: encode("work")?, code: encode("code")? };
    let raw = serde_json::to_string(&catalog).map_err(|e| e.to_string())?;
    data::parse(&raw)?;
    if previous.is_some() && old.history_format == 0 {
        // 备份只创建一次，迁移失败时原KV和备份均不被删改。
        data::write(root, "migration", previous.unwrap().as_bytes())?;
    }
    Ok(Some(raw))
}
pub fn project(root: &Path, raw: &str) -> Result<String, String> {
    match data::parse(raw)? { Some(catalog) => data::projected(root, &catalog), None => Ok(raw.into()) }
}
/// 列表不读正文，单条历史只展开目标末页；旧内联快照保持只读兼容。
pub fn view(root: &Path, raw: &str, workspace: &str, session_id: Option<&str>) -> Result<String, String> {
    let Some(catalog) = data::parse(raw)? else { return Ok(raw.into()) };
    let mut work = Vec::new();
    for session in &catalog.work {
        if !data::same_project(&session.meta, workspace) { continue; }
        let selected = session_id.is_some_and(|id| session.meta["id"] == id)
            && (session.meta["archivedAt"].is_null() || session.meta["archivedAt"] == "");
        work.push(if selected { data::project_session(root, session)? } else { session.meta.clone() });
    }
    Ok(json!({"work": work, "projection": "read-only"}).to_string())
}
pub fn receipt(_root: &Path, raw: &str) -> Result<Value, String> {
    Ok(match data::parse(raw)? {
        Some(catalog) => json!({"historyStore":{"revision": data::hash(&serde_json::to_vec(&catalog).map_err(|e| e.to_string())?)},"archived":data::archived(&catalog)}),
        None => Value::Null,
    })
}
