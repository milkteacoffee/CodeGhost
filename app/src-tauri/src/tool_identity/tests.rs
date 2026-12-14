use super::*;

fn fixture() -> (tempfile::TempDir, WorkspaceState, IndexState) {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("source.ts"), "export const alpha = 1;\n").unwrap();
    let initialized = crate::git_tools::readonly_git_command(directory.path())
        .args(["-c", "init.defaultBranch=main", "-c", "init.templateDir=", "init", "--quiet"]).output().unwrap();
    assert!(initialized.status.success(), "{:?}", initialized);
    let workspace = WorkspaceState::new(directory.path().to_path_buf());
    (directory, workspace, IndexState::default())
}

fn observe(directory: &tempfile::TempDir, workspace: &WorkspaceState, index: &IndexState, kind: &str) -> IdentityObservation {
    capture(workspace, index, IdentityRequest { workspace_path: directory.path().to_string_lossy().into_owned(),
        kind: kind.into(), repo_path: None }).unwrap()
}

#[cfg(windows)]
fn stable_git(directory: &tempfile::TempDir, workspace: &WorkspaceState, index: &IndexState) -> IdentityObservation {
    let mut last = observe(directory, workspace, index, "git");
    for _attempt in 0..3 {
        if last.mode == "lease" { return last; }
        assert!(last.fingerprint.is_none());
        assert!(last.fallback_reason.is_some());
        last = observe(directory, workspace, index, "git");
    }
    assert_eq!(last.mode, "lease", "{:?}", last);
    last
}

#[cfg(windows)]
#[test]
fn read_lease_breaks_without_acknowledgment_for_namespace_metadata_and_same_size_writes() {
    use std::io::Write;
    let (directory, _, _) = fixture();
    let file = directory.path().join("source.ts");
    let folder_lease = ReadLease::acquire(directory.path()).unwrap();
    let file_lease = ReadLease::acquire(&file).unwrap();
    assert!(file_lease.valid());
    assert!(folder_lease.valid());
    let modified = fs::metadata(&file).unwrap().modified().unwrap();
    fs::write(&file, "export const bravo = 2;\n").unwrap();
    fs::File::options().write(true).open(&file).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    assert!(!file_lease.valid());
    let replacement = ReadLease::acquire(directory.path()).unwrap();
    fs::create_dir(directory.path().join("new-directory")).unwrap();
    assert!(!replacement.valid());
    let live = ReadLease::acquire(&file).unwrap();
    let mut writer = fs::File::options().write(true).open(&file).unwrap();
    writer.write_all(b"actual").unwrap();
    writer.flush().unwrap();
    assert!(!live.valid());
    if let Ok(lease) = ReadLease::acquire(&file) {
        writer.write_all(b"another actual write").unwrap(); writer.flush().unwrap();
        assert!(!lease.valid());
    }
}

#[test]
fn identity_rejects_unknown_kinds_unauthorized_roots_and_index_repo_arguments() {
    let (directory, workspace, index) = fixture();
    for request in [IdentityRequest { workspace_path: directory.path().to_string_lossy().into_owned(), kind: "write".into(), repo_path: None },
        IdentityRequest { workspace_path: directory.path().to_string_lossy().into_owned(), kind: "index".into(), repo_path: Some(".".into()) },
        IdentityRequest { workspace_path: directory.path().parent().unwrap().to_string_lossy().into_owned(), kind: "git".into(), repo_path: None }] {
        assert!(capture(&workspace, &index, request).is_err());
    }
}

