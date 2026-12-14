use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager, State, WebviewWindow};

const STORAGE_DIR: &str = "workspace-locks";
const REGISTRY_FILE: &str = "registry.json";
const LOCK_DIR: &str = ".lockdir";
static NEXT_LEASE: AtomicU64 = AtomicU64::new(1);

pub struct WorkspaceLockState(pub Mutex<()>);

impl WorkspaceLockState {
    pub fn new() -> Self {
        Self(Mutex::new(()))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct LeaseRecord {
    lease_id: String,
    pid: u32,
    path: String,
    read_only: bool,
    parent_lease_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session_key: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Registry {
    leases: Vec<LeaseRecord>,
}

fn io(error: std::io::Error) -> String {
    format!("工作区锁失败：{error}")
}

fn storage_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法解析应用本地数据目录".to_string())?
        .join(STORAGE_DIR);
    fs::create_dir_all(&directory).map_err(io)?;
    Ok(directory)
}

fn is_absolute(path: &str) -> bool {
    let value = path.trim();
    value.starts_with('/')
        || value.starts_with('\\')
        || (value.len() >= 2 && value.as_bytes()[0].is_ascii_alphabetic() && value.as_bytes()[1] == b':')
}

pub(crate) fn lock_key(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if !is_absolute(trimmed) {
        return Err("工作区准入需要绝对路径".into());
    }
    let raw = trimmed.replace('\\', "/").to_lowercase();
    let value = if let Some(unc) = raw.strip_prefix("//?/unc/") { format!("//{unc}") }
        else { raw.strip_prefix("//?/").unwrap_or(&raw).to_string() };
    let prefix = if value.starts_with("//") {
        "//"
    } else if value.starts_with('/') {
        "/"
    } else {
        ""
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in value[prefix.len()..].split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if parts.last().is_some_and(|item| !item.ends_with(':')) {
                parts.pop();
            }
            continue;
        }
        parts.push(part);
    }
    Ok(format!("{prefix}{}", parts.join("/")))
}

pub(crate) fn paths_overlap(left: &str, right: &str) -> bool {
    if left.is_empty() || right.is_empty() {
        return true;
    }
    left == right
        || left.starts_with(&(right.to_string() + "/"))
        || right.starts_with(&(left.to_string() + "/"))
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut code) != 0;
        CloseHandle(handle);
        const STILL_ACTIVE: u32 = 259;
        ok && code == STILL_ACTIVE
    }
}

#[cfg(not(windows))]
fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

struct DirLock {
    path: PathBuf,
}

