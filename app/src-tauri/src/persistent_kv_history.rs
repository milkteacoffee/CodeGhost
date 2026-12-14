use super::*;
use crate::history_catalog as data;
use serde_json::{json, value::RawValue, Value};
use std::collections::{BTreeMap, HashSet};
#[path = "persistent_kv_history_catalog.rs"]
mod catalog;

/// 保留其他会话的原始JSON，元数据操作不经过JS堆或重建无关正文。
struct HistoryDocument {
    fields: BTreeMap<String, Box<RawValue>>,
    work: Vec<Box<RawValue>>,
    paged: bool,
}

fn raw_value(value: &Value) -> Result<Box<RawValue>, String> {
    RawValue::from_string(value.to_string()).map_err(|_| "历史内容格式无效".into())
}

fn timestamp() -> Result<String, String> {
    time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339)
        .map_err(|_| "无法记录会话更新时间".into())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

impl HistoryDocument {
    fn parse(raw: &str) -> Result<Self, String> {
        let mut fields: BTreeMap<String, Box<RawValue>> = serde_json::from_str(raw)
            .map_err(|_| "历史存储格式无效，原记录未覆盖")?;
        let paged = fields.contains_key("historyFormat");
        if paged { data::parse(raw)?; }
        let work: Vec<Box<RawValue>> = match fields.remove("work") {
            Some(value) => serde_json::from_str(value.get()).map_err(|_| "工作会话列表格式无效")?,
            None => Vec::new(),
        };
        let document = Self { fields, work, paged };
        let mut ids = HashSet::new();
        for item in &document.work {
            let meta = document.meta(item)?;
            let id = meta["id"].as_str().filter(|id| valid_id(id)).ok_or("会话身份无效")?;
            if !ids.insert(id.to_owned()) { return Err("会话身份重复，原记录未覆盖".into()); }
        }
        if let Some(code) = document.fields.get("code") {
            let items: Vec<Box<RawValue>> = serde_json::from_str(code.get()).map_err(|_| "代码会话列表格式无效")?;
            for item in items {
                let meta = document.meta(&item)?;
                let id = meta["id"].as_str().filter(|id| valid_id(id)).ok_or("会话身份无效")?;
                if !ids.insert(id.to_owned()) { return Err("会话身份重复，原记录未覆盖".into()); }
            }
        }
        Ok(document)
    }

    fn value(&self, raw: &RawValue) -> Result<Value, String> {
        serde_json::from_str(raw.get()).map_err(|_| "会话内容格式无效".into())
    }

    fn meta(&self, raw: &RawValue) -> Result<Value, String> {
        let mut fields: BTreeMap<String, Box<RawValue>> = serde_json::from_str(raw.get()).map_err(|_| "会话内容格式无效")?;
        if self.paged { return serde_json::from_str(fields.get("meta").ok_or("会话元数据缺失")?.get()).map_err(|_| "会话元数据格式无效".into()); }
        fields.remove("messages");
        serde_json::to_value(fields).map_err(|_| "会话元数据格式无效".into())
    }

    fn index(&self, workspace: &str, id: &str) -> Result<usize, String> {
        self.work.iter().position(|item| self.meta(item).is_ok_and(|meta|
            meta["id"] == id && data::workspace(meta["workspacePath"].as_str().unwrap_or("")) == data::workspace(workspace)))
            .ok_or_else(|| "会话不存在或不属于当前项目".into())
    }

    fn revision(&self, index: usize) -> String {
        format!("native:{}", data::hash(self.work[index].get().as_bytes()))
    }

    fn projected(&self, root: &Path, workspace: &str, selected: Option<&str>) -> Result<String, String> {
        let mut work = Vec::new();
        let mut revisions = serde_json::Map::new();
        for (index, item) in self.work.iter().enumerate() {
            let meta = self.meta(item)?;
            if data::workspace(meta["workspacePath"].as_str().unwrap_or("")) != data::workspace(workspace) { continue; }
            let id = meta["id"].as_str().ok_or("会话身份无效")?;
            revisions.insert(id.into(), json!(self.revision(index)));
            if selected == Some(id) {
                work.push(if self.paged {
                    let session = serde_json::from_str(item.get()).map_err(|_| "会话目录格式无效")?;
                    data::project_session(root, &session)?
                } else { self.value(item)? });
            } else { work.push(meta); }
        }
        Ok(json!({"work":work,"projection":"read-only","nativeRevisions":revisions}).to_string())
    }

    fn list(&self, workspace: &str, archived: bool) -> Result<Value, String> {
        let mut rows = Vec::new();
        for (index, item) in self.work.iter().enumerate() {
            let meta = self.meta(item)?;
            if data::workspace(meta["workspacePath"].as_str().unwrap_or("")) != data::workspace(workspace)
                || archived != meta["archivedAt"].as_str().is_some_and(|value| !value.is_empty()) { continue; }
            rows.push(json!({"id":meta["id"],"title":meta["title"],"updatedAt":meta["updatedAt"],
                "archived":archived,"pinned":meta["pinned"]==true,"unread":meta["attention"]==true,
                "model":meta["model"],"revision":self.revision(index),"listOrder":meta["listOrder"]}));
        }
        rows.sort_by(|a, b| a["listOrder"].as_f64().unwrap_or(9007199254740991.0)
            .total_cmp(&b["listOrder"].as_f64().unwrap_or(9007199254740991.0))
            .then_with(|| (b["pinned"] == true).cmp(&(a["pinned"] == true)))
            .then_with(|| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or(""))));
        let omitted = rows.len().saturating_sub(200); rows.truncate(200);
        Ok(json!({"sessions":rows,"omitted":omitted}))
    }

    fn set_meta(&mut self, index: usize, meta: Value) -> Result<(), String> {
        let mut value = self.value(&self.work[index])?;
        if self.paged { value["meta"] = meta; }
        else {
            let messages = value.as_object_mut().unwrap().remove("messages");
            value = meta;
            if let Some(messages) = messages { value["messages"] = messages; }
        }
        self.work[index] = raw_value(&value)?; Ok(())
    }

    fn serialize(mut self) -> Result<String, String> {
        let work = serde_json::to_string(&self.work).map_err(|_| "会话写入格式无效")?;
        self.fields.insert("work".into(), RawValue::from_string(work).map_err(|_| "会话写入格式无效")?);
        serde_json::to_string(&self.fields).map_err(|_| "历史写入格式无效".into())
    }
}