#[cfg(windows)]
#[test]
fn stable_workspace_identity_avoids_reenumeration_and_same_mtime_changes_invalidate() {
    let (directory, workspace, index) = fixture();
    let initialized = crate::git_tools::readonly_git_command(directory.path()).args(["-c", "init.templateDir=", "init", "--quiet"]).output().unwrap();
    assert!(initialized.status.success());
    let first = observe(&directory, &workspace, &index, "git");
    assert_eq!(first.mode, "lease", "{:?}", first.fallback_reason);
    let second = observe(&directory, &workspace, &index, "git");
    assert_eq!(first.fingerprint, second.fingerprint);
    assert!(!second.enumerated);
    let file = directory.path().join("source.ts");
    let modified = fs::metadata(&file).unwrap().modified().unwrap();
    fs::write(&file, "export const bravo = 2;\n").unwrap();
    fs::File::options().write(true).open(&file).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    let changed = observe(&directory, &workspace, &index, "git");
    assert_ne!(first.fingerprint, changed.fingerprint);
    assert!(changed.enumerated);
    println!("EVIDENCE reliable identity: unchanged second probe enumerated=false; same-size restored-mtime external write invalidated");
}

#[cfg(windows)]
#[test]
fn directory_lease_reuses_fingerprint_without_another_enumeration() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("source.ts"), "export const alpha = 1;\n").unwrap();
    let workspace = WorkspaceState::new(directory.path().to_path_buf());
    let root = directory.path().to_string_lossy();
    let first = serde_json::to_value(crate::directory_snapshot::capture_in_workspace(&workspace, &root, ".").unwrap()).unwrap();
    let second = serde_json::to_value(crate::directory_snapshot::capture_in_workspace(&workspace, &root, ".").unwrap()).unwrap();
    assert_eq!(first["identityMode"], "lease", "{first}");
    assert_eq!(second["enumerated"], false);
    assert_eq!(first["fingerprint"], second["fingerprint"]);
    fs::write(directory.path().join("new.ts"), "new content").unwrap();
    let third = serde_json::to_value(crate::directory_snapshot::capture_in_workspace(&workspace, &root, ".").unwrap()).unwrap();
    assert_eq!(third["enumerated"], true);
    assert_ne!(first["fingerprint"], third["fingerprint"]);
}

#[cfg(windows)]
#[test]
fn missing_dependency_rearms_unrelated_changes_and_tracks_new_ancestors() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("workspace");
    fs::create_dir(&root).unwrap();
    let path = directory.path().join("config/git/ignore");
    let mut identity = Identity { root: root.clone(), root_identity: task_safety::root_identity(&root).unwrap(),
        kind: "index".into(), environment: environment(), anchors: Vec::new(), leases: Vec::new(), watched_paths: Vec::new(), missing: Vec::new(),
        token: 100, lease_revision: 0, at: Instant::now() };
    identity.add(&root).unwrap(); identity.external(&path).unwrap();
    assert!(identity.valid());
    fs::create_dir(directory.path().join("unrelated")).unwrap();
    assert!(identity.refresh()); assert_eq!(identity.token, 100); assert_ne!(identity.lease_revision, 0);
    let revision = identity.lease_revision;
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    assert!(identity.refresh()); assert_ne!(identity.lease_revision, revision);
    fs::write(&path, "*.ts\n").unwrap();
    assert!(!identity.refresh());
}

#[cfg(windows)]
#[test]
fn leases_release_before_directory_deletion_and_ancestor_rename_complete() {
    let fixture = tempfile::tempdir().unwrap();
    for attempt in 0..8 {
        let root = fixture.path().join(format!("workspace-{attempt}"));
        let child = root.join("child"); fs::create_dir_all(&child).unwrap();
        let file = child.join("source.ts"); fs::write(&file, "content").unwrap();
        let leases = [ReadLease::acquire(&root).unwrap(), ReadLease::acquire(&child).unwrap(), ReadLease::acquire(&file).unwrap()];
        fs::remove_file(&file).unwrap(); fs::remove_dir(&child).unwrap();
        fs::create_dir(&child).unwrap();
        let moved = root.with_file_name(format!("moved-{attempt}")); fs::rename(&root, &moved).unwrap();
        assert!(leases.iter().all(|lease| !lease.valid()));
        fs::remove_dir(moved.join("child")).unwrap(); fs::remove_dir(&moved).unwrap();
    }
    assert!(ReadLease::acquire(&fixture.path().join("missing")).is_err());
}

