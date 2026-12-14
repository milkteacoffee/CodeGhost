use super::*;
use crate::refactor_fs::{fingerprint, open_checked, read_file, write_checked};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointReviewTarget {
    pub path: String,
    pub before_fingerprint: String,
    pub current_fingerprint: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckpointReviewAction { Keep, Restore }

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointReviewReport {
    pub run_id: String,
    pub action: CheckpointReviewAction,
    pub paths: Vec<String>,
    pub remaining: Option<CheckpointSummary>,
    pub cleanup_warnings: Vec<String>,
}

fn checked_index(root: &Path, run_id: &str) -> Result<CheckpointIndex> {
    let path = change_path(root, &format!("{CHECKPOINT_DIR}/{run_id}/index.json"))?;
    let mut budget = MAX_INDEX_BYTES;
    let raw = match change_read(&path, root, &mut budget, MAX_INDEX_BYTES)? {
        ChangeRead::Bytes(bytes) => bytes,
        _ => return Err("修改前快照不可用，请刷新任务变更".into()),
    };
    let index: CheckpointIndex = serde_json::from_slice(&raw).map_err(|error| format!("检查点索引解析失败：{error}"))?;
    if index.run_id != run_id || index.workspace_identity != workspace_identity(root)? {
        return Err("检查点或工作区身份已变化，未执行审查操作".into());
    }
    if index.entries.len() > MAX_FILES { return Err("检查点记录文件数超过上限".into()); }
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for entry in &index.entries {
        crate::refactor_fs::validate_relative(&entry.path)?;
        if !seen.insert(entry.path.to_lowercase()) || entry.size > MAX_FILE
            || (!entry.existed && (entry.size != 0 || !entry.digest.is_empty()))
            || (entry.existed && (entry.digest.len() != 64 || !entry.digest.bytes().all(|byte| byte.is_ascii_hexdigit()))) {
            return Err("检查点路径或内容元数据无效".into());
        }
        total = total.checked_add(entry.size).ok_or("检查点大小溢出")?;
        if total > MAX_TOTAL { return Err("检查点内容总量超过上限".into()); }
    }
    Ok(index)
}

type PreparedTarget<'a> = (&'a CheckpointReviewTarget, Option<Vec<u8>>);

fn prepare_targets<'a>(root: &Path, index: &CheckpointIndex, targets: &'a [CheckpointReviewTarget]) -> Result<Vec<PreparedTarget<'a>>> {
    let mut selected = HashSet::new();
    let mut prepared = Vec::new();
    let mut budget = MAX_TOTAL as usize;
    for target in targets {
        if !selected.insert(target.path.clone()) { return Err("不能重复审查同一个文件".into()); }
        let entry = index.entries.iter().find(|entry| entry.path == target.path).ok_or("所选文件已处理或不属于此任务，请刷新")?;
        let original = if entry.existed { format!("sha256:{}", entry.digest) } else { "missing".into() };
        if target.before_fingerprint != original { return Err("修改前快照已变化，请刷新后重新确认".into()); }
        let current = read_file(&root, &target.path)?;
        if fingerprint(current.as_deref()) != target.current_fingerprint {
            return Err(format!("文件在查看差异后已变化，未覆盖新内容，请刷新后重新确认：{}", target.path));
        }
        let before = if entry.existed {
            let source = change_path(&root, &format!("{CHECKPOINT_DIR}/{}/files/{}", index.run_id, content_name(&entry.path)))?;
            let bytes = match change_read(&source, &root, &mut budget, MAX_FILE as usize)? {
                ChangeRead::Bytes(bytes) => bytes,
                _ => return Err(format!("修改前备份缺失或超过上限：{}", entry.path)),
            };
            if bytes.len() as u64 != entry.size || fingerprint(Some(&bytes)) != original {
                return Err(format!("修改前备份校验失败，未执行审查：{}", entry.path));
            }
            Some(bytes)
        } else { None };
        prepared.push((target, before));
    }
    Ok(prepared)
}

fn review_failure(action: CheckpointReviewAction, restored: usize, error: String) -> String {
    if action == CheckpointReviewAction::Restore && restored > 0 {
        format!("已有 {restored} 个文件恢复，但本次审查未完成；回滚记录和备份仍保留，请刷新差异后核对：{error}")
    } else { error }
}

fn apply_prepared(root: &Path, prepared: &[PreparedTarget<'_>], action: CheckpointReviewAction) -> Result<usize> {
    let mut restored = 0;
    for (target, before) in prepared {
        let result = (|| {
            if fingerprint(read_file(root, &target.path)?.as_deref()) != target.current_fingerprint {
                return Err(format!("确认期间文件已变化，请刷新：{}", target.path));
            }
            if action == CheckpointReviewAction::Restore {
                write_checked(root, &target.path, before.as_deref(), &target.current_fingerprint)?;
            }
            Ok(())
        })();
        result.map_err(|error| review_failure(action, restored, error))?;
        if action == CheckpointReviewAction::Restore { restored += 1; }
    }
    Ok(restored)
}

pub(crate) fn review_at(
    workspace: &WorkspaceState, workspace_path: &str, run_id: &str,
    action: CheckpointReviewAction, targets: Vec<CheckpointReviewTarget>, all: bool,
) -> Result<CheckpointReviewReport> {
    validate_run_id(run_id)?;
    if targets.is_empty() || targets.len() > MAX_FILES { return Err("请选择1至200个已完整比较的文件".into()); }
    let root = workspace.root_for(Some(workspace_path))?;
    let _guard = GATE.lock().map_err(|_| "检查点状态不可用".to_string())?;
    let mut index = checked_index(&root, run_id)?;
    if all && targets.len() != index.entries.len() { return Err("任务的记录范围已变化，请刷新后重新确认".into()); }
    let prepared = prepare_targets(&root, &index, &targets)?;
    let selected: HashSet<_> = targets.iter().map(|target| target.path.clone()).collect();
    for suffix in ["index.json", "index.json.tmp"] {
        let path = change_path(&root, &format!("{CHECKPOINT_DIR}/{run_id}/{suffix}"))?;
        if path.try_exists().map_err(io)? { open_checked(&path, false)?; }
    }
    let restored = apply_prepared(&root, &prepared, action)?;
    index.entries.retain(|entry| !selected.contains(&entry.path));
    index.review_completed = index.entries.is_empty();
    write_index(&root, &index).map_err(|error| review_failure(action, restored, error))?;
    let mut cleanup_warnings = Vec::new();
    for (target, before) in prepared {
        if before.is_some() {
            let cleanup = change_path(&root, &format!("{CHECKPOINT_DIR}/{run_id}/files/{}", content_name(&target.path)))
                .and_then(|path| fs::remove_file(path).map_err(io));
            if let Err(error) = cleanup { cleanup_warnings.push(error); }
        }
    }
    let remaining = (!index.entries.is_empty()).then(|| CheckpointSummary {
        run_id: index.run_id.clone(), created_at: index.created_at, label: index.label,
        file_count: index.entries.len(), paths: index.entries.iter().map(|entry| entry.path.clone()).collect(),
        total_bytes: index.entries.iter().map(|entry| entry.size).sum(),
    });
    Ok(CheckpointReviewReport { run_id: run_id.into(), action, paths: targets.into_iter().map(|target| target.path).collect(), remaining, cleanup_warnings })
}

#[cfg(test)]
#[path = "checkpoint_review_tests.rs"]
mod tests;