impl DirLock {
    fn acquire(directory: &Path) -> Result<Self, String> {
        let path = directory.join(LOCK_DIR);
        let mut missing_pid = 0u8;
        for _ in 0..80 {
            match fs::create_dir(&path) {
                Ok(()) => {
                    let _ = fs::write(path.join("pid"), std::process::id().to_string());
                    return Ok(Self { path });
                }
                Err(_) => {
                    let mut reclaimed = false;
                    match fs::read_to_string(path.join("pid")) {
                        Ok(text) => {
                            missing_pid = 0;
                            match text.trim().parse::<u32>() {
                                Ok(pid) if process_alive(pid) => {}
                                _ => {
                                    let _ = fs::remove_dir_all(&path);
                                    reclaimed = true;
                                }
                            }
                        }
                        Err(_) => {
                            missing_pid = missing_pid.saturating_add(1);
                            if missing_pid >= 8 {
                                let _ = fs::remove_dir_all(&path);
                                missing_pid = 0;
                                reclaimed = true;
                            }
                        }
                    }
                    if reclaimed {
                        continue;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
            }
        }
        Err("工作区锁注册表繁忙，请稍后重试".into())
    }
}

impl Drop for DirLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn load_registry(directory: &Path) -> Result<Registry, String> {
    match fs::read_to_string(directory.join(REGISTRY_FILE)) {
        Ok(text) => serde_json::from_str(&text).map_err(|error| format!("工作区锁注册表损坏：{error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Registry::default()),
        Err(error) => Err(io(error)),
    }
}

fn save_registry(directory: &Path, registry: &Registry) -> Result<(), String> {
    let path = directory.join(REGISTRY_FILE);
    let payload = serde_json::to_vec_pretty(registry).map_err(|error| format!("工作区锁序列化失败：{error}"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(io)?;
    temporary.write_all(&payload).map_err(io)?;
    temporary.as_file().sync_all().map_err(io)?;
    temporary.persist(&path).map_err(|error| io(error.error))?;
    Ok(())
}

fn purge_dead(registry: &mut Registry, alive: impl Fn(u32) -> bool) {
    registry.leases.retain(|lease| alive(lease.pid));
}

fn family_root_id(registry: &Registry, lease: &LeaseRecord) -> String {
    let mut current = lease;
    loop {
        match current.parent_lease_id.as_deref() {
            Some(parent_id) => match registry.leases.iter().find(|item| item.lease_id == parent_id) {
                Some(parent) => current = parent,
                None => return parent_id.to_string(),
            },
            None => return current.lease_id.clone(),
        }
    }
}

pub(crate) fn acquire_in(
    directory: &Path,
    path: &str,
    read_only: bool,
    parent_lease_id: Option<&str>,
    pid: u32,
    alive: impl Fn(u32) -> bool,
) -> Result<String, String> {
    acquire_scoped(directory, path, read_only, parent_lease_id, None, pid, alive)
}

fn acquire_scoped(
    directory: &Path,
    path: &str,
    read_only: bool,
    parent_lease_id: Option<&str>,
    session: Option<&str>,
    pid: u32,
    alive: impl Fn(u32) -> bool,
) -> Result<String, String> {
    let mut session_key = session.map(str::to_owned);
    if session.is_some_and(|key| key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())) {
        return Err("工作区会话身份无效".into());
    }
    fs::create_dir_all(directory).map_err(io)?;
    let _gate = DirLock::acquire(directory)?;
    let mut registry = load_registry(directory)?;
    purge_dead(&mut registry, &alive);
    let key = lock_key(path)?;
    let mut root_id: Option<String> = None;
    if let Some(parent_id) = parent_lease_id {
        let parent = registry
            .leases
            .iter()
            .find(|item| item.lease_id == parent_id)
            .ok_or_else(|| "子任务工作区准入无效：父任务已结束、范围不匹配或请求写权限".to_string())?;
        if !read_only || parent.path != key || parent.pid != pid
            || session_key.is_some() && session_key != parent.session_key {
            return Err("子任务工作区准入无效：父任务已结束、范围不匹配或请求写权限".into());
        }
        root_id = Some(family_root_id(&registry, parent));
        session_key = parent.session_key.clone();
    }
    for lease in &registry.leases {
        if let Some(root) = root_id.as_deref() {
            if lease.lease_id == root || family_root_id(&registry, lease) == root {
                continue;
            }
        }
        if session_key.is_some() && session_key == lease.session_key {
            return Err("此会话已有运行任务，请先停止或等待当前任务完成后再接手".into());
        }
        if paths_overlap(&lease.path, &key) && (!read_only || !lease.read_only) {
            return Err("工作区已有冲突任务：相同或父子目录不能同时写入；请等待任务结束或使用隔离工作区".into());
        }
    }
    let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?.as_nanos();
    let lease_id = format!("{pid}-{}-{timestamp:x}-{}", std::process::id(), NEXT_LEASE.fetch_add(1, Ordering::Relaxed));
    registry.leases.push(LeaseRecord {
        lease_id: lease_id.clone(),
        pid,
        path: key,
        read_only,
        parent_lease_id: parent_lease_id.map(str::to_string),
        session_key,
    });
    save_registry(directory, &registry)?;
    Ok(lease_id)
}

pub(crate) fn release_in(directory: &Path, lease_id: &str) -> Result<(), String> {
    release_owned(directory, lease_id, std::process::id())
}

fn release_owned(directory: &Path, lease_id: &str, owner_pid: u32) -> Result<(), String> {
    if lease_id.trim().is_empty() {
        return Ok(());
    }
    fs::create_dir_all(directory).map_err(io)?;
    let _gate = DirLock::acquire(directory)?;
    let mut registry = load_registry(directory)?;
    if registry.leases.iter().any(|lease| lease.lease_id == lease_id && lease.pid != owner_pid) {
        return Err("不能释放其他宿主进程的工作区锁".into());
    }
    registry.leases.retain(|item| item.lease_id != lease_id);
    save_registry(directory, &registry)
}

/// 原生 JS 运行使用调用方解析的同一应用目录，不另建 CLI 注册表。
pub(crate) fn acquire_native(directory: &Path, path: &str, read_only: bool, parent: Option<&str>) -> Result<String, String> {
    acquire_in(directory, path, read_only, parent, std::process::id(), process_alive)
}

pub(crate) fn acquire_session(directory: &Path, path: &str, read_only: bool, parent: Option<&str>, session: Option<&str>) -> Result<String, String> {
    acquire_scoped(directory, path, read_only, parent, session, std::process::id(), process_alive)
}

fn headless_storage_dir() -> Result<PathBuf, String> {
    Ok(headless_app_data_dir()?.join(STORAGE_DIR))
}

pub(crate) fn headless_app_data_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support"));
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let base = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")));
    let root = base.ok_or("无法解析应用本地数据目录")?;
    crate::app_identity::data_root(&root)
}

pub(crate) fn acquire_headless(path: &str, read_only: bool, parent: Option<&str>, owner_pid: u32, session: Option<&str>) -> Result<String, String> {
    if !process_alive(owner_pid) { return Err("工作区锁宿主进程已结束".into()); }
    acquire_scoped(&headless_storage_dir()?, path, read_only, parent, session, owner_pid, process_alive)
}

pub(crate) fn release_headless(lease_id: &str, owner_pid: u32) -> Result<(), String> {
    release_owned(&headless_storage_dir()?, lease_id, owner_pid)
}

fn deny_companion(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "companion" {
        return Err("桌面精灵只能操作自身窗口".into());
    }
    Ok(())
}

#[tauri::command]
pub fn workspace_lock_acquire(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, WorkspaceLockState>,
    path: String,
    read_only: bool,
    parent_lease_id: Option<String>,
    session_key: Option<String>,
) -> Result<String, String> {
    deny_companion(&window)?;
    let _guard = state.0.lock().map_err(|_| "工作区锁不可用".to_string())?;
    acquire_session(
        &storage_dir(&app)?,
        &path,
        read_only,
        parent_lease_id.as_deref(),
        session_key.as_deref(),
    )
}

#[tauri::command]
pub fn workspace_lock_release(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, WorkspaceLockState>,
    lease_id: String,
) -> Result<(), String> {
    deny_companion(&window)?;
    let _guard = state.0.lock().map_err(|_| "工作区锁不可用".to_string())?;
    release_in(&storage_dir(&app)?, &lease_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn maps_windows_paths_like_js() {
        assert_eq!(lock_key(r"D:\repo\app\..\src\").unwrap(), "d:/repo/src");
        assert_eq!(lock_key("D:/repo").unwrap(), "d:/repo");
        assert_eq!(lock_key(r"\\?\D:\repo").unwrap(), "d:/repo");
        assert_eq!(lock_key("//?/D:/repo").unwrap(), "d:/repo");
        assert_eq!(lock_key(r"\\?\UNC\server\share").unwrap(), "//server/share");
        assert!(lock_key("relative/path").is_err());
        assert_eq!(lock_key("").unwrap(), "");
        assert!(paths_overlap("d:/repo", "d:/repo/src"));
        assert!(!paths_overlap("d:/repo", "d:/repo-other"));
        assert!(paths_overlap("", "d:/other"));
    }

    #[test]
    fn overlapping_writes_conflict_and_reads_share() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let writer = acquire_in(root, "D:/repo", false, None, 11, |_| true).unwrap();
        assert!(acquire_in(root, "D:/repo/src", false, None, 12, |_| true).is_err());
        assert!(acquire_in(root, "D:/repo", true, None, 13, |_| true).is_err());
        assert!(acquire_in(root, "D:/repo-other", false, None, 14, |_| true).is_ok());
        release_owned(root, &writer, 11).unwrap();
        let reader = acquire_in(root, "D:/repo", true, None, 15, |_| true).unwrap();
        let nested = acquire_in(root, "D:/repo/src", true, None, 16, |_| true).unwrap();
        assert!(acquire_in(root, "D:/repo", false, None, 17, |_| true).is_err());
        release_owned(root, &reader, 15).unwrap();
        release_owned(root, &nested, 16).unwrap();
        assert!(acquire_in(root, "D:/repo", false, None, 18, |_| true).is_ok());
    }

    #[test]
    fn parent_children_keep_protection_after_root_release() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let parent = acquire_in(root, "D:/repo", false, None, 21, |_| true).unwrap();
        let child = acquire_in(root, "D:/repo", true, Some(&parent), 21, |_| true).unwrap();
        let sibling = acquire_in(root, "D:/repo", true, Some(&parent), 21, |_| true).unwrap();
        assert!(acquire_in(root, "D:/other", true, Some(&parent), 21, |_| true).is_err());
        assert!(acquire_in(root, "D:/repo", false, Some(&parent), 21, |_| true).is_err());
        release_owned(root, &parent, 21).unwrap();
        assert!(acquire_in(root, "D:/repo", false, None, 22, |_| true).is_err());
        release_owned(root, &child, 21).unwrap();
        assert!(acquire_in(root, "D:/repo", false, None, 23, |_| true).is_err(), "剩余子任务仍保护工作区");
        release_owned(root, &sibling, 21).unwrap();
        assert!(acquire_in(root, "D:/repo", false, None, 24, |_| true).is_ok());
    }

    #[test]
    fn session_lease_survives_parent_release_and_blocks_other_hosts() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let session = "a".repeat(64);
        let take = |path: &str, parent: Option<&str>, key: Option<&str>, pid|
            acquire_scoped(root, path, parent.is_some(), parent, key, pid, |_| true);
        let writer = take("D:/repo", None, Some(&session), 11).unwrap();
        assert!(take("D:/worktree", None, Some(&session), 12).is_err());
        assert!(take("D:/repo", Some(&writer), None, 12).is_err());
        assert!(take("D:/repo", Some(&writer), Some("bad"), 11).is_err());
        assert!(release_owned(root, &writer, 12).is_err());
        let child = take("D:/repo", Some(&writer), None, 11).unwrap();
        release_owned(root, &writer, 11).unwrap();
        assert!(take("D:/worktree", None, Some(&session), 12).is_err());
        release_owned(root, &child, 11).unwrap();
        let next = take("D:/worktree", None, Some(&session), 12).unwrap();
        release_owned(root, &writer, 11).unwrap();
        assert!(take("D:/repo", None, Some(&session), 11).is_err());
        release_owned(root, &next, 12).unwrap();
        fs::write(root.join(REGISTRY_FILE), b"").unwrap();
        assert!(take("D:/repo", None, Some(&session), 11).is_err());
    }

    #[test]
    fn concurrent_session_acquisition_has_only_one_owner_across_trees() {
        let dir = tempdir().unwrap();
        let barrier = std::sync::Barrier::new(6);
        let key = "b".repeat(64);
        std::thread::scope(|scope| {
            let jobs = (0..6).map(|i| scope.spawn({
                let (root, gate, session) = (dir.path(), &barrier, key.as_str());
                move || {
                    gate.wait();
                    acquire_session(root, &format!("D:/tree-{i}"), false, None, Some(session))
                }
            })).collect::<Vec<_>>();
            let results = jobs.into_iter().map(|job| job.join().unwrap()).collect::<Vec<_>>();
            assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
            assert!(results.iter().filter_map(|r| r.as_ref().err()).all(|e| e.contains("会话")));
        });
    }

    #[test]
    fn stale_pid_is_reclaimed() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        acquire_in(root, "D:/repo", false, None, 42, |_| true).unwrap();
        let reclaimed = acquire_in(root, "D:/repo", false, None, 7, |pid| pid != 42).unwrap();
        assert!(reclaimed.starts_with("7-"));
    }

    #[test]
    fn missing_pid_lockdir_is_reclaimed() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        fs::create_dir_all(root.join(LOCK_DIR)).unwrap();
        let writer = acquire_in(root, "D:/repo", false, None, 11, |_| true).unwrap();
        assert!(writer.starts_with("11-"));
        release_owned(root, &writer, 11).unwrap();
    }

    #[test]
    fn empty_workspace_conflicts_conservatively() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let unknown = acquire_in(root, "", false, None, 31, |_| true).unwrap();
        assert!(acquire_in(root, "D:/other", false, None, 32, |_| true).is_err());
        release_owned(root, &unknown, 31).unwrap();
        assert!(acquire_in(root, "D:/other", false, None, 33, |_| true).is_ok());
    }
}
