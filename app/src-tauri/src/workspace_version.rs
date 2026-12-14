//! Bounded, on-demand workspace identity. No file contents cross the IPC boundary.
use crate::workspace::WorkspaceState;
use crate::workspace_changes::{WorkspaceCodeVersion, WorkspaceSnapshot};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{collections::BTreeMap, path::PathBuf, sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, AtomicU64, Ordering}}};
use tauri::State;

struct CachedVersion {
    _watcher: RecommendedWatcher,
    revision: Arc<AtomicU64>,
    failed: Arc<AtomicBool>,
    captured_revision: u64,
    version: Option<WorkspaceCodeVersion>,
}
static CACHE: OnceLock<Mutex<BTreeMap<PathBuf, CachedVersion>>> = OnceLock::new();

fn version(root: PathBuf) -> Result<WorkspaceCodeVersion, String> {
    let mut cache = CACHE.get_or_init(|| Mutex::new(BTreeMap::new())).lock().map_err(|_| "代码版本状态不可用")?;
    if !cache.contains_key(&root) {
        if cache.len() >= 4 { if let Some(key) = cache.keys().next().cloned() { cache.remove(&key); } }
        let revision = Arc::new(AtomicU64::new(1));
        let changed = revision.clone();
        let failed = Arc::new(AtomicBool::new(false));
        let watch_failed = failed.clone();
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            // Watch every write (even ignored paths): over-invalidation is safer than missed changes.
            if !event.as_ref().is_ok_and(|e| e.kind.is_access()) { changed.fetch_add(1, Ordering::SeqCst); }
            if event.is_err() { watch_failed.store(true, Ordering::SeqCst); }
        }).map_err(|_| "无法监听代码变化；不能确认旧验证有效")?;
        watcher.watch(&root, RecursiveMode::Recursive).map_err(|_| "无法监听工作区；不能确认旧验证有效")?;
        cache.insert(root.clone(), CachedVersion { _watcher: watcher, revision, failed, captured_revision: 0, version: None });
    }
    if cache.get(&root).is_some_and(|entry| entry.failed.load(Ordering::SeqCst)) {
        cache.remove(&root);
        return Err("代码变化监听失效，旧验证待核对；下次核对将重新建立监听".into());
    }
    let entry = cache.get_mut(&root).ok_or("代码版本缓存不可用")?;
    let before = entry.revision.load(Ordering::SeqCst);
    if entry.captured_revision == before {
        if let Some(value) = &entry.version {
            // Never pair the old file fingerprint with a new branch or dependency stamp.
            if value.mutation_revision == crate::verification_watch::stamp(&root)?
                && entry.revision.load(Ordering::SeqCst) == before {
                let mut current = value.clone();
                current.environment_fingerprint = crate::verification_environment::fingerprint();
                return Ok(current);
            }
        }
    }
    let value = WorkspaceSnapshot::capture(&root).code_version().ok_or("代码范围读取不完整；验证版本待核对")?;
    if entry.revision.load(Ordering::SeqCst) != before { entry.version = None; return Err("代码在核对期间变化，请稍后重试".into()); }
    entry.captured_revision = before;
    entry.version = Some(value.clone());
    Ok(value)
}

pub(crate) fn version_in_workspace(workspace: &WorkspaceState, path: &str) -> Result<WorkspaceCodeVersion, String> {
    let root = crate::task_safety::authorized(workspace, path)?;
    let value = version(root.clone())?;
    if crate::task_safety::authorized(workspace, path)? != root {
        return Err("核对期间工作区授权已变化".into());
    }
    Ok(value)
}

