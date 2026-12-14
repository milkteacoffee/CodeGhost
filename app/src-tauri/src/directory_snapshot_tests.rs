use super::*;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime};

#[cfg(windows)]
#[test]
fn directory_fast_identity_invalidates_when_existing_child_metadata_changes() {
    let fixture = Fixture::new();
    let file = fixture.root.join("existing.txt");
    fs::write(&file, "a").unwrap();
    let root = fixture.root.to_string_lossy();
    let first = capture_in_workspace(&fixture.state, &root, ".").unwrap();
    let second = capture_in_workspace(&fixture.state, &root, ".").unwrap();
    assert_eq!(second.identity_mode, "lease");
    assert!(!second.enumerated);
    fs::write(&file, "longer contents").unwrap();
    let changed = capture_in_workspace(&fixture.state, &root, ".").unwrap();
    assert!(changed.enumerated, "子文件元数据改变后必须重新枚举");
    assert_ne!(first.fingerprint, changed.fingerprint);
}

struct Fixture {
    _directory: tempfile::TempDir,
    root: PathBuf,
    state: WorkspaceState,
}
impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("workspace");
        fs::create_dir(&root).unwrap();
        Self { _directory: directory, state: WorkspaceState::new(root.clone()), root }
    }
    fn capture(&self, path: &str) -> Result<DirectorySnapshot, String> {
        capture_in_workspace(&self.state, &self.root.to_string_lossy(), path)
    }
}

#[test]
fn directory_snapshot_empty_and_complete_contract_are_stable() {
    let fixture = Fixture::new();
    let first = fixture.capture(".").unwrap();
    assert_eq!(first.entries, 0);
    assert_eq!(first.fingerprint, fixture.capture(".").unwrap().fingerprint);
    fs::write(fixture.root.join("中文.ts"), "actual file").unwrap();
    fs::create_dir(fixture.root.join("nested")).unwrap();
    let result = serde_json::to_value(fixture.capture(".").unwrap()).unwrap();
    assert_eq!(result["version"], 1); assert_eq!(result["entries"], 2);
    assert_eq!(result["workspacePath"], fixture.root.to_string_lossy().as_ref());
    assert_eq!(result["path"], ".");
    assert!(result["fingerprint"].as_str().unwrap().starts_with("sha256:"));
    assert!(result["workspaceIdentity"].as_str().unwrap().contains("workspace"));
    assert_eq!(fixture.capture("nested").unwrap().entries, 0);
}

#[test]
fn directory_snapshot_creation_deletion_rename_and_type_change_invalidate() {
    let fixture = Fixture::new();
    let initial = fixture.capture(".").unwrap().fingerprint;
    fs::write(fixture.root.join("before"), "actual").unwrap();
    let created = fixture.capture(".").unwrap().fingerprint; assert_ne!(initial, created);
    fs::rename(fixture.root.join("before"), fixture.root.join("after")).unwrap();
    let renamed = fixture.capture(".").unwrap().fingerprint; assert_ne!(created, renamed);
    fs::remove_file(fixture.root.join("after")).unwrap();
    fs::create_dir(fixture.root.join("after")).unwrap();
    let directory = fixture.capture(".").unwrap().fingerprint; assert_ne!(renamed, directory);
    fs::remove_dir(fixture.root.join("after")).unwrap();
    assert_eq!(fixture.capture(".").unwrap().fingerprint, initial);
}

#[test]
fn directory_snapshot_size_and_displayed_mtime_are_observed_not_file_contents() {
    let fixture = Fixture::new();
    let path = fixture.root.join("source.txt");
    fs::write(&path, "before").unwrap();
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let initial = fixture.capture(".").unwrap().fingerprint;
    fs::write(&path, "others").unwrap();
    fs::File::options().write(true).open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    assert_eq!(fixture.capture(".").unwrap().fingerprint, initial);
    fs::write(&path, "longer content").unwrap();
    fs::File::options().write(true).open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    let resized = fixture.capture(".").unwrap().fingerprint; assert_ne!(initial, resized);
    fs::File::options().write(true).open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(SystemTime::now() + Duration::from_secs(20))).unwrap();
    assert_ne!(fixture.capture(".").unwrap().fingerprint, resized);
}

