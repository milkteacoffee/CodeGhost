//! 历史正文按内容寻址分页；目录只保存轻量描述，所有页面先落盘，再提交目录。
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::{Path, PathBuf}};

pub const PAGE_MESSAGES: usize = 64;
pub const MAX_PAGE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessageInfo {
    pub digest: String,
    pub preview: Value,
    pub checkpoint: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page { pub hash: String, pub index: String, pub messages: Vec<MessageInfo> }
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Session { pub meta: Value, pub pages: Vec<Page> }
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog { pub history_format: u8, pub work: Vec<Session>, pub code: Vec<Session> }

pub fn hash(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
pub fn checked_hash(value: &str) -> Result<(), String> {
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("历史来源摘要无效".into());
    }
    Ok(())
}
pub fn unlinked(path: &Path) -> Result<(), String> {
    let info = fs::symlink_metadata(path).map_err(|e| format!("历史存储不可用：{e}"))?;
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes() & 0x400 != 0 { return Err("历史存储不允许目录联接".into()); }
    }
    if info.file_type().is_symlink() { return Err("历史存储不允许符号链接".into()); }
    Ok(())
}
pub fn directory(root: &Path, name: &str) -> Result<PathBuf, String> {
    if !root.is_absolute() { return Err("历史存储根目录必须为应用绝对路径".into()); }
    unlinked(root)?;
    let base = root.join("history-v1");
    if !base.exists() { fs::create_dir(&base).map_err(|e| e.to_string())?; }
    unlinked(&base)?;
    let path = base.join(name);
    if !path.exists() { fs::create_dir(&path).map_err(|e| e.to_string())?; }
    unlinked(&path)?;
    Ok(path)
}
pub fn write(root: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() as u64 > MAX_PAGE_BYTES { return Err("单个历史页面超过64MiB，原记录未替换".into()); }
    let digest = hash(bytes);
    let dir = directory(root, name)?;
    let path = dir.join(format!("{digest}.json"));
    if path.exists() { let _ = read(root, name, &digest)?; return Ok(digest); }
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    temp.write_all(bytes).and_then(|_| temp.as_file().sync_all()).map_err(|e| e.to_string())?;
    temp.persist(&path).map_err(|e| e.to_string())?;
    Ok(digest)
}
pub fn read(root: &Path, name: &str, digest: &str) -> Result<Vec<u8>, String> {
    checked_hash(digest)?;
    let path = directory(root, name)?.join(format!("{digest}.json"));
    unlinked(&path)?;
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_PAGE_BYTES { return Err("历史页面超限".into()); }
    let bytes = fs::read(path).map_err(|e| format!("历史页面读取失败：{e}"))?;
    if hash(&bytes) != digest { return Err("历史页面摘要不匹配，未回放或覆盖".into()); }
    Ok(bytes)
}
pub fn page_values(root: &Path, page: &Page) -> Result<Vec<Value>, String> {
    let values: Vec<Value> = serde_json::from_slice(&read(root, "pages", &page.hash)?).map_err(|_| "历史页面格式损坏")?;
    if values.len() != page.messages.len() { return Err("历史页面条数不匹配".into()); }
    for (message, info) in values.iter().zip(&page.messages) {
        if hash(&serde_json::to_vec(message).map_err(|e| e.to_string())?) != info.digest {
            return Err("历史消息摘要不匹配，未回放或覆盖".into());
        }
    }
    Ok(values)
}
pub fn parse(raw: &str) -> Result<Option<Catalog>, String> {
    let Ok(value) = serde_json::from_str::<Value>(raw) else { return Ok(None) };
    if value.get("historyFormat").is_none() { return Ok(None); }
    let catalog: Catalog = serde_json::from_value(value).map_err(|_| "历史目录格式损坏，未覆盖原记录")?;
    if catalog.history_format != 1 { return Err("历史目录版本不支持".into()); }
    let mut ids = std::collections::HashSet::new();
    for session in catalog.work.iter().chain(&catalog.code) {
        let id = session.meta["id"].as_str().filter(|id| !id.is_empty()).ok_or("历史会话ID损坏")?;
        if !ids.insert(id) || session.meta.get("messages").is_some() { return Err("历史会话重复或目录损坏".into()); }
        for page in &session.pages {
            checked_hash(&page.hash)?;
            checked_hash(&page.index)?;
            if page.messages.is_empty() || page.messages.len() > PAGE_MESSAGES { return Err("历史页面条数无效".into()); }
            for info in &page.messages {
                checked_hash(&info.digest)?;
                if !info.preview.is_object() || !info.preview["t"].is_string() { return Err("历史消息目录损坏".into()); }
            }
        }
    }
    Ok(Some(catalog))
}
pub fn workspace(value: &str) -> String {
    let mut path = value.trim().replace('\\', "/");
    if let Some(rest) = path.strip_prefix("//?/") {
        path = if rest.get(..4).is_some_and(|prefix| prefix.eq_ignore_ascii_case("unc/")) {
            format!("//{}", &rest[4..])
        } else { rest.to_string() };
    }
    while path.len() > 1 && path.ends_with('/') && !(path.len() == 3 && path.as_bytes()[1] == b':') { path.pop(); }
    if cfg!(windows) || path.as_bytes().get(1) == Some(&b':') { path.to_lowercase() } else { path }
}
pub fn session<'a>(catalog: &'a Catalog, id: &str, path: &str) -> Result<&'a Session, String> {
    catalog.work.iter().chain(&catalog.code).find(|s| s.meta["id"] == id
        && same_project(&s.meta, path))
        .ok_or_else(|| "当前项目下的历史会话不存在，或来源已删除".into())
}

