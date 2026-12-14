//! 任务级内容快照与回滚（Checkpoint / Rewind）。
//!
//! 与 `task_safety` 的分工：
//! - `task_safety` 只存**指纹**，用于「证明文件没被偷偷改过」；
//! - 本模块存**原始内容**，用于「把文件真正还原回去」。
//!
//! 存储位置固定在工作区内的 `.codeghost/checkpoints/<runId>/`：内容按原路径
//! 的 sha256 前缀命名为扁平文件，元数据落在 `index.json`。整个目录可由用户
//! 直接删除，不留下后台状态。
//!
//! 安全边界（与 task_safety 一致，不作任何放宽）：
//! - 路径经 `WorkspaceState` 授权解析，拒绝符号链接 / 目录联接逃逸；
//! - 单文件 8 MiB、单检查点 32 MiB、最多 200 个文件；
//! - 检查点目录自身不可被快照，避免自我引用；
//! - 回滚前校验备份内容摘要，被篡改的检查点直接中止。

use crate::workspace::WorkspaceState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, Metadata},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::State;
#[path = "checkpoint_review.rs"]
mod review;
#[path = "checkpoint_page.rs"]
pub(crate) mod page;
pub(crate) use review::{review_at as review_at_scoped, CheckpointReviewAction, CheckpointReviewTarget};

const MAX_FILE: u64 = 8 * 1024 * 1024;
const MAX_TOTAL: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 200;
/// 保留的检查点数量上限，超出后丢弃最旧的。
const MAX_KEPT: usize = 30;
pub const CHECKPOINT_DIR: &str = ".codeghost/checkpoints";