#[test]
fn directory_snapshot_replacement_changes_directory_or_workspace_identity() {
    let fixture = Fixture::new();
    fs::create_dir(fixture.root.join("child")).unwrap();
    let initial = fixture.capture("child").unwrap();
    fs::rename(fixture.root.join("child"), fixture.root.join("old-child")).unwrap();
    fs::create_dir(fixture.root.join("child")).unwrap();
    assert_ne!(fixture.capture("child").unwrap().directory_identity, initial.directory_identity);
    let root_identity = fixture.capture(".").unwrap().workspace_identity;
    fs::rename(&fixture.root, fixture.root.with_file_name("previous")).unwrap();
    fs::create_dir(&fixture.root).unwrap();
    assert_ne!(fixture.capture(".").unwrap().workspace_identity, root_identity);
}

#[test]
fn directory_snapshot_every_probe_rechecks_authority_and_path_boundary() {
    let fixture = Fixture::new();
    fs::write(fixture.root.join("file"), "actual").unwrap();
    for path in ["", "..", "child/../", "file", "missing", "./child"] {
        assert!(fixture.capture(path).is_err(), "{path}");
    }
    assert!(fixture.capture(&fixture.root.to_string_lossy()).is_err());
    fixture.capture(".").unwrap();
    fixture.state.revoke_root(&fixture.root.canonicalize().unwrap()).unwrap();
    assert!(fixture.capture(".").unwrap_err().contains("授权"));
}

#[test]
fn directory_snapshot_entry_limit_is_failure_not_a_truncated_success() {
    let fixture = Fixture::new();
    for index in 0..MAX_ENTRIES { fs::write(fixture.root.join(format!("file-{index:04}")), []).unwrap(); }
    assert_eq!(fixture.capture(".").unwrap().entries, MAX_ENTRIES);
    fs::write(fixture.root.join("overflow"), []).unwrap();
    assert!(fixture.capture(".").unwrap_err().contains("4096"));
}

#[test]
fn directory_snapshot_bridge_read_only_strict_contract_and_revocation() {
    let fixture = Fixture::new();
    let args = json!({"workspacePath":fixture.root,"path":"."});
    let result = crate::task_safety_bridge::dispatch(Some(&fixture.state), false, "capture_directory_snapshot", args.clone()).unwrap();
    assert_eq!(result["entries"], 0);
    assert!(crate::task_safety_bridge::dispatch(None, false, "capture_directory_snapshot", args.clone()).is_err());
    for invalid in [Value::Null, json!({"path":"."}), json!({"workspacePath":fixture.root,"path":true}),
        json!({"workspacePath":fixture.root,"path":".","allowWrite":true})] {
        assert!(crate::task_safety_bridge::dispatch(Some(&fixture.state), true, "capture_directory_snapshot", invalid).is_err());
    }
}

#[cfg(windows)]
#[test]
fn directory_snapshot_windows_junction_is_not_a_trusted_observation() {
    let fixture = Fixture::new();
    let target = fixture._directory.path().join("target");
    fs::create_dir(&target).unwrap();
    let link = fixture.root.join("link");
    let output = crate::process_command::background_command("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"]).arg(&link).arg(&target).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert!(fixture.capture(".").unwrap_err().contains("链接"));
    assert!(fixture.capture("link").is_err());
    fs::remove_dir(&link).unwrap();
    assert!(target.is_dir());
}

#[cfg(windows)]
#[test]
fn directory_snapshot_rejects_unrepresentable_names_and_pre_epoch_metadata() {
    use std::os::windows::ffi::OsStringExt;
    let fixture = Fixture::new();
    let invalid = fixture.root.join(std::ffi::OsString::from_wide(&[0xD800]));
    fs::write(&invalid, "bytes").unwrap();
    assert!(fixture.capture(".").unwrap_err().contains("名称"));
    fs::remove_file(&invalid).unwrap();
    let path = fixture.root.join("old.txt"); fs::write(&path, "bytes").unwrap();
    fs::File::options().write(true).open(&path).unwrap().set_times(fs::FileTimes::new()
        .set_modified(UNIX_EPOCH - Duration::from_secs(10))).unwrap();
    assert!(fixture.capture(".").is_err());
    fs::remove_file(&path).unwrap();
    assert_eq!(fixture.capture(".").unwrap().entries, 0);
}

#[test]
fn expired_directory_observation_is_reenumerated_and_not_reused() {
    let fixture = Fixture::new();
    let first = fixture.capture(".").unwrap();
    let directory = fixture.root.canonicalize().unwrap();
    if let Some(cached) = DIRECTORIES.get() {
        let mut cached = cached.lock().unwrap();
        for observation in cached.iter_mut().filter(|entry| entry.directory == directory) {
            observation.at = Instant::now() - Duration::from_secs(301);
        }
    }
    let fresh = fixture.capture(".").unwrap();
    assert!(fresh.enumerated); assert_eq!(first.fingerprint, fresh.fingerprint);
}

