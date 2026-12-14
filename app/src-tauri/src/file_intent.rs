use crate::workspace::WorkspaceState;
use same_file::Handle;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

pub(crate) fn protected(command: &str) -> bool {
    matches!(
        command,
        "write_file"
            | "replace_text"
            | "write_binary_file"
            | "create_dir"
            | "delete_file"
            | "remove_empty_dir"
            | "guarded_task_edit"
    )
}

#[derive(PartialEq)]
struct Binding {
    root: Handle,
    target: PathBuf,
    anchor: Handle,
    stamp: Option<(u64, std::time::SystemTime)>,
    digest: String,
}
#[derive(Default)]
pub(crate) struct Registry(Mutex<HashMap<[u8; 32], (Instant, Binding)>>);

fn bind(ws: &WorkspaceState, command: &str, args: &Value) -> Result<Binding, String> {
    if !protected(command) {
        return Err("未知文件操作".into());
    }
    let mode =
        serde_json::from_value(args["executionMode"].clone()).map_err(|_| "无效的文件操作权限")?;
    let scoped = ws.for_execution(mode);
    let root = args["workspacePath"].as_str();
    let path = if command == "guarded_task_edit" {
        &args["arguments"]["path"]
    } else {
        &args["path"]
    };
    let target = scoped.resolve_for_write_for(root, path.as_str().ok_or("缺少文件路径")?)?;
    let root = Handle::from_path(scoped.root_for(root)?).map_err(|_| "无法核验项目身份")?;
    let mut ancestor = target.as_path();
    while !ancestor.try_exists().map_err(|_| "无法核验目标")? {
        ancestor = ancestor.parent().ok_or("目标缺少父目录")?;
    }
    let anchor = Handle::from_path(ancestor).map_err(|_| "无法固定文件身份")?;
    let stamp = if ancestor == target && target.is_file() {
        let meta = std::fs::metadata(&target).map_err(|_| "无法核验目标版本")?;
        Some((meta.len(), meta.modified().map_err(|_| "无法核验文件时间")?))
    } else {
        None
    };
    let mut fields = args.as_object().ok_or("文件参数无效")?.clone();
    fields.remove("fileTicket");
    fields.remove("__codeghostOperationId");
    let raw = serde_json::to_vec(&(command, fields)).map_err(|_| "无法核验文件参数")?;
    Ok(Binding {
        root,
        target,
        anchor,
        stamp,
        digest: crate::container_journal::digest(&raw),
    })
}

pub(crate) fn issue(ws: &WorkspaceState, command: &str, args: &Value) -> Result<String, String> {
    let binding = bind(ws, command, args)?;
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|_| "无法创建文件凭据")?;
    let mut entries = ws.file_intents.0.lock().map_err(|_| "文件授权不可用")?;
    let now = Instant::now();
    entries.retain(|_, (deadline, _)| *deadline > now);
    if entries.len() >= 64 {
        return Err("待确认文件操作过多".into());
    }
    entries.insert(key, (now + Duration::from_secs(120), binding));
    Ok(key.iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn discard(ws: &WorkspaceState, ticket: &str) -> Result<(), String> {
    ws.file_intents
        .0
        .lock()
        .map_err(|_| "文件授权不可用")?
        .remove(&crate::run_access::parse_key(ticket)?);
    Ok(())
}

pub(crate) fn consume(ws: &WorkspaceState, command: &str, args: &Value) -> Result<(), String> {
    let key = crate::run_access::parse_key(args["fileTicket"].as_str().ok_or("缺少文件单次凭据")?)?;
    let (deadline, expected) = ws
        .file_intents
        .0
        .lock()
        .map_err(|_| "文件授权不可用")?
        .remove(&key)
        .ok_or("文件凭据失效")?;
    if deadline <= Instant::now() || expected != bind(ws, command, args)? {
        return Err("文件目标、参数或权限已变化".into());
    }
    Ok(())
}

#[tauri::command]
pub fn prepare_file_action(
    workspace: tauri::State<'_, WorkspaceState>,
    operation: String,
    parameters: Value,
) -> Result<String, String> {
    issue(&workspace, &operation, &parameters)
}
#[tauri::command]
pub fn discard_file_action(
    workspace: tauri::State<'_, WorkspaceState>,
    ticket: String,
) -> Result<(), String> {
    discard(&workspace, &ticket)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn rejects_reuse_substitution_and_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let ws = WorkspaceState::new(dir.path().into());
        let mut args = json!({"path":"target","content":"first"});
        let op = "write_file";
        assert!(consume(&ws, op, &args).is_err());
        args["fileTicket"] = json!(issue(&ws, op, &args).unwrap());
        assert!(consume(&ws, "delete_file", &args).is_err());
        assert!(consume(&ws, op, &args).is_err());
        args["fileTicket"] = json!(issue(&ws, op, &args).unwrap());
        args["content"] = json!("changed");
        assert!(consume(&ws, op, &args).is_err());
        args["fileTicket"] = json!(issue(&ws, op, &args).unwrap());
        std::fs::write(dir.path().join("target"), "replacement").unwrap();
        assert!(consume(&ws, op, &args).is_err());
        args["fileTicket"] = json!(issue(&ws, op, &args).unwrap());
        consume(&ws, op, &args).unwrap();
        assert!(consume(&ws, op, &args).is_err());
    }
}