/// 串行化所有检查点写操作，避免并发任务互相覆盖索引。
static GATE: Mutex<()> = Mutex::new(());

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointEntry {
    /// 工作区相对路径（正斜杠）。
    pub path: String,
    /// 原文件是否存在；false 表示「该文件当时不存在」，回滚时需删除。
    pub existed: bool,
    /// 内容 sha256；existed=false 时为空串。
    pub digest: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointIndex {
    pub run_id: String,
    pub created_at: String,
    pub label: String,
    /// 工作区身份，回滚前复核，防止跨工作区误还原。
    pub workspace_identity: String,
    pub entries: Vec<CheckpointEntry>,
    #[serde(default)]
    pub review_completed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointSummary {
    pub run_id: String,
    pub created_at: String,
    pub label: String,
    pub file_count: usize,
    pub paths: Vec<String>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub run_id: String,
    /// 被还原为原内容的文件。
    pub restored: Vec<String>,
    /// 原不存在、回滚时被删除的文件。
    pub removed: Vec<String>,
    /// 内容已一致、无需改动的文件。
    pub unchanged: Vec<String>,
}

/// Read-only review budgets, independent of the larger undo snapshot limits.
const MAX_CHANGE_BYTES: usize = 256 * 1024;
const MAX_CHANGE_TOTAL: usize = 4 * 1024 * 1024;
const MAX_CHANGE_LINES: usize = 2_000;
const MAX_CHANGE_FILES: usize = 100;
const MAX_CHANGE_WORK: usize = 4_000_000;
const MAX_INDEX_BYTES: usize = 4 * 1024 * 1024;
const CHANGE_LIMITATION: &str = "仅比较所选检查点记录的路径与当前磁盘文件；命令执行等未捕获的改动可能缺失。当前内容可能包含后续任务或手动编辑，并非任务结束时的历史快照。";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TaskChangeStatus {
    Added,
    Modified,
    Deleted,
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskFileChange {
    pub path: String,
    pub status: TaskChangeStatus,
    /// None means absent for added/deleted files, or unreadable when unavailable.
    pub before: Option<String>,
    pub after: Option<String>,
    /// Unknown counts are null, never zero presented as a complete comparison.
    pub additions: Option<usize>,
    pub deletions: Option<usize>,
    pub truncated: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskChangesReport {
    pub run_id: Option<String>,
    pub comparison: &'static str,
    pub baseline_status: &'static str,
    pub files: Vec<TaskFileChange>,
    pub recorded_files: usize,
    pub compared_files: usize,
    pub unchanged_files: usize,
    /// Totals include only files whose counts are known; consult counts_exact.
    pub additions: usize,
    pub deletions: usize,
    pub counts_exact: bool,
    pub truncated: bool,
    pub coverage: &'static str,
    pub limitation: &'static str,
    pub reason: Option<String>,
    pub review_targets: Vec<review::CheckpointReviewTarget>,
}

fn io(error: std::io::Error) -> String {
    format!("检查点操作失败：{error}")
}

fn now_iso() -> String {
    // 只用于排序与展示，不引入日期库。
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    millis.to_string()
}

/// 校验 runId：只允许安全字符，避免拼接出跨目录路径。
fn validate_run_id(run_id: &str) -> Result<()> {
    if run_id.is_empty() || run_id.len() > 64 {
        return Err("检查点标识长度非法".into());
    }
    if !run_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("检查点标识包含非法字符".into());
    }
    Ok(())
}

/// 规范化相对路径为正斜杠形式，并拒绝绝对路径与任何 `..` 逃逸。
fn normalize_relative(path: &str) -> Result<String> {
    if path.trim().is_empty() {
        return Err("检查点路径不能为空".into());
    }
    let unified = path.replace('\\', "/");
    if Path::new(&unified).is_absolute() {
        return Err("检查点路径必须相对于工作区".into());
    }
    let mut segments: Vec<&str> = Vec::new();
    for component in Path::new(&unified).components() {
        match component {
            Component::Normal(part) => segments.push(part.to_str().ok_or("检查点路径不是有效 UTF-8")?),
            Component::CurDir => continue,
            // ParentDir / RootDir / Prefix 都意味着越出工作区。
            _ => return Err("检查点路径不能包含上级目录".into()),
        }
    }
    if segments.is_empty() {
        return Err("检查点路径不能为空".into());
    }
    Ok(segments.join("/"))
}

/// 内容文件名：路径摘要前缀，扁平且避免与目录层级/系统限制冲突。
fn content_name(path: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.as_bytes());
    hasher.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn dir_of(root: &Path, run_id: &str) -> PathBuf {
    root.join(CHECKPOINT_DIR).join(run_id)
}

/// 拒绝把检查点目录本身纳入快照，否则会自我引用并迅速膨胀。
fn is_inside_checkpoint_dir(path: &str) -> bool {
    let unified = path.replace('\\', "/").to_lowercase();
    unified == CHECKPOINT_DIR || unified.starts_with(&format!("{CHECKPOINT_DIR}/"))
}

fn digest_of(path: &Path) -> Result<(String, u64)> {
    let mut file = File::open(path).map_err(io)?;
    if file.metadata().map_err(io)?.len() > MAX_FILE {
        return Err(format!("单个文件超过 {} MiB 上限", MAX_FILE / 1024 / 1024));
    }
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let read = file.read(&mut buffer).map_err(io)?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > MAX_FILE {
            return Err(format!("单个文件超过 {} MiB 上限", MAX_FILE / 1024 / 1024));
        }
        hasher.update(&buffer[..read]);
    }
    Ok((format!("{:x}", hasher.finalize()), total))
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// 只允许普通文件参与快照；符号链接与目录一律拒绝，避免绕过工作区边界。
fn regular_file(path: &Path) -> Result<Metadata> {
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if linked(&meta) {
        return Err("检查点不接受符号链接或目录联接".into());
    }
    if !meta.is_file() {
        return Err("检查点只支持普通文件".into());
    }
    Ok(meta)
}

fn workspace_identity(root: &Path) -> Result<String> {
    let canonical = root.canonicalize().map_err(|e| format!("工作区不可访问：{e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string_lossy().to_lowercase().as_bytes());
    Ok(format!("{:x}", hasher.finalize()))
}

fn read_index(root: &Path, run_id: &str) -> Result<CheckpointIndex> {
    let file = dir_of(root, run_id).join("index.json");
    let raw = fs::read_to_string(&file).map_err(|e| format!("检查点不存在或已损坏：{e}"))?;
    if raw.len() > 4 * 1024 * 1024 {
        return Err("检查点索引异常膨胀，已拒绝读取".into());
    }
    serde_json::from_str(&raw).map_err(|e| format!("检查点索引解析失败：{e}"))
}

fn write_index(root: &Path, index: &CheckpointIndex) -> Result<()> {
    let dir = dir_of(root, &index.run_id);
    fs::create_dir_all(&dir).map_err(io)?;
    // 先写临时文件再原子改名：中途崩溃不会留下半截索引。
    let tmp = dir.join("index.json.tmp");
    let payload = serde_json::to_vec_pretty(index).map_err(|e| format!("检查点索引序列化失败：{e}"))?;
    {
        let mut file = File::create(&tmp).map_err(io)?;
        file.write_all(&payload).map_err(io)?;
        file.sync_all().map_err(io)?;
    }
    fs::rename(&tmp, dir.join("index.json")).map_err(io)
}

/// 清理超出上限的旧检查点，按创建时间倒序保留最新 MAX_KEPT 个。
fn prune(root: &Path, keep_run_id: &str) -> Result<()> {
    let base = root.join(CHECKPOINT_DIR);
    if !base.exists() {
        return Ok(());
    }
    let mut items: Vec<(String, String)> = Vec::new();
    for entry in fs::read_dir(&base).map_err(io)? {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let run_id = entry.file_name().to_string_lossy().to_string();
        let stamp = read_index(root, &run_id).map(|index| index.created_at).unwrap_or_default();
        items.push((stamp, run_id));
    }
    if items.len() <= MAX_KEPT {
        return Ok(());
    }
    items.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, run_id) in items.into_iter().skip(MAX_KEPT) {
        // 刚创建的检查点即使排位靠后也不删，否则会出现「创建成功但立刻消失」。
        if run_id == keep_run_id {
            continue;
        }
        let _ = fs::remove_dir_all(dir_of(root, &run_id));
    }
    Ok(())
}

// ───────────────────────── 核心逻辑（不含 tauri State，便于单测直接驱动） ─────────────────────────

pub(crate) fn create_at(
    workspace: &WorkspaceState,
    workspace_path: Option<&str>,
    run_id: &str,
    label: Option<String>,
    paths: Vec<String>,
) -> Result<CheckpointSummary> {
    validate_run_id(run_id)?;
    if paths.is_empty() {
        return Err("检查点至少需要一个文件".into());
    }
    if paths.len() > MAX_FILES {
        return Err(format!("检查点文件数不能超过 {MAX_FILES} 个"));
    }
    let root = workspace.root_for(workspace_path)?;
    // 参数类型错误在创建存储或写入任何索引之前返回，不冒充快照存储损坏。
    for raw in &paths {
        let relative = normalize_relative(raw)?;
        let target = workspace.resolve_for_write_for(workspace_path, &relative)?;
        if target.is_dir() {
            return Err("CHECKPOINT_PATH_IS_DIRECTORY: 目标是目录，不能按文件保存检查点；空目录使用remove_empty_dir，非空目录须明确范围。".into());
        }
    }
    let _guard = GATE.lock().map_err(|_| "检查点状态不可用".to_string())?;

    let dir = dir_of(&root, run_id);
    let previous = if dir.join("index.json").exists() { Some(read_index(&root, run_id)?) } else { None };
    let identity = workspace_identity(&root)?;
    if previous.as_ref().is_some_and(|index| index.workspace_identity != identity) {
        return Err("工作区身份已变化，拒绝追加检查点".into());
    }
    let created_at = previous.as_ref().map(|index| index.created_at.clone()).unwrap_or_else(now_iso);
    let saved_label = previous.as_ref().map(|index| index.label.clone())
        .unwrap_or_else(|| label.unwrap_or_default().chars().take(120).collect());
    let mut entries = previous.map(|index| index.entries).unwrap_or_default();
    let existing: HashSet<String> = entries.iter().map(|entry| entry.path.to_lowercase()).collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut total: u64 = entries.iter().map(|entry| entry.size).sum();
    fs::create_dir_all(dir.join("files")).map_err(io)?;

    for raw in &paths {
        let relative = normalize_relative(raw)?;
        if is_inside_checkpoint_dir(&relative) {
            return Err("检查点不能包含检查点目录自身".into());
        }
        if !seen.insert(relative.to_lowercase()) {
            return Err("检查点路径存在重复或别名".into());
        }
        // 追加只记录首次写入前的基线，绝不覆盖已经保存的原始内容。
        if existing.contains(&relative.to_lowercase()) { continue; }
        if entries.len() >= MAX_FILES { return Err(format!("检查点文件数不能超过 {MAX_FILES} 个")); }
        // 写入目标鉴权：即使文件当前不存在，也验证最近的父目录未跳出工作区。
        let resolved = workspace.resolve_for_write_for(workspace_path, &relative)?;
        if !resolved.exists() {
            entries.push(CheckpointEntry { path: relative, existed: false, digest: String::new(), size: 0 });
            continue;
        }
        regular_file(&resolved)?;
        let (digest, size) = digest_of(&resolved)?;
        total += size;
        if total > MAX_TOTAL {
            return Err(format!("检查点总量超过 {} MiB 上限", MAX_TOTAL / 1024 / 1024));
        }
        fs::copy(&resolved, dir.join("files").join(content_name(&relative))).map_err(io)?;
        entries.push(CheckpointEntry { path: relative, existed: true, digest, size });
    }

    let index = CheckpointIndex {
        run_id: run_id.to_string(),
        created_at,
        label: saved_label,
        workspace_identity: identity,
        entries,
        review_completed: false,
    };
    write_index(&root, &index)?;
    prune(&root, run_id)?;

    Ok(CheckpointSummary {
        run_id: index.run_id,
        created_at: index.created_at,
        label: index.label,
        file_count: index.entries.len(),
        paths: index.entries.iter().map(|entry| entry.path.clone()).collect(),
        total_bytes: total,
    })
}

pub(crate) fn list_at(workspace: &WorkspaceState, workspace_path: Option<&str>) -> Result<Vec<CheckpointSummary>> {
    let root = workspace.root_for(workspace_path)?;
    let base = root.join(CHECKPOINT_DIR);
    if !base.exists() {
        return Ok(Vec::new());
    }
    let mut out: Vec<CheckpointSummary> = Vec::new();
    for entry in fs::read_dir(&base).map_err(io)? {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let run_id = entry.file_name().to_string_lossy().to_string();
        if let Ok(index) = read_index(&root, &run_id) {
            out.push(CheckpointSummary {
                run_id: index.run_id,
                created_at: index.created_at,
                label: index.label,
                file_count: index.entries.len(),
        paths: index.entries.iter().map(|entry| entry.path.clone()).collect(),
                total_bytes: index.entries.iter().map(|e| e.size).sum(),
            });
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

/// 回滚语义：
/// - `only` 非空时只回滚所列文件，便于「只撤销这次改动中的某一个文件」；
/// - 原不存在的文件会被删除（而不是留空文件）；
/// - 内容已一致的直接跳过，减少无意义的磁盘写入与时间戳变化；
/// - 回滚前复核工作区身份，拒绝跨工作区误还原。
pub(crate) fn restore_at(
    workspace: &WorkspaceState,
    workspace_path: Option<&str>,
    run_id: &str,
    only: Option<Vec<String>>,
) -> Result<RestoreReport> {
    validate_run_id(run_id)?;
    let root = workspace.root_for(workspace_path)?;
    let _guard = GATE.lock().map_err(|_| "检查点状态不可用".to_string())?;
    let index = read_index(&root, run_id)?;
    if index.workspace_identity != workspace_identity(&root)? {
        return Err("工作区身份已变化，拒绝回滚以避免误还原到其他目录".into());
    }

    let filter: Option<HashSet<String>> = only.as_ref().map(|items| {
        items.iter().map(|item| normalize_relative(item).map(|path| path.to_lowercase())).collect::<Result<HashSet<_>>>()
    }).transpose()?;
    if let Some(allow) = &filter {
        if allow.iter().any(|path| !index.entries.iter().any(|entry| entry.path.to_lowercase() == *path)) {
            return Err("选择的文件不属于此检查点".into());
        }
    }
    let dir = dir_of(&root, run_id);
    let mut restored = Vec::new();
    let mut removed = Vec::new();
    let mut unchanged = Vec::new();

    // 整批预检必须在首次写入/删除之前完成，后一个备份损坏不能造成前一个已回滚。
    // 这不承诺磁盘写入失败时的跨文件事务原子性。
    for entry in &index.entries {
        if filter.as_ref().is_some_and(|allow| !allow.contains(&entry.path.to_lowercase())) { continue; }
        let relative = normalize_relative(&entry.path)?;
        if is_inside_checkpoint_dir(&relative) { return Err("不能回滚检查点目录自身".into()); }
        let target = workspace.resolve_for_write_for(workspace_path, &relative)?;
        if target.exists() { regular_file(&target)?; }
        if entry.existed {
            let source = dir.join("files").join(content_name(&entry.path));
            regular_file(&source)?;
            if digest_of(&source)?.0 != entry.digest {
                return Err(format!("检查点内容校验失败，已中止回滚：{}", entry.path));
            }
        }
    }

    for entry in &index.entries {
        if let Some(allow) = &filter {
            if !allow.contains(&entry.path.to_lowercase()) {
                continue;
            }
        }
        let target = workspace.resolve_for_write_for(workspace_path, &entry.path)?;

        if !entry.existed {
            // 当时不存在：回滚 = 删掉后来创建的文件。
            if target.exists() {
                regular_file(&target)?;
                fs::remove_file(&target).map_err(io)?;
                removed.push(entry.path.clone());
            } else {
                unchanged.push(entry.path.clone());
            }
            continue;
        }

        let source = dir.join("files").join(content_name(&entry.path));
        if !source.exists() {
            return Err(format!("检查点内容缺失，无法还原：{}", entry.path));
        }
        // 备份内容自身也要校验，防止检查点目录被人为篡改后回滚出错内容。
        if digest_of(&source)?.0 != entry.digest {
            return Err(format!("检查点内容校验失败，已中止回滚：{}", entry.path));
        }
        if target.exists() {
            regular_file(&target)?;
            if fs::metadata(&target).map_err(io)?.len() == entry.size && digest_of(&target)?.0 == entry.digest {
                unchanged.push(entry.path.clone());
                continue;
            }
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(io)?;
        }
        fs::copy(&source, &target).map_err(io)?;
        restored.push(entry.path.clone());
    }

    Ok(RestoreReport { run_id: run_id.to_string(), restored, removed, unchanged })
}

pub(crate) fn drop_at(workspace: &WorkspaceState, workspace_path: Option<&str>, run_id: &str) -> Result<bool> {
    validate_run_id(run_id)?;
    let root = workspace.root_for(workspace_path)?;
    let _guard = GATE.lock().map_err(|_| "检查点状态不可用".to_string())?;
    let dir = dir_of(&root, run_id);
    if !dir.exists() {
        return Ok(false);
    }
    fs::remove_dir_all(&dir).map_err(io)?;
    Ok(true)
}

// ───────────────────────── bounded, read-only checkpoint → current review ─────────────────────────

/// Inspect only a recorded relative path. Reject links/reparse points at every level,
/// including checkpoint storage parents and dangling links; no directory traversal.
fn change_path(root: &Path, relative: &str) -> Result<PathBuf> {
    if relative.len() > 4096 || relative.contains(':') || relative.contains('\0') {
        return Err("检查点路径无效".into());
    }
    let normalized = normalize_relative(relative)?;
    let mut path = root.to_path_buf();
    let parts: Vec<_> = normalized.split('/').collect();
    for (i, part) in parts.iter().enumerate() {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                if linked(&meta) {
                    return Err("任务改动拒绝读取符号链接或目录联接".into());
                }
                if i + 1 < parts.len() && !meta.is_dir() {
                    return Err("任务改动路径的父级不是目录".into());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                for part in &parts[i + 1..] { path.push(part); }
                break;
            }
            Err(error) => return Err(io(error)),
        }
    }
    Ok(path)
}

enum ChangeRead {
    Missing,
    Bytes(Vec<u8>),
    Limited,
}

fn ensure_opened_file_matches_path(file: &File, path: &Path, root: &Path) -> Result<()> {
    let canonical = std::fs::canonicalize(path).map_err(io)?;
    if !canonical.starts_with(root)
        || same_file::Handle::from_file(file.try_clone().map_err(io)?).map_err(io)?
            != same_file::Handle::from_path(&canonical).map_err(io)?
    {
        return Err("任务改动文件在打开期间离开授权工作区或路径已变化".into());
    }
    Ok(())
}

fn change_read(path: &Path, root: &Path, remaining: &mut usize, limit: usize) -> Result<ChangeRead> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(ChangeRead::Missing),
        Err(error) => return Err(io(error)),
    };
    if linked(&meta) || !meta.is_file() {
        return Err("任务改动只读取普通文件".into());
    }
    let cap = limit.min(*remaining);
    if meta.len() > cap as u64 { return Ok(ChangeRead::Limited); }
    let file = File::open(path).map_err(io)?;
    let opened = file.metadata().map_err(io)?;
    if !opened.is_file() || opened.len() > cap as u64 { return Ok(ChangeRead::Limited); }
    ensure_opened_file_matches_path(&file, path, root)?;
    let mut bytes = Vec::new();
    // One extra byte detects a file growing after metadata inspection.
    file.take(cap as u64 + 1).read_to_end(&mut bytes).map_err(io)?;
    *remaining = remaining.saturating_sub(bytes.len());
    if bytes.len() > cap { return Ok(ChangeRead::Limited); }
    Ok(ChangeRead::Bytes(bytes))
}

fn unavailable_change(path: &str, reason: impl Into<String>, truncated: bool) -> TaskFileChange {
    TaskFileChange {
        path: path.into(), status: TaskChangeStatus::Unavailable, before: None, after: None,
        additions: None, deletions: None, truncated, reason: Some(reason.into()),
    }
}

/// 先移除相同前后文，让大文件的小修改复用原有计算预算；换行字节参与比较。
fn changed_lines<'a>(before: &'a str, after: &'a str) -> (Vec<&'a str>, Vec<&'a str>) {
    let left: Vec<_> = before.split_inclusive('\n').collect();
    let right: Vec<_> = after.split_inclusive('\n').collect();
    let mut start = 0;
    while start < left.len().min(right.len()) && left[start] == right[start] { start += 1; }
    let (mut end_left, mut end_right) = (left.len(), right.len());
    while end_left > start && end_right > start && left[end_left - 1] == right[end_right - 1] {
        end_left -= 1;
        end_right -= 1;
    }
    (left[start..end_left].to_vec(), right[start..end_right].to_vec())
}

/// 精确增删计数，变化范围、内存与共享计算量仍有界。
fn change_counts(before: &str, after: &str, work: &mut usize) -> Option<(usize, usize)> {
    let (left, right) = changed_lines(before, after);
    if left.len() > MAX_CHANGE_LINES || right.len() > MAX_CHANGE_LINES { return None; }
    if left.is_empty() || right.is_empty() { return Some((right.len(), left.len())); }
    let cells = left.len().checked_mul(right.len())?;
    if cells > *work { return None; }
    *work -= cells;
    let mut row = vec![0usize; right.len() + 1];
    for old in &left {
        let mut diagonal = 0;
        for (j, new) in right.iter().enumerate() {
            let previous = row[j + 1];
            row[j + 1] = if old == new { diagonal + 1 } else { row[j].max(previous) };
            diagonal = previous;
        }
    }
    let common = row[right.len()];
    Some((right.len() - common, left.len() - common))
}

fn read_change(
    entry: &CheckpointEntry,
    source: &Path,
    target: &Path,
    root: &Path,
    bytes_left: &mut usize,
    work_left: &mut usize,
) -> TaskFileChange {
    let result = (|| -> Result<TaskFileChange> {
        let before = if entry.existed {
            match change_read(source, root, bytes_left, MAX_CHANGE_BYTES)? {
                ChangeRead::Missing => return Ok(unavailable_change(&entry.path, "检查点原始内容缺失", false)),
                ChangeRead::Limited => return Ok(unavailable_change(&entry.path, "原始差异达到单文件或总读取预算；可分段查看修改前文件与当前文件", true)),
                ChangeRead::Bytes(bytes) => {
                    if bytes.len() as u64 != entry.size || format!("{:x}", Sha256::digest(&bytes)) != entry.digest {
                        return Ok(unavailable_change(&entry.path, "检查点原始内容校验失败", false));
                    }
                    Some(bytes)
                }
            }
        } else { None };
        let after = match change_read(target, root, bytes_left, MAX_CHANGE_BYTES)? {
            ChangeRead::Missing => None,
            ChangeRead::Limited => return Ok(unavailable_change(&entry.path, "当前差异达到单文件或总读取预算；可分段查看当前文件", true)),
            ChangeRead::Bytes(bytes) => Some(bytes),
        };
        // Equality, including two absent files, is handled before text decoding.
        if before == after {
            return Ok(TaskFileChange {
                path: entry.path.clone(), status: TaskChangeStatus::Modified,
                before: None, after: None, additions: Some(0), deletions: Some(0),
                truncated: false, reason: None,
            });
        }
        let status = match (&before, &after) {
            (None, Some(_)) => TaskChangeStatus::Added,
            (Some(_), None) => TaskChangeStatus::Deleted,
            _ => TaskChangeStatus::Modified,
        };
        let decode = |bytes: Option<Vec<u8>>| -> Result<Option<String>> {
            bytes.map(|bytes| {
                if bytes.contains(&0) { return Err("二进制内容无法进行文本比较".into()); }
                let text = String::from_utf8(bytes).map_err(|_| "文件不是 UTF-8 文本".to_string())?;
                Ok(text)
            }).transpose()
        };
        let before = match decode(before) {
            Ok(value) => value,
            Err(reason) => return Ok(unavailable_change(&entry.path, &reason, reason.contains("上限"))),
        };
        let after = match decode(after) {
            Ok(value) => value,
            Err(reason) => return Ok(unavailable_change(&entry.path, &reason, reason.contains("上限"))),
        };
        let (old_changes, new_changes) = changed_lines(before.as_deref().unwrap_or(""), after.as_deref().unwrap_or(""));
        if old_changes.len() > MAX_CHANGE_LINES || new_changes.len() > MAX_CHANGE_LINES {
            return Ok(unavailable_change(&entry.path, "变更范围超过文本比较行数上限", true));
        }
        let counts = change_counts(before.as_deref().unwrap_or(""), after.as_deref().unwrap_or(""), work_left);
        Ok(TaskFileChange {
            path: entry.path.clone(), status, before, after,
            additions: counts.map(|value| value.0), deletions: counts.map(|value| value.1),
            truncated: counts.is_none(), reason: counts.is_none().then(|| "行比较超过计算量上限，增删行数未知".into()),
        })
    })();
    result.unwrap_or_else(|reason| unavailable_change(&entry.path, reason, false))
}

/// Requires a selected run ID. Never guesses a task from newest workspace history,
/// consults a session database, scans workspace files, writes, or captures anything.
pub(crate) fn task_changes_at(
    workspace: &WorkspaceState,
    workspace_path: &str,
    run_id: Option<&str>,
) -> Result<TaskChangesReport> {
    if workspace_path.trim().is_empty() { return Err("缺少任务工作区".into()); }
    let root = workspace.root_for(Some(workspace_path))?;
    if let Some(id) = run_id { validate_run_id(id)?; }
    let mut report = TaskChangesReport {
        run_id: run_id.map(str::to_owned), comparison: "checkpoint-to-current",
        baseline_status: "missing", files: Vec::new(), recorded_files: 0,
        compared_files: 0, unchanged_files: 0, additions: 0, deletions: 0,
        counts_exact: false, truncated: false, coverage: "recorded-paths-only",
        limitation: CHANGE_LIMITATION, reason: Some("当前任务没有可用的检查点标识，请显式选择检查点".into()),
        review_targets: Vec::new(),
    };
    let Some(run_id) = run_id else { return Ok(report); };
    let _guard = GATE.lock().map_err(|_| "检查点状态不可用".to_string())?;
    let index_path = change_path(&root, &format!("{CHECKPOINT_DIR}/{run_id}/index.json"))?;
    let mut index_budget = MAX_INDEX_BYTES;
    let raw = match change_read(&index_path, &root, &mut index_budget, MAX_INDEX_BYTES)? {
        ChangeRead::Missing => {
            report.reason = Some("所选检查点不存在或已被清理，无法确定任务改动".into());
            return Ok(report);
        }
        ChangeRead::Limited => return Err("检查点索引超过读取上限".into()),
        ChangeRead::Bytes(raw) => raw,
    };
    let index: CheckpointIndex = serde_json::from_slice(&raw).map_err(|error| format!("检查点索引解析失败：{error}"))?;
    if index.run_id != run_id || index.workspace_identity != workspace_identity(&root)? {
        return Err("检查点标识或工作区身份不匹配".into());
    }
    if index.entries.len() > MAX_FILES { return Err("检查点记录文件数超过上限".into()); }
    if index.entries.is_empty() {
        if index.review_completed {
            report.baseline_status = "available";
            report.counts_exact = true;
            report.reason = Some("本次任务的已记录改动已完成审查".into());
        } else { report.reason = Some("所选检查点没有记录文件，无法确定任务改动".into()); }
        return Ok(report);
    }
    let mut seen = HashSet::new();
    let mut total = 0u64;
    // Validate every recorded path before reading any preimage or current file.
    for entry in &index.entries {
        let relative = normalize_relative(&entry.path)?;
        if relative != entry.path || entry.path.len() > 4096 || entry.path.contains(':')
            || entry.path.contains('\0') || is_inside_checkpoint_dir(&relative)
            || !seen.insert(relative.to_lowercase()) {
            return Err("检查点包含非法、重复或受保护的路径".into());
        }
        if (!entry.existed && (entry.size != 0 || !entry.digest.is_empty()))
            || (entry.existed && (entry.size > MAX_FILE || entry.digest.len() != 64
                || !entry.digest.bytes().all(|byte| byte.is_ascii_hexdigit()))) {
            return Err("检查点原始内容元数据无效".into());
        }
        total = total.checked_add(entry.size).ok_or("检查点大小溢出")?;
        if total > MAX_TOTAL { return Err("检查点内容总量超过上限".into()); }
    }
    report.baseline_status = "available";
    report.reason = None;
    report.recorded_files = index.entries.len();
    report.truncated = index.entries.len() > MAX_CHANGE_FILES;
    report.counts_exact = !report.truncated;
    if report.truncated { report.reason = Some("已达到比较文件数上限，部分记录未读取".into()); }
    let (mut bytes_left, mut work_left) = (MAX_CHANGE_TOTAL, MAX_CHANGE_WORK);
    for entry in index.entries.iter().take(MAX_CHANGE_FILES) {
        let target = change_path(&root, &entry.path)?;
        let source = change_path(&root, &format!("{CHECKPOINT_DIR}/{run_id}/files/{}", content_name(&entry.path)))?;
        let change = read_change(entry, &source, &target, &root, &mut bytes_left, &mut work_left);
        report.truncated |= change.truncated;
        if change.status == TaskChangeStatus::Unavailable {
            report.counts_exact = false;
        } else {
            report.compared_files += 1;
            if !change.truncated {
                let before_fingerprint = if entry.existed { format!("sha256:{}", entry.digest) } else { "missing".into() };
                let current_fingerprint = if change.before.is_none() && change.after.is_none() {
                    before_fingerprint.clone()
                } else { crate::refactor_fs::fingerprint(change.after.as_deref().map(str::as_bytes)) };
                report.review_targets.push(review::CheckpointReviewTarget {
                    path: entry.path.clone(), before_fingerprint, current_fingerprint,
                });
            }
            // read_change uses empty contents only for the byte-identical sentinel.
            if change.before.is_none() && change.after.is_none() {
                report.unchanged_files += 1;
                continue;
            }
            match (change.additions, change.deletions) {
                (Some(additions), Some(deletions)) => {
                    report.additions += additions;
                    report.deletions += deletions;
                }
                _ => report.counts_exact = false,
            }
        }
        report.files.push(change);
    }
    Ok(report)
}

// ───────────────────────── tauri 命令 ─────────────────────────
#[tauri::command]
pub async fn review_checkpoint(
    workspace: State<'_, WorkspaceState>, workspace_path: String, run_id: String,
    action: review::CheckpointReviewAction, targets: Vec<review::CheckpointReviewTarget>, all: bool,
) -> Result<review::CheckpointReviewReport> {
    let state = WorkspaceState::new(workspace.root_for(Some(&workspace_path))?);
    tauri::async_runtime::spawn_blocking(move || review::review_at(&state, &workspace_path, &run_id, action, targets, all))
        .await.map_err(|error| format!("审查操作线程异常：{error}"))?
}

/// Bounded read-only comparison of one checkpoint's preimages with current files.
#[tauri::command]
pub fn get_task_changes(
    workspace: State<'_, WorkspaceState>,
    workspace_path: String,
    run_id: Option<String>,
) -> Result<TaskChangesReport> {
    task_changes_at(&workspace, &workspace_path, run_id.as_deref())
}

/// 创建任务级检查点：记录所列文件的原始内容。
#[tauri::command]
pub fn create_checkpoint(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
    run_id: String,
    label: Option<String>,
    paths: Vec<String>,
) -> Result<CheckpointSummary> {
    create_at(&workspace, workspace_path.as_deref(), &run_id, label, paths)
}

/// 列出工作区内所有检查点，按创建时间倒序。
#[tauri::command]
pub fn list_checkpoints(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
) -> Result<Vec<CheckpointSummary>> {
    list_at(&workspace, workspace_path.as_deref())
}

/// 回滚到指定检查点。
#[tauri::command]
pub fn restore_checkpoint(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
    run_id: String,
    only: Option<Vec<String>>,
) -> Result<RestoreReport> {
    restore_at(&workspace, workspace_path.as_deref(), &run_id, only)
}

/// 删除一个检查点及其内容。
#[tauri::command]
pub fn drop_checkpoint(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
    run_id: String,
) -> Result<bool> {
    drop_at(&workspace, workspace_path.as_deref(), &run_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup(files: &[(&str, &str)]) -> (WorkspaceState, TempDir) {
        let temp = TempDir::new().unwrap();
        for (path, content) in files {
            let full = temp.path().join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, content).unwrap();
        }
        (WorkspaceState::new(temp.path().to_path_buf()), temp)
    }

    fn create(ws: &WorkspaceState, run_id: &str, paths: &[&str]) -> Result<CheckpointSummary> {
        create_at(ws, None, run_id, None, paths.iter().map(|p| p.to_string()).collect())
    }

    #[test]
    fn normalize_rejects_escape() {
        assert!(normalize_relative("../outside.txt").is_err());
        assert!(normalize_relative("a/../../b").is_err());
        assert!(normalize_relative("/abs/path").is_err());
        assert!(normalize_relative("   ").is_err());
        assert_eq!(normalize_relative("src\\api\\agent.ts").unwrap(), "src/api/agent.ts");
        assert_eq!(normalize_relative("./src/./a.ts").unwrap(), "src/a.ts");
    }

    #[test]
    fn run_id_validation() {
        assert!(validate_run_id("abc-123_X").is_ok());
        assert!(validate_run_id("").is_err());
        assert!(validate_run_id("../escape").is_err());
        assert!(validate_run_id("has space").is_err());
        assert!(validate_run_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn checkpoint_dir_is_protected() {
        assert!(is_inside_checkpoint_dir(".codeghost/checkpoints/x"));
        assert!(is_inside_checkpoint_dir(".codeghost/checkpoints"));
        assert!(!is_inside_checkpoint_dir(".codeghost/config.json"));

        let (ws, _temp) = setup(&[("src/a.ts", "one")]);
        let err = create_at(&ws, None, "r1", None, vec![".codeghost/checkpoints/r1/index.json".into()]).unwrap_err();
        assert!(err.contains("检查点目录自身"), "不允许把检查点目录自身纳入快照：{err}");
    }

    #[test]
    fn append_preserves_first_baseline_and_preflights_all_files() {
        let (ws, temp) = setup(&[("a.txt", "A0"), ("b.txt", "B0")]);
        create(&ws, "append", &["a.txt"]).unwrap();
        fs::write(temp.path().join("a.txt"), "A1").unwrap();
        let summary = create(&ws, "append", &["a.txt", "b.txt", "new.txt"]).unwrap();
        assert_eq!(summary.file_count, 3);
        fs::write(temp.path().join("b.txt"), "B1").unwrap();
        fs::write(temp.path().join("new.txt"), "new").unwrap();
        assert!(create(&ws, "append", &["bad.txt", "../escape"]).is_err());
        assert_eq!(read_index(temp.path(), "append").unwrap().entries.len(), 3);
        let stored = dir_of(temp.path(), "append").join("files").join(content_name("b.txt"));
        fs::write(&stored, "corrupt").unwrap();
        assert!(restore_at(&ws, None, "append", None).is_err());
        assert_eq!(fs::read_to_string(temp.path().join("a.txt")).unwrap(), "A1");
        assert!(temp.path().join("new.txt").exists());
        fs::write(&stored, "B0").unwrap();
        let empty = restore_at(&ws, None, "append", Some(vec![])).unwrap();
        assert!(empty.restored.is_empty() && empty.removed.is_empty());
        restore_at(&ws, None, "append", None).unwrap();
        assert_eq!(fs::read_to_string(temp.path().join("a.txt")).unwrap(), "A0");
        assert_eq!(fs::read_to_string(temp.path().join("b.txt")).unwrap(), "B0");
        assert!(!temp.path().join("new.txt").exists());
    }

    #[test]
    fn create_and_restore_round_trip() {
        let (ws, temp) = setup(&[("src/a.ts", "original"), ("src/b.ts", "second")]);
        let summary = create(&ws, "r1", &["src/a.ts", "src/b.ts"]).unwrap();
        assert_eq!(summary.file_count, 2);
        assert!(summary.total_bytes > 0);

        fs::write(temp.path().join("src/a.ts"), "modified").unwrap();
        let report = restore_at(&ws, None, "r1", None).unwrap();
        assert_eq!(report.restored, vec!["src/a.ts".to_string()]);
        assert_eq!(report.unchanged, vec!["src/b.ts".to_string()]);
        assert_eq!(fs::read_to_string(temp.path().join("src/a.ts")).unwrap(), "original");
    }

    #[test]
    fn restore_deletes_files_that_did_not_exist() {
        let (ws, temp) = setup(&[("src/a.ts", "kept")]);
        create(&ws, "r2", &["src/a.ts", "src/new.ts"]).unwrap();
        fs::write(temp.path().join("src/new.ts"), "created later").unwrap();
        let report = restore_at(&ws, None, "r2", None).unwrap();
        assert_eq!(report.removed, vec!["src/new.ts".to_string()]);
        assert!(!temp.path().join("src/new.ts").exists());
        assert_eq!(fs::read_to_string(temp.path().join("src/a.ts")).unwrap(), "kept");
    }

    #[test]
    fn selective_restore_only_touches_requested() {
        let (ws, temp) = setup(&[("a.txt", "A0"), ("b.txt", "B0")]);
        create(&ws, "r3", &["a.txt", "b.txt"]).unwrap();
        fs::write(temp.path().join("a.txt"), "A1").unwrap();
        fs::write(temp.path().join("b.txt"), "B1").unwrap();
        let report = restore_at(&ws, None, "r3", Some(vec!["a.txt".into()])).unwrap();
        assert_eq!(report.restored, vec!["a.txt".to_string()]);
        assert_eq!(fs::read_to_string(temp.path().join("a.txt")).unwrap(), "A0");
        assert_eq!(fs::read_to_string(temp.path().join("b.txt")).unwrap(), "B1", "未被请求的文件不应被回滚");
    }

    #[test]
    fn tampered_content_is_rejected() {
        let (ws, temp) = setup(&[("a.txt", "original")]);
        create(&ws, "r4", &["a.txt"]).unwrap();
        let stored = temp.path().join(CHECKPOINT_DIR).join("r4").join("files").join(content_name("a.txt"));
        fs::write(&stored, "evil").unwrap();
        let err = restore_at(&ws, None, "r4", None).unwrap_err();
        assert!(err.contains("校验失败"), "应拒绝被篡改的检查点内容：{err}");
    }

    #[test]
    fn drop_removes_directory() {
        let (ws, temp) = setup(&[("a.txt", "x")]);
        create(&ws, "r5", &["a.txt"]).unwrap();
        assert!(drop_at(&ws, None, "r5").unwrap());
        assert!(!temp.path().join(CHECKPOINT_DIR).join("r5").exists());
        assert!(!drop_at(&ws, None, "r5").unwrap(), "重复删除应返回 false 而不是报错");
    }

    #[test]
    fn incomplete_checkpoint_directory_can_be_retried() {
        let (ws, temp) = setup(&[("a.txt", "original")]);
        let directory = dir_of(temp.path(), "interrupted");
        fs::create_dir_all(directory.join("files")).unwrap();
        fs::write(directory.join("files").join(content_name("a.txt")), "partial content").unwrap();
        fs::write(directory.join("index.json.tmp"), "partial index").unwrap();

        let summary = create(&ws, "interrupted", &["a.txt"]).unwrap();
        assert_eq!(summary.file_count, 1);
        assert_eq!(fs::read_to_string(directory.join("files").join(content_name("a.txt"))).unwrap(), "original");
        assert!(read_index(temp.path(), "interrupted").is_ok());
        assert!(!directory.join("index.json.tmp").exists());

        fs::write(temp.path().join("a.txt"), "changed").unwrap();
        restore_at(&ws, None, "interrupted", None).unwrap();
        assert_eq!(fs::read_to_string(temp.path().join("a.txt")).unwrap(), "original");
    }

    #[test]
    fn corrupt_existing_checkpoint_is_preserved_and_requires_a_fresh_id() {
        let (ws, temp) = setup(&[("a.txt", "original")]);
        let directory = dir_of(temp.path(), "corrupt");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("index.json"), "corrupt index").unwrap();

        let error = create(&ws, "corrupt", &["a.txt"]).unwrap_err();
        assert!(error.contains("检查点索引解析失败"));
        assert_eq!(fs::read_to_string(directory.join("index.json")).unwrap(), "corrupt index");
        assert_eq!(fs::read_to_string(temp.path().join("a.txt")).unwrap(), "original");

        let fresh = create(&ws, "fresh-id", &["a.txt"]).unwrap();
        assert_eq!(fresh.file_count, 1);
        assert_eq!(fs::read_to_string(directory.join("index.json")).unwrap(), "corrupt index");
    }

    #[test]
    fn list_is_sorted_desc_and_ignores_junk() {
        let (ws, temp) = setup(&[("a.txt", "x")]);
        create(&ws, "old", &["a.txt"]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        create(&ws, "new", &["a.txt"]).unwrap();
        // 垃圾目录不应导致列表失败
        fs::create_dir_all(temp.path().join(CHECKPOINT_DIR).join("junk")).unwrap();
        let list = list_at(&ws, None).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].run_id, "new");
        assert_eq!(list[1].run_id, "old");
    }

    #[test]
    fn duplicate_paths_are_rejected() {
        let (ws, _temp) = setup(&[("a.txt", "x")]);
        let err = create_at(&ws, None, "r6", None, vec!["a.txt".into(), "A.TXT".into()]).unwrap_err();
        assert!(err.contains("重复"), "大小写别名应被拒绝：{err}");
    }

    #[test]
    fn empty_and_oversized_requests_are_rejected() {
        let (ws, _temp) = setup(&[("a.txt", "x")]);
        assert!(create_at(&ws, None, "r7", None, vec![]).is_err());
        let many: Vec<String> = (0..MAX_FILES + 1).map(|i| format!("f{i}.txt")).collect();
        assert!(create_at(&ws, None, "r8", None, many).is_err());
    }
}

#[cfg(test)]
#[path = "checkpoint_changes_tests.rs"]
mod task_changes_tests;