#[cfg(windows)]
#[test]
fn poisoned_directory_cache_rebuilds_without_reusing_partial_observations() {
    let fixture = Fixture::new();
    let cache = Mutex::new(VecDeque::new());
    let root = fixture.root.to_string_lossy();
    let first = capture_with_cache(&fixture.state, &root, ".", &cache).unwrap();
    assert!(!capture_with_cache(&fixture.state, &root, ".", &cache).unwrap().enumerated);
    let interrupted = std::panic::catch_unwind(|| {
        let _entries = cache.lock().unwrap();
        panic!("isolated directory observation interrupted");
    });
    assert!(interrupted.is_err());
    fs::write(fixture.root.join("after-interruption.txt"), "fresh content").unwrap();
    let recovered = capture_with_cache(&fixture.state, &root, ".", &cache).unwrap();
    assert!(!cache.is_poisoned());
    assert!(recovered.enumerated);
    assert_eq!(recovered.identity_mode, "lease");
    assert_eq!(recovered.entries, 1);
    assert_ne!(recovered.fingerprint, first.fingerprint);
    assert!(!capture_with_cache(&fixture.state, &root, ".", &cache).unwrap().enumerated);
    fixture.state.revoke_root(&fixture.root.canonicalize().unwrap()).unwrap();
    assert!(capture_with_cache(&fixture.state, &root, ".", &cache).unwrap_err().contains("授权"));
}

#[cfg(windows)]
#[test]
fn directory_cache_evicts_by_workspace_and_aggregate_handle_limits() {
    let fixture = Fixture::new();
    let cache = Mutex::new(VecDeque::new());
    let root = fixture.root.to_string_lossy();
    for position in 0..33 {
        let name = format!("directory-{position:02}");
        fs::create_dir(fixture.root.join(&name)).unwrap();
        let observed = capture_with_cache(&fixture.state, &root, &name, &cache).unwrap();
        assert_eq!(observed.identity_mode, "lease");
    }
    assert_eq!(cache.lock().unwrap().len(), 32);
    assert!(capture_with_cache(&fixture.state, &root, "directory-00", &cache).unwrap().enumerated);
    for position in 0..3 {
        let name = format!("large-{position}");
        let directory = fixture.root.join(&name);
        fs::create_dir(&directory).unwrap();
        for entry in 0..700 { fs::write(directory.join(format!("source-{entry}")), []).unwrap(); }
        let observed = capture_with_cache(&fixture.state, &root, &name, &cache).unwrap();
        assert_eq!(observed.identity_mode, "lease");
        let entries = cache.lock().unwrap();
        assert!(entries.iter().map(|entry| entry.leases.len()).sum::<usize>() <= MAX_CACHED_HANDLES);
    }
    assert!(!capture_with_cache(&fixture.state, &root, "large-2", &cache).unwrap().enumerated);
    assert!(capture_with_cache(&fixture.state, &root, "large-0", &cache).unwrap().enumerated);
}

#[cfg(windows)]
#[test]
fn concurrent_directory_observers_return_only_complete_current_snapshots() {
    let fixture = Fixture::new();
    fs::write(fixture.root.join("source.ts"), "actual contents").unwrap();
    let cache = Mutex::new(VecDeque::new());
    let root = fixture.root.to_string_lossy();
    let observations = std::thread::scope(|scope| {
        let mut workers = Vec::new();
        for _attempt in 0..4 {
            let cache = &cache;
            let state = &fixture.state;
            let root = root.as_ref();
            workers.push(scope.spawn(move || capture_with_cache(state, root, ".", cache).unwrap()));
        }
        workers.into_iter().map(|worker| worker.join().unwrap()).collect::<Vec<_>>()
    });
    assert!(observations.iter().any(|entry| entry.enumerated));
    assert!(observations.iter().all(|entry| entry.entries == 1 && entry.fingerprint == observations[0].fingerprint));
    assert_eq!(cache.lock().unwrap().len(), 1);
    let settled = capture_with_cache(&fixture.state, &root, ".", &cache).unwrap();
    assert_eq!(settled.fingerprint, observations[0].fingerprint);
    assert!(!capture_with_cache(&fixture.state, &root, ".", &cache).unwrap().enumerated);
}

#[test]
fn directory_path_limits_reject_ambiguous_and_oversized_inputs() {
    let fixture = Fixture::new();
    for path in [" ", "a\n", "a/../b", "../escape", "/root", &"a".repeat(4097)] {
        assert!(target(&fixture.root, path).is_err(), "{path:?}");
    }
    assert_eq!(target(&fixture.root, "a/b").unwrap(), fixture.root.join("a/b"));
}
