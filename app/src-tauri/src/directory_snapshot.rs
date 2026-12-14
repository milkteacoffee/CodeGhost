use crate::{task_safety, workspace::WorkspaceState};
use crate::tool_identity::cache_state;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::VecDeque, fs, path::{Component, PathBuf}, sync::{Mutex, OnceLock}, time::{Duration, Instant, UNIX_EPOCH}};
use tauri::State;

pub(crate) const MAX_ENTRIES: usize = 4096;
const MAX_CACHED_HANDLES: usize = 2048;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorySnapshot {
    version: u8,
    workspace_path: String,
    path: String,
    workspace_identity: String,
    directory_identity: String,
    fingerprint: String,
    entries: usize,
    identity_mode: String,
    enumerated: bool,
    fallback_reason: Option<String>,
}

struct CachedDirectory {
    directory: PathBuf,
    leases: Vec<crate::read_lease::ReadLease>,
    snapshot: DirectorySnapshot,
    at: Instant,
}

static DIRECTORIES: OnceLock<Mutex<VecDeque<CachedDirectory>>> = OnceLock::new();

fn target(root: &std::path::Path, input: &str) -> Result<PathBuf, String> {
    if input == "." { return Ok(root.to_path_buf()); }
    if input.trim().is_empty() || input.len() > 4096 || input.chars().any(char::is_control)
        || !std::path::Path::new(input).components().all(|part| matches!(part, Component::Normal(_))) {
        return Err("目录缓存仅接受工作区内的普通相对路径或点目录".into());
    }
    Ok(root.join(input))
}

fn linked(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))] { metadata.file_type().is_symlink() }
}

pub(crate) fn capture_in_workspace(workspace: &WorkspaceState, workspace_path: &str, path: &str) -> Result<DirectorySnapshot, String> {
    capture_with_cache(workspace, workspace_path, path, DIRECTORIES.get_or_init(Default::default))
}

fn capture_with_cache(workspace: &WorkspaceState, workspace_path: &str, path: &str,
    cache: &Mutex<VecDeque<CachedDirectory>>) -> Result<DirectorySnapshot, String> {
    let root = task_safety::authorized(workspace, workspace_path)?;
    let workspace_identity = task_safety::root_identity(&root)?;
    let directory = target(&root, path)?;
    let directory_identity = task_safety::root_identity(&directory)?;
    let resolved = workspace.resolve_existing_for(Some(workspace_path), path)?;
    if resolved != directory { return Err("目录路径身份不一致，拒绝缓存".into()); }
    let mut cached = cache_state::lock(cache);
    cached.retain(|entry| entry.at.elapsed() < Duration::from_secs(300) && entry.leases.iter().all(crate::read_lease::ReadLease::valid));
    if let Some(entry) = cached.iter().find(|entry| entry.directory == directory
        && entry.snapshot.workspace_identity == workspace_identity && entry.snapshot.directory_identity == directory_identity) {
        let mut snapshot = entry.snapshot.clone();
        snapshot.workspace_path = workspace_path.into();
        snapshot.path = path.into();
        snapshot.enumerated = false;
        return Ok(snapshot);
    }
    let mut leases = crate::read_lease::ReadLease::acquire(&directory).map(|lease| vec![lease]);
    let mut entries = Vec::new();
    for entry in fs::read_dir(&directory).map_err(cache_state::io_error)? {
        if entries.len() >= MAX_ENTRIES { return Err("目录超过4096条，退回实时查询，不截断缓存".into()); }
        let entry = entry.map_err(cache_state::io_error)?;
        if let Ok(handles) = &mut leases {
            if handles.len() >= MAX_CACHED_HANDLES { leases = Err("目录变化句柄达到2048上限，使用枚举探针".into()); }
            else {
                match crate::read_lease::ReadLease::acquire(&entry.path()) {
                    Ok(lease) => handles.push(lease),
                    Err(reason) => leases = Err(reason),
                }
            }
        }
        let name = entry.file_name().into_string().map_err(|_| "目录含无法完整表示的名称，拒绝缓存")?;
        let metadata = fs::symlink_metadata(entry.path()).map_err(cache_state::io_error)?;
        if linked(&metadata) || (!metadata.is_dir() && !metadata.is_file()) {
            return Err("目录含链接或非常规条目，退回实时查询".into());
        }
        let modified = metadata.modified().map_err(cache_state::io_error)?
            .duration_since(UNIX_EPOCH).map_err(cache_state::time_error)?.as_secs();
        entries.push((name, metadata.is_dir(), metadata.len(), modified));
    }
    entries.sort_by(|left, right| left.0.cmp(&right.0));
    let fingerprint = format!("sha256:{:x}", Sha256::digest(serde_json::to_vec(&entries).map_err(cache_state::json_error)?));
    if task_safety::authorized(workspace, workspace_path)? != root
        || task_safety::root_identity(&root)? != workspace_identity
        || task_safety::root_identity(&directory)? != directory_identity
        || workspace.resolve_existing_for(Some(workspace_path), path)? != directory {
        return Err("目录探针期间授权或目录身份已变化".into());
    }
    let (identity_mode, fallback_reason) = match &leases {
        Ok(leases) if leases.iter().all(crate::read_lease::ReadLease::valid) => ("lease", None),
        Ok(_) => ("scan", Some("目录在读取期间已变化，下一次仍完整枚举".into())),
        Err(reason) => ("scan", Some(reason.clone())),
    };
    let snapshot = DirectorySnapshot { version: 1, workspace_path: workspace_path.into(), path: path.into(),
        workspace_identity, directory_identity, fingerprint, entries: entries.len(), identity_mode: identity_mode.into(),
        enumerated: true, fallback_reason };
    if snapshot.identity_mode == "lease" {
        let leases = leases.unwrap();
        while cached.len() >= 32 || cached.iter().map(|entry| entry.leases.len()).sum::<usize>() + leases.len() > MAX_CACHED_HANDLES { cached.pop_front(); }
        cached.push_back(CachedDirectory { directory, leases, snapshot: snapshot.clone(), at: Instant::now() });
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn capture_directory_snapshot(workspace: State<'_, WorkspaceState>, workspace_path: String, path: String) -> Result<DirectorySnapshot, String> {
    capture_in_workspace(&workspace, &workspace_path, &path)
}

#[cfg(test)]
#[path = "directory_snapshot_tests.rs"]
mod tests;
