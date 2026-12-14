use super::*;

struct Fixture {
    directory: tempfile::TempDir,
    workspace: WorkspaceState,
    index: IndexState,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let initialized = crate::git_tools::readonly_git_command(directory.path())
            .args(["-c", "init.defaultBranch=main", "-c", "init.templateDir=", "init", "--quiet"]).output().unwrap();
        assert!(initialized.status.success());
        fs::write(directory.path().join("source.ts"), "export const original = 1;\n").unwrap();
        let workspace = WorkspaceState::new(directory.path().to_path_buf());
        Self { directory, workspace, index: IndexState::default() }
    }

    fn observe(&self, cache: &Mutex<VecDeque<Identity>>, kind: &str) -> IdentityObservation {
        capture_with_cache(&self.workspace, &self.index, IdentityRequest {
            workspace_path: self.directory.path().to_string_lossy().into_owned(), kind: kind.into(), repo_path: None,
        }, cache).unwrap()
    }
}

#[cfg(windows)]
#[test]
fn poisoned_identity_cache_discards_tokens_rebuilds_and_still_rechecks_authority() {
    let fixture = Fixture::new();
    let cache = Mutex::new(VecDeque::new());
    let first = fixture.observe(&cache, "git");
    assert_eq!(first.mode, "lease", "{first:?}");
    assert!(!fixture.observe(&cache, "git").enumerated);
    let interrupted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _entries = cache.lock().unwrap();
        panic!("isolated identity mutation interrupted");
    }));
    assert!(interrupted.is_err());
    let fresh = fixture.observe(&cache, "git");
    assert!(!cache.is_poisoned());
    assert_eq!(fresh.mode, "lease", "{fresh:?}");
    assert!(fresh.enumerated);
    assert_eq!(fresh.dependency_commands, 5);
    assert_ne!(fresh.fingerprint, first.fingerprint);
    assert_eq!(fresh.fingerprint, fixture.observe(&cache, "git").fingerprint);
    fixture.workspace.revoke_root(&fixture.directory.path().canonicalize().unwrap()).unwrap();
    let result = capture_with_cache(&fixture.workspace, &fixture.index, IdentityRequest {
        workspace_path: fixture.directory.path().to_string_lossy().into_owned(), kind: "git".into(), repo_path: None,
    }, &cache);
    assert!(result.unwrap_err().contains("授权"));
}

#[cfg(windows)]
#[test]
fn expired_or_environment_mismatched_observations_cannot_keep_their_tokens() {
    let fixture = Fixture::new();
    let cache = Mutex::new(VecDeque::new());
    let original = fixture.observe(&cache, "git");
    assert_eq!(original.mode, "lease", "{original:?}");
    cache.lock().unwrap().front_mut().unwrap().at = Instant::now() - Duration::from_secs(301);
    let expired = fixture.observe(&cache, "git");
    assert!(expired.enumerated);
    assert_ne!(expired.fingerprint, original.fingerprint);
    cache.lock().unwrap().front_mut().unwrap().environment = "isolated mismatched environment".into();
    let changed = fixture.observe(&cache, "git");
    assert!(changed.enumerated);
    assert_ne!(changed.fingerprint, expired.fingerprint);
}

#[cfg(windows)]
#[test]
fn workspace_and_aggregate_handle_limits_evict_old_identities_before_reuse() {
    let fixtures: Vec<_> = (0..3).map(|_| Fixture::new()).collect();
    let cache = Mutex::new(VecDeque::new());
    let original = fixtures[0].observe(&cache, "git");
    for fixture in &fixtures[1..] { assert_eq!(fixture.observe(&cache, "git").mode, "lease"); }
    assert_eq!(cache.lock().unwrap().len(), MAX_WORKSPACES);
    let repeated = fixtures[0].observe(&cache, "git");
    assert!(repeated.enumerated);
    assert_ne!(repeated.fingerprint, original.fingerprint);
    for fixture in &fixtures[..2] {
        for entry in 0..1100 { fs::write(fixture.directory.path().join(format!("source-{entry}.ts")), []).unwrap(); }
        let observed = fixture.observe(&cache, "git");
        assert_eq!(observed.mode, "lease", "{observed:?}");
        let entries = cache.lock().unwrap();
        assert!(entries.iter().map(|entry| entry.leases.len() + entry.missing.len()).sum::<usize>() <= MAX_HANDLES);
    }
    assert_eq!(cache.lock().unwrap().len(), 1);
    assert!(!fixtures[1].observe(&cache, "git").enumerated);
}