#[cfg(windows)]
#[test]
fn git_identity_observes_real_commits_branch_switches_and_attributes_fallback() {
    let (directory, workspace, index) = fixture();
    let git = |arguments: &[&str]| {
        let result = crate::git_tools::readonly_git_command(directory.path()).args(["-c", "init.templateDir=", "-c", "commit.gpgsign=false",
            "-c", "core.hooksPath=disabled-hooks", "-c", "core.attributesfile=disabled-attributes"]).args(arguments).output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    };
    git(&["init", "--quiet"]); git(&["config", "user.name", "Synthetic cache fixture"]);
    git(&["config", "user.email", "cache-fixture@example.invalid"]);
    let before = observe(&directory, &workspace, &index, "git"); assert_eq!(before.mode, "lease");
    git(&["add", "source.ts"]); git(&["commit", "--quiet", "-m", "fixture"]);
    let immediate = observe(&directory, &workspace, &index, "git");
    assert_ne!(before.fingerprint, immediate.fingerprint);
    let committed = stable_git(&directory, &workspace, &index);
    assert_ne!(before.fingerprint, committed.fingerprint);
    git(&["checkout", "--quiet", "-b", "fixture-branch"]);
    let switched = observe(&directory, &workspace, &index, "git"); assert_ne!(committed.fingerprint, switched.fingerprint);
    fs::write(directory.path().join(".gitattributes"), "*.ts filter=external\n").unwrap();
    let unsupported = observe(&directory, &workspace, &index, "git");
    assert_eq!(unsupported.mode, "live"); assert!(unsupported.fallback_reason.unwrap().contains("过滤"));
}

#[cfg(windows)]
#[test]
fn read_lease_releases_broken_handles_without_blocking_external_rename() {
    let (directory, _, _) = fixture();
    for (from, to) in [(directory.path().join("source.ts"), directory.path().join("renamed.ts")),
        (directory.path().join(".git"), directory.path().join("metadata-renamed"))] {
        let lease = ReadLease::acquire(&from).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || { sender.send(fs::rename(from, to)).unwrap(); });
        let renamed = receiver.recv_timeout(Duration::from_secs(3));
        drop(lease);
        worker.join().unwrap();
        assert!(renamed.is_ok(), "断裂租约没有及时释放重命名句柄");
        renamed.unwrap().unwrap();
    }
}

#[cfg(windows)]
#[test]
fn git_identity_invalidates_for_external_stage_commit_checkout_and_rejects_subdirectories() {
    let (directory, workspace, index) = fixture();
    let run = |args: &[&str]| {
        let output = crate::git_tools::readonly_git_command(directory.path())
            .args(["-c", "user.name=Fixture", "-c", "user.email=fixture@codeghost.local",
                "-c", "commit.gpgsign=false", "-c", "core.hooksPath=disabled-hooks",
                "-c", "core.attributesfile=disabled-attributes"]).env("GIT_ATTR_NOSYSTEM", "1")
            .args(args).output().unwrap();
        assert!(output.status.success(), "{:?}: {:?}", args, output);
    };
    let mut prior = observe(&directory, &workspace, &index, "git");
    assert_eq!(prior.mode, "lease", "{:?}", prior);
    for args in [vec!["add", "source.ts"], vec!["commit", "--quiet", "-m", "fixture initial"],
        vec!["branch", "fixture-next"], vec!["checkout", "--quiet", "fixture-next"]] {
        run(&args);
        let immediate = observe(&directory, &workspace, &index, "git");
        assert_ne!(prior.fingerprint, immediate.fingerprint, "{:?}: {:?}", args, immediate);
        let current = stable_git(&directory, &workspace, &index);
        assert_ne!(prior.fingerprint, current.fingerprint, "{:?}", args);
        let stable = observe(&directory, &workspace, &index, "git");
        assert_eq!(current.fingerprint, stable.fingerprint);
        assert!(!stable.enumerated);
        prior = current;
    }
    fs::create_dir(directory.path().join("nested")).unwrap();
    let nested = capture(&workspace, &index, IdentityRequest {
        workspace_path: directory.path().to_string_lossy().into_owned(), kind: "git".into(), repo_path: Some("nested".into()),
    }).unwrap();
    assert_eq!(nested.mode, "live");
    assert!(!nested.enumerated);
    assert!(nested.fingerprint.is_none());
    assert!(nested.fallback_reason.unwrap().contains("祖先仓库"));
}