/// 读取不迁移旧格式；32MB的无关正文停留在原生层，不进入64MiB JS堆。
pub fn scoped_view(root: &Path, raw: &str, workspace: &str, selected: Option<&str>) -> Result<String, String> {
    HistoryDocument::parse(raw)?.projected(root, workspace, selected)
}

fn scope(workspace: &str) -> Result<(), String> {
    if !Path::new(workspace).is_absolute() { return Err("历史项目范围无效".into()); }
    Ok(())
}

impl PersistentKvStore {
    /// 共享历史元数据事务；锁内校验目标修订，只改目标，保留其他会话原始JSON。
    pub fn history_operation(&self, workspace: &str, request: &Value) -> Result<Value, String> {
        scope(workspace)?;
        let action = request["action"].as_str().ok_or("会话操作无效")?;
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        let path = self.path("codeghost.sessions")?;
        let raw = read_file(&path)?.unwrap_or_else(|| "{\"work\":[]}".into());
        let mut document = HistoryDocument::parse(&raw)?;
        if action == "sessionList" {
            return if request["scope"] == "all" { document.global_list(workspace, request, &raw) }
                else { document.list(workspace, request["archived"] == true) };
        }
        if action == "sessionPreview" { return document.global_preview(self.app_data_root(), workspace, request); }
        let id = request["sessionId"].as_str().ok_or("会话身份无效")?;
        let index = document.index(workspace, id)?;
        let mut meta = document.meta(&document.work[index])?;
        if action == "sessionInfo" { return Ok(json!({"sessionId":id,"title":meta["title"],
            "revision":document.revision(index),"running":meta["status"]=="run",
            "archived":meta["archivedAt"].as_str().is_some_and(|value| !value.is_empty())})); }
        if meta["status"] == "run" { return Err("会话仍在执行，请结束后操作".into()); }
        if request["revision"] != document.revision(index) { return Err("会话已变化，请刷新后重试".into()); }
        match action {
            "sessionRename" => {
                let title = request["title"].as_str().map(str::trim).filter(|title|
                    !title.is_empty() && title.chars().count() <= 120 && !title.chars().any(char::is_control)).ok_or("会话名称需为1至120字")?;
                meta["title"] = json!(title);
                meta["updatedAt"] = json!(timestamp()?);
                document.set_meta(index, meta)?;
            }
            "sessionDelete" => { document.work.remove(index); }
            "sessionPin" => { meta["pinned"] = json!(request["pinned"] == true); document.set_meta(index, meta)?; }
            "sessionArchive" => {
                if request["archived"] == true { meta["archivedAt"] = json!(timestamp()?); }
                else { meta.as_object_mut().unwrap().remove("archivedAt"); }
                document.set_meta(index, meta)?;
            }
            "sessionMove" => move_session(&mut document, workspace, index, &request["targetSessionId"])? ,
            "sessionFork" => fork_session(&mut document, self.app_data_root(), workspace, &request["fork"])? ,
            _ => return Err("不支持的原生会话操作".into()),
        }
        let paged = document.paged;
        let next = document.serialize()?;
        let next = if paged { next } else {
            crate::history_store::prepare(self.app_data_root(), Some(&raw), &next)?.unwrap_or(next)
        };
        HistoryDocument::parse(&next)?;
        validate_value_size(&path, next.len() as u64)?;
        write_atomic(&path, &next)?;
        Ok(json!({}))
    }
}

fn move_session(document: &mut HistoryDocument, workspace: &str, source: usize, target: &Value) -> Result<(), String> {
    let target = document.index(workspace, target.as_str().ok_or("排序目标无效")?)?;
    if source == target { return Ok(()); }
    let item = document.work.remove(source);
    document.work.insert(if source < target { target - 1 } else { target }, item);
    for index in 0..document.work.len() {
        let mut meta = document.meta(&document.work[index])?;
        if data::workspace(meta["workspacePath"].as_str().unwrap_or("")) == data::workspace(workspace) {
            meta["listOrder"] = json!(index); document.set_meta(index, meta)?;
        }
    }
    Ok(())
}

fn fork_session(document: &mut HistoryDocument, root: &Path, workspace: &str, fork: &Value) -> Result<(), String> {
    let id = fork["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 256).ok_or("新会话身份无效")?;
    if data::workspace(fork["workspacePath"].as_str().unwrap_or("")) != data::workspace(workspace)
        || document.work.iter().any(|item| document.meta(item).is_ok_and(|meta| meta["id"] == id))
        || !fork["messages"].is_array() { return Err("新会话范围或内容无效".into()); }
    let value = if document.paged {
        let raw = json!({"historyFormat":1,"work":document.work,"code":[]}).to_string();
        let catalog = data::parse(&raw)?.ok_or("历史目录无效")?;
        serde_json::to_value(crate::history_store::encode_session(root, fork, &catalog)?).map_err(|_| "新会话编码失败")?
    } else { fork.clone() };
    document.work.insert(0, raw_value(&value)?); Ok(())
}
