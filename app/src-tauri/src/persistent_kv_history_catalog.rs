//! 全局目录只用于显式历史浏览，跨项目预览不会授予当前IDE执行其他项目的权限。
use super::*;

const HISTORY_PAGE_SIZE: usize = 100;
const MAX_QUERY_CHARACTERS: usize = 200;

fn kind(meta: &Value) -> &'static str {
    if meta["workspaceKind"] == "project" && meta["workspacePath"].as_str().is_some_and(|path| !path.trim().is_empty()) {
        "project"
    } else { "default" }
}

impl HistoryDocument {
    fn legacy_code(&self) -> Result<Vec<Box<RawValue>>, String> {
        self.fields.get("code").map(|raw| serde_json::from_str(raw.get())
            .map_err(|_| "代码会话列表格式无效".into())).unwrap_or_else(|| Ok(Vec::new()))
    }

    /// 全部历史采用有修订的有界游标，不截断为“最近200条”，正文仍留在原生层。
    pub(super) fn global_list(&self, workspace: &str, request: &Value, raw: &str) -> Result<Value, String> {
        let query = request["query"].as_str().unwrap_or("").trim().to_lowercase();
        if query.chars().count() > MAX_QUERY_CHARACTERS { return Err("历史搜索范围过长".into()); }
        let filter = request["kind"].as_str().unwrap_or("all");
        if !matches!(filter, "all" | "default" | "project") { return Err("历史分类无效".into()); }
        let archived = request["archived"] == true;
        let revision = data::hash(format!("{raw}\n{filter}\n{archived}\n{query}").as_bytes());
        let offset = match request.get("cursor").filter(|value| !value.is_null()) {
            None => 0,
            Some(value) => {
                let (known, offset) = value.as_str().and_then(|cursor| cursor.split_once(':')).ok_or("历史分页无效")?;
                if known != revision { return Err("历史列表已变化，请刷新后继续读取".into()); }
                offset.parse::<usize>().map_err(|_| "历史分页无效")?
            }
        };
        let code = self.legacy_code()?;
        let mut rows = Vec::new();
        for (index, item) in self.work.iter().chain(&code).enumerate() {
            let meta = self.meta(item)?;
            let path = meta["workspacePath"].as_str().unwrap_or("");
            if archived != meta["archivedAt"].as_str().is_some_and(|value| !value.is_empty())
                || filter != "all" && kind(&meta) != filter { continue; }
            let searchable = format!("{} {}", meta["title"].as_str().unwrap_or(""), path).to_lowercase();
            if !searchable.contains(&query) { continue; }
            rows.push(json!({"id":meta["id"],"title":meta["title"],"updatedAt":meta["updatedAt"],
                "archived":archived,"pinned":meta["pinned"]==true,"unread":meta["attention"]==true,
                "model":meta["model"],"revision":format!("native:{}", data::hash(item.get().as_bytes())),
                "listOrder":meta["listOrder"],"workspaceKind":kind(&meta),"workspacePath":path,
                "canManage":index < self.work.len() && data::workspace(path)==data::workspace(workspace),
                "canContinue":index < self.work.len() && !archived && data::workspace(path)==data::workspace(workspace)}));
        }
        rows.sort_by(|a,b| a["listOrder"].as_f64().unwrap_or(9007199254740991.0)
            .total_cmp(&b["listOrder"].as_f64().unwrap_or(9007199254740991.0))
            .then_with(|| (b["pinned"]==true).cmp(&(a["pinned"]==true)))
            .then_with(|| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or(""))));
        let total = rows.len();
        if offset > total { return Err("历史分页已失效，请刷新".into()); }
        let end = offset.saturating_add(HISTORY_PAGE_SIZE).min(total);
        let next = (end < total).then(|| format!("{revision}:{end}"));
        Ok(json!({"sessions":&rows[offset..end],"total":total,"nextCursor":next,"revision":revision,"omitted":total-end}))
    }

    /// 目标始终从同一用户的共享目录按唯一ID定位，缺页失败不替换成空白历史。
    pub(super) fn global_preview(&self, root: &Path, workspace: &str, request: &Value) -> Result<Value, String> {
        let id = request["sessionId"].as_str().filter(|id| valid_id(id)).ok_or("会话身份无效")?;
        let code = self.legacy_code()?;
        for (index, item) in self.work.iter().chain(&code).enumerate() {
            let meta = self.meta(item)?;
            if meta["id"] != id { continue; }
            let path = meta["workspacePath"].as_str().unwrap_or("");
            let session = if self.paged {
                data::project_session(root, &serde_json::from_str(item.get()).map_err(|_| "会话目录格式无效")?)?
            } else { self.value(item)? };
            return Ok(json!({"session":session,"revision":format!("native:{}",data::hash(item.get().as_bytes())),
                "workspaceKind":kind(&meta),"workspacePath":path,"canContinue":index < self.work.len()
                    && !meta["archivedAt"].as_str().is_some_and(|value| !value.is_empty())
                    && data::workspace(path)==data::workspace(workspace)}));
        }
        Err("历史会话不存在或已删除，请刷新列表".into())
    }
}