#[tauri::command]
pub async fn workspace_code_version(workspace: State<'_, WorkspaceState>, workspace_path: String) -> Result<WorkspaceCodeVersion, String> {
    let root = crate::task_safety::authorized(&workspace, &workspace_path)?;
    let expected = root.clone();
    let value = tauri::async_runtime::spawn_blocking(move || version(root)).await.map_err(|_| "代码版本核对中断")??;
    if crate::task_safety::authorized(&workspace, &workspace_path)? != expected { return Err("核对期间工作区授权已变化".into()); }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, thread, time::{Duration, Instant}};
    fn stable_snapshot(root:&std::path::Path)->WorkspaceCodeVersion{
        let started=Instant::now();loop{
            if let Some(value)=WorkspaceSnapshot::capture(root).code_version(){return value;}
            assert!(started.elapsed()<Duration::from_secs(3),"snapshot must settle after fixture writes");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn dependency_activity_and_reverted_edits_invalidate_observation_stamp() {
        let dir=tempfile::tempdir().unwrap();let root=dir.path().canonicalize().unwrap();
        fs::write(root.join("source.ts"),"before").unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/dependency.js"),"first").unwrap();
        let before=crate::verification_watch::stamp(&root).unwrap();
        fs::write(root.join("node_modules/dependency.js"),"later").unwrap();
        let started=Instant::now();
        while crate::verification_watch::stamp(&root).unwrap()==before {
            assert!(started.elapsed()<Duration::from_secs(3));thread::sleep(Duration::from_millis(20));
        }
        let snapshot=WorkspaceSnapshot::capture(&root);
        fs::write(root.join("source.ts"),"changed").unwrap();fs::write(root.join("source.ts"),"before").unwrap();
        let started=Instant::now();
        while snapshot.code_version().is_some(){assert!(started.elapsed()<Duration::from_secs(3));thread::sleep(Duration::from_millis(20));}
        assert!(snapshot.changes(&root).code_version.is_none());
    }

    #[test]
    fn versions_include_runtime_and_toolchain_without_exposing_environment_values() {
        let dir=tempfile::tempdir().unwrap();let root=dir.path().canonicalize().unwrap();
        fs::write(root.join("a.ts"),"fixture").unwrap();
        let value=WorkspaceSnapshot::capture(&root).code_version().unwrap();
        assert_eq!(value.runtime_id.len(),64);assert_eq!(value.environment_fingerprint.len(),64);assert_eq!(value.mutation_revision.len(),64);
        let json=serde_json::to_string(&value).unwrap();assert!(!json.contains("PATH"));assert!(!json.contains("USERPROFILE"));
    }

    #[test]
    fn identity_covers_dirty_untracked_and_deleted_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("main.ts"), "before").unwrap();
        let first = stable_snapshot(&root);
        fs::write(root.join("main.ts"), "after!").unwrap();
        let second = stable_snapshot(&root);
        assert_ne!(first.fingerprint, second.fingerprint);
        fs::write(root.join("untracked.ts"), "new").unwrap();
        let third = stable_snapshot(&root);
        assert_ne!(second.fingerprint, third.fingerprint);
        fs::remove_file(root.join("main.ts")).unwrap();
        assert_ne!(third.fingerprint, stable_snapshot(&root).fingerprint);
    }

    #[test]
    fn unchanged_command_receipt_has_identity_but_mutating_command_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("source.ts"), "a").unwrap();
        assert!(WorkspaceSnapshot::capture(&root).changes(&root).code_version.is_some());
        let before = WorkspaceSnapshot::capture(&root);
        fs::write(root.join("source.ts"), "b").unwrap();
        assert!(before.changes(&root).code_version.is_none());
    }

    #[test]
    fn watcher_detects_external_edit_without_a_git_commit() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("source.ts"), "before").unwrap();
        let first = version(root.clone()).unwrap();
        assert_eq!(first.fingerprint, version(root.clone()).unwrap().fingerprint);
        fs::write(root.join("source.ts"), "after!").unwrap();
        let start = Instant::now();
        loop {
            if let Ok(current) = version(root.clone()) {
                if current.fingerprint != first.fingerprint { break; }
            }
            assert!(start.elapsed() < Duration::from_secs(3), "external write must invalidate the cached identity");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn failed_watcher_never_reuses_green_and_can_be_reestablished() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("source.ts"), "before").unwrap();
        version(root.clone()).unwrap();
        CACHE.get().unwrap().lock().unwrap().get(&root).unwrap().failed.store(true, Ordering::SeqCst);
        assert!(version(root.clone()).is_err());
        fs::write(root.join("source.ts"), "changed").unwrap();
        assert!(version(root).is_ok());
    }
}