#[test]
fn command_state_wrappers_recheck_workspace_authority_and_current_index() {
    use tauri::Manager;
    let (directory, workspace, index) = fixture();
    let root = directory.path().to_string_lossy().into_owned();
    let app = tauri::test::mock_builder().manage(workspace).manage(index)
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let snapshot = crate::directory_snapshot::capture_directory_snapshot(app.state(), root.clone(), ".".into()).unwrap();
    assert_eq!(serde_json::to_value(snapshot).unwrap()["entries"], 2);
    let observed = capture_tool_identity(app.state(), app.state(), IdentityRequest {
        workspace_path: root.clone(), kind: "git".into(), repo_path: None }).unwrap();
    assert_eq!(observed.mode, "lease", "{observed:?}");
    let workspace = app.state::<WorkspaceState>();
    workspace.revoke_root(&directory.path().canonicalize().unwrap()).unwrap();
    assert!(capture_tool_identity(app.state(), app.state(), IdentityRequest { workspace_path: root.clone(), kind: "git".into(), repo_path: None }).is_err());
    assert!(crate::directory_snapshot::capture_directory_snapshot(app.state(), root, ".".into()).is_err());
}

#[test]
fn unsupported_git_dependencies_and_index_failures_never_produce_cached_identity() {
    let (directory, workspace, index) = fixture();
    let run = |args: &[&str]| {
        let output = crate::git_tools::readonly_git_command(directory.path()).args(args).output().unwrap();
        assert!(output.status.success());
    };
    run(&["config", "include.path", "missing-include"]);
    let included = observe(&directory, &workspace, &index, "git");
    assert_eq!(included.mode, "live"); assert_eq!(included.dependency_commands, 5);
    assert!(included.fallback_reason.unwrap().contains("包含"));
    run(&["config", "--unset", "include.path"]);
    fs::write(directory.path().join(".git/commondir"), "external\n").unwrap();
    let external = observe(&directory, &workspace, &index, "git");
    assert_eq!(external.mode, "live"); assert!(external.fingerprint.is_none());
    fs::remove_file(directory.path().join(".git/commondir")).unwrap();
    run(&["config", "core.attributesfile", "external-attributes"]);
    assert_eq!(observe(&directory, &workspace, &index, "git").mode, "live");
    run(&["config", "--unset", "core.attributesfile"]);
    fs::write(directory.path().join(".gitattributes"), vec![b'x'; 65537]).unwrap();
    assert_eq!(observe(&directory, &workspace, &index, "git").mode, "live");
    fs::remove_file(directory.path().join(".gitattributes")).unwrap();
    index.refresh(directory.path()).unwrap();
    index.fail_watcher_for_test(directory.path());
    let observed = capture(&workspace, &index, IdentityRequest { workspace_path: directory.path().to_string_lossy().into_owned(),
        kind: "index".into(), repo_path: None });
    assert!(observed.is_err() || observed.as_ref().is_ok_and(|value| value.mode == "live"));
    assert!(dependency_identity(directory.path()).is_ok());
    assert!(dependency_identity(&directory.path().join("missing")).is_err());
    assert!(git_output(directory.path(), &["invalid-cache-fixture-command"]).is_err());
}
