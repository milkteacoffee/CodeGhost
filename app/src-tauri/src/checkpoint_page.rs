use super::*;
use crate::text_file_page::{PageRequest, TextPage};

/// 仅允许查看所选任务记录的路径；原始快照先校验摘要，正文采用独立只读分页。
pub(crate) fn page_at(workspace: &WorkspaceState, workspace_path: &str, input: &serde_json::Value) -> Result<TextPage> {
    let root = workspace.root_for(Some(workspace_path))?;
    let run = input["runId"].as_str().ok_or("缺少任务快照")?; validate_run_id(run)?;
    let path = normalize_relative(input["path"].as_str().ok_or("缺少文件路径")?)?;
    if is_inside_checkpoint_dir(&path) { return Err("不允许直接浏览内部检查点路径".into()); }
    let request: PageRequest = serde_json::from_value(input.clone()).map_err(|_| "文本分页参数无效")?;
    let _guard = GATE.lock().map_err(|_| "检查点状态不可用")?;
    let index_path = change_path(&root, &format!("{CHECKPOINT_DIR}/{run}/index.json"))?;
    let mut budget = MAX_INDEX_BYTES;
    let ChangeRead::Bytes(bytes) = change_read(&index_path, &root, &mut budget, MAX_INDEX_BYTES)? else {
        return Err("检查点不存在或索引过大，原始内容无法读取".into());
    };
    let index: CheckpointIndex = serde_json::from_slice(&bytes).map_err(|_| "检查点索引无效")?;
    if index.run_id != run || index.workspace_identity != workspace_identity(&root)? || index.entries.len() > MAX_FILES {
        return Err("检查点身份不匹配".into());
    }
    let matches: Vec<_> = index.entries.iter().filter(|entry| entry.path == path).collect();
    if matches.len() != 1 { return Err("文件不属于所选任务的唯一记录".into()); }
    let entry = matches[0];
    let (selected, snapshot) = match input["side"].as_str() {
        Some("current") => (change_path(&root, &path)?, None),
        Some("before") => {
            if !entry.existed { return Err("该文件为本轮新增，没有修改前内容".into()); }
            let source = change_path(&root, &format!("{CHECKPOINT_DIR}/{run}/files/{}", content_name(&path)))?;
            if entry.size > MAX_FILE { return Err("原始快照超过记录上限".into()); }
            (source, Some(crate::text_file_page::SnapshotIdentity { bytes: entry.size, digest: &entry.digest }))
        }
        _ => return Err("文件预览类型无效".into()),
    };
    crate::text_file_page::read_checked_page(&selected, &root, &request, snapshot)
}

#[tauri::command]
pub fn read_task_file_page(workspace: State<'_, WorkspaceState>, workspace_path: String,
    request: serde_json::Value) -> Result<TextPage> {
    page_at(&workspace, &workspace_path, &request)
}

#[cfg(test)]
#[path = "checkpoint_page_tests.rs"]
mod tests;
