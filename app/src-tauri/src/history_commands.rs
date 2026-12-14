use crate::{fact_store, history_search, persistent_kv::{PersistentKvLock, PersistentKvStore}};
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, Manager, State, WebviewWindow};

/// GUI与原生CLI共享同一套历史来源校验；工作区由宿主工具上下文传入。
pub fn dispatch(root: &Path, operation: &str, args: &Value) -> Result<Value, String> {
    if operation == "status" { return Ok(json!({"schema":1,"pageMessages":64})); }
    if operation.starts_with("facts_") {
        if operation == "facts_propose" {
            let catalog = PersistentKvStore::from_app_data(root)?.session_catalog()?;
            crate::history_catalog::session(&catalog, args["sessionId"].as_str().ok_or("候选缺少当前会话")?,
                args["workspacePath"].as_str().ok_or("候选缺少当前项目")?)?;
        }
        if operation == "facts_commit" && args["source"]["kind"] == "history" {
            let catalog = PersistentKvStore::from_app_data(root)?.session_catalog()?;
            history_search::read_source(root, &catalog, &json!({"workspacePath":args["workspacePath"],"sourceId":args["source"]["ref"]}))?;
        }
        return fact_store::dispatch(root, operation, args);
    }
    let catalog = PersistentKvStore::from_app_data(root)?.session_catalog()?;
    match operation {
        "search" => history_search::search(root, &catalog, args),
        "page" => history_search::page(root, &catalog, args),
        "read" => history_search::read_source(root, &catalog, args),
        _ => Err("未知历史操作".into()),
    }
}

/// CLI没有用户审核界面，只允许提出候选；不能自行提交生效/停用/恢复。
pub fn dispatch_agent(root: &Path, operation: &str, args: &Value) -> Result<Value, String> {
    if !["status", "search", "read", "page", "facts_list", "facts_versions", "facts_active", "facts_propose"].contains(&operation) {
        return Err("事实生效、停用和恢复须由用户在桌面版本库逐次确认".into());
    }
    dispatch(root, operation, args)
}

#[tauri::command]
pub async fn history_request(app: AppHandle, window: WebviewWindow, _lock: State<'_, PersistentKvLock>,
    operation: String, args: Value) -> Result<Value, String> {
    if window.label() != "main" { return Err("此窗口无权访问项目历史或事实".into()); }
    let root = app.path().app_local_data_dir().map_err(|e|e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || dispatch(&root, &operation, &args)).await.map_err(|e|e.to_string())?
}