/// 只在持久项目根确实包含当前目录时复用；拒绝词法回退越过项目边界。
pub fn same_project(meta: &Value, path: &str) -> bool {
    let contains = |root: &str, child: &str| {
        let root = workspace(root); let child = workspace(child);
        !root.is_empty() && ![root.as_str(), child.as_str()].iter().any(|value|
            value.split('/').any(|part| part == "." || part == ".."))
            && (root == child || child.starts_with(&(root.trim_end_matches('/').to_string() + "/")))
    };
    let working = meta["workspacePath"].as_str().unwrap_or("");
    if workspace(working).is_empty() { return workspace(path).is_empty(); }
    let root = meta["projectRootPath"].as_str().or(meta["continuationState"]["workspace"].as_str())
        .filter(|root| contains(root, working)).unwrap_or(working);
    contains(root, path)
}
pub fn projected(root: &Path, catalog: &Catalog) -> Result<String, String> {
    let render = |sessions: &[Session]| -> Result<Vec<Value>, String> {
        sessions.iter().map(|session| project_session(root, session)).collect()
    };
    let revision = hash(&serde_json::to_vec(catalog).map_err(|e| e.to_string())?);
    Ok(json!({"work":render(&catalog.work)?, "code":render(&catalog.code)?, "historyStore":{"revision":revision}}).to_string())
}

/// 单会话投影与全量兼容读取共用，保证消息位置、来源和并发修订一致。
pub fn project_session(root: &Path, session: &Session) -> Result<Value, String> {
    let mut meta = session.meta.clone();
    let count: usize = session.pages.iter().map(|page| page.messages.len()).sum();
    let mut messages = Vec::with_capacity(count);
    for (page_number, page) in session.pages.iter().enumerate() {
        let full = if page_number + 1 == session.pages.len() { Some(page_values(root, page)?) } else { None };
        for (index, info) in page.messages.iter().enumerate() {
            let position = messages.len();
            let mut message = full.as_ref().map(|values| values[index].clone()).unwrap_or_else(|| info.preview.clone());
            if full.is_none() {
                message["historyRef"] = json!({"sessionId":meta["id"], "page":page.hash, "index":index,
                    "digest":info.digest,"position":position,"checkpoint":info.checkpoint});
            }
            messages.push(message);
        }
    }
    meta["messages"] = json!(messages);
    Ok(meta)
}

/// 成功提交后仅回传可退出内存的目录，不重复读取或传输旧正文。
pub fn archived(catalog: &Catalog) -> Value {
    json!(catalog.work.iter().chain(&catalog.code).map(|session| {
        let mut position = 0;
        let mut items = Vec::new();
        for page in session.pages.iter().take(session.pages.len().saturating_sub(1)) {
            for (index, info) in page.messages.iter().enumerate() {
                let mut message = info.preview.clone();
                message["historyRef"] = json!({"sessionId":session.meta["id"],"page":page.hash,"index":index,
                    "position":position,"digest":info.digest,"checkpoint":info.checkpoint});
                items.push(json!({"position":position,"message":message}));
                position += 1;
            }
        }
        json!({"id":session.meta["id"],"workspacePath":session.meta["workspacePath"],"items":items})
    }).collect::<Vec<_>>())
}