#[cfg(windows)]
#[test]
fn external_file_sharing_failure_is_visible_and_recovers_after_release() {
    use std::os::windows::fs::OpenOptionsExt;
    let fixture = Fixture::new();
    let path = fixture.directory.path().join("source.ts");
    let original = dependency_identity(&path).unwrap();
    let blocker = fs::File::options().read(true).share_mode(0).open(&path).unwrap();
    assert!(dependency_identity(&path).is_err());
    drop(blocker);
    assert_eq!(dependency_identity(&path).unwrap(), original);
    assert!(dependency_identity(Path::new("relative-file-without-parent")).is_err());
}

#[test]
fn malformed_git_metadata_does_not_cache_success() {
    let fixture = Fixture::new();
    let cache = Mutex::new(VecDeque::new());
    fs::remove_dir_all(fixture.directory.path().join(".git")).unwrap();
    fs::write(fixture.directory.path().join(".git"), "gitdir: missing\n").unwrap();
    let observed = fixture.observe(&cache, "git");
    assert_eq!(observed.mode, "live");
    assert!(observed.fingerprint.is_none());
    assert!(!observed.enumerated);
    assert!(observed.fallback_reason.is_some());
    assert!(cache.lock().unwrap().is_empty());
}

#[cfg(windows)]
#[test]
fn index_identity_revalidates_same_metadata_edits_without_watcher_events() {
    let fixture = Fixture::new();
    fixture.index.refresh(fixture.directory.path()).unwrap();
    fixture.index.with_index(fixture.directory.path(), false, |index| {
        index.silence_watcher_for_test();
        Ok(())
    }).unwrap();
    let cache = Mutex::new(VecDeque::new());
    let first = fixture.observe(&cache, "index");
    assert_eq!(first.mode, "lease", "{first:?}");
    assert!(first.index.as_ref().unwrap()["files"].as_u64().unwrap() >= 1);
    let second = fixture.observe(&cache, "index");
    assert!(!second.enumerated);
    assert_eq!(first.fingerprint, second.fingerprint);
    let path = fixture.directory.path().join("source.ts");
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, "export const modified = 2;\n").unwrap();
    fs::File::options().write(true).open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    let changed = fixture.observe(&cache, "index");
    assert!(changed.enumerated);
    assert_ne!(first.fingerprint, changed.fingerprint);
    let mut settled = changed;
    for _attempt in 0..3 {
        if settled.mode == "lease" { break; }
        assert_eq!(settled.mode, "live");
        assert!(settled.fingerprint.is_none());
        assert!(settled.index.is_none());
        assert!(settled.fallback_reason.as_ref().is_some_and(|reason| reason.contains("身份核对期间发生变化")));
        settled = fixture.observe(&cache, "index");
    }
    assert_eq!(settled.mode, "lease", "{settled:?}");
    assert_ne!(first.fingerprint, settled.fingerprint);
    let status = settled.index.as_ref().unwrap();
    assert!(status["snapshot_revision"].as_u64().unwrap() >= 1);
    assert_eq!(settled.fingerprint, fixture.observe(&cache, "index").fingerprint);
}

#[cfg(windows)]
#[test]
fn missing_dependencies_fail_closed_for_existing_paths_and_replaced_ancestors() {
    let fixture = Fixture::new();
    assert!(MissingDependency::capture(fixture.directory.path()).is_err());
    assert!(MissingDependency::capture(Path::new("")).is_err());
    let parent = fixture.directory.path().join("config");
    fs::create_dir(&parent).unwrap();
    let dependency = MissingDependency::capture(&parent.join("ignore")).unwrap();
    assert!(dependency.valid());
    fs::rename(&parent, fixture.directory.path().join("old-config")).unwrap();
    fs::create_dir(&parent).unwrap();
    assert!(!dependency.valid());
    fs::write(parent.join("ignore"), "*.ts\n").unwrap();
    assert!(MissingDependency::capture(&parent.join("ignore")).is_err());
}
