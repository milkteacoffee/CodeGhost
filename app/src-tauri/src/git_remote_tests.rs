use super::*;
use std::{fs, sync::Arc, time::Instant};

fn git(path: &Path, args: &[&str]) -> String {
    let output = readonly_git_command(path).args(["-c", "core.hooksPath=", "-c", "commit.gpgsign=false",
        "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "protocol.file.allow=always"])
        .args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().into()
}

fn fixture() -> (tempfile::TempDir, WorkspaceState, PathBuf, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source"); let remote = directory.path().join("remote.git");
    fs::create_dir(&source).unwrap(); fs::create_dir(&remote).unwrap();
    git(&source, &["init", "--template=", "-b", "main"]); git(&remote, &["init", "--bare", "--template=", "-b", "main"]);
    fs::write(source.join(".gitattributes"), "* -text\n").unwrap();
    fs::write(source.join("sample.txt"), "first\n").unwrap();
    git(&source, &["add", "."]); git(&source, &["commit", "-m", "first"]);
    git(&source, &["remote", "add", "origin", remote.to_str().unwrap()]); git(&source, &["push", "-u", "origin", "main"]);
    let state = WorkspaceState::new(directory.path().into());
    (directory, state, source, remote)
}

fn request(path: &str, url: Option<String>) -> RemoteRequest {
    RemoteRequest { repo_path: path.into(), url, workspace_path: None, timeout_secs: Some(5) }
}
fn execute_at(state: &WorkspaceState, request: RemoteRequest, clone: bool) -> GitResult<String> {
    execute(state, &ResourceState::new(), request, clone, &AtomicBool::new(false))
}

#[cfg(windows)]
#[test]
fn sandbox_remote_git_does_not_lease_unrelated_large_sibling() {
    let (directory, state, source, remote) = fixture();
    let unrelated = directory.path().join("unrelated-existing-project");
    fs::create_dir(&unrelated).unwrap();
    for index in 0..30_000 { fs::write(unrelated.join(format!("dependency-{index}")), b"").unwrap(); }
    let clone = directory.path().join("small-download");
    let started = Instant::now();
    let mut input = request(clone.to_str().unwrap(), Some(remote.to_string_lossy().into()));
    input.timeout_secs = Some(2);
    let result = execute_with_sandbox(&state, &ResourceState::new(), input, true, &AtomicBool::new(false), true);
    assert!(result.success, "小仓库克隆不能扫描三万个无关文件：elapsed={:?}, error={:?}", started.elapsed(), result.error);
    assert_eq!(fs::read_to_string(clone.join("sample.txt")).unwrap(), "first\n");
    fs::write(source.join("sample.txt"), "scoped update\n").unwrap();
    git(&source, &["commit", "-am", "scoped update"]); git(&source, &["push"]);
    let mut input = request(clone.to_str().unwrap(), None); input.timeout_secs = Some(2);
    let result = execute_with_sandbox(&state, &ResourceState::new(), input, false, &AtomicBool::new(false), true);
    assert!(result.success, "小仓库拉取不能扫描无关同级项目：{:?}", result.error);
    assert_eq!(git(&clone, &["rev-parse", "HEAD"]), git(&source, &["rev-parse", "HEAD"]));
    assert_eq!(fs::read_dir(unrelated).unwrap().count(), 30_000);
}

#[cfg(windows)]
#[test]
fn sandbox_pull_supports_authorized_linked_worktree_and_rejects_external_metadata() {
    let (directory, state, source, remote) = fixture();
    let clone = directory.path().join("main-checkout"); let linked = directory.path().join("linked-checkout");
    assert!(execute_at(&state, request(clone.to_str().unwrap(), Some(remote.to_string_lossy().into())), true).success);
    git(&clone, &["worktree", "add", "--track", "-b", "linked", linked.to_str().unwrap(), "origin/main"]);
    let resolved = fs::canonicalize(directory.path()).unwrap();
    assert_eq!(sandbox_write_root(&state, None, &clone, false).unwrap(), fs::canonicalize(&clone).unwrap());
    assert_eq!(sandbox_write_root(&state, None, &linked, false).unwrap(), resolved);
    let narrow = WorkspaceState::new(linked.clone());
    assert!(sandbox_write_root(&narrow, None, &linked, false).is_err(), "共享元数据不能扩大任务授权");
    fs::write(source.join("sample.txt"), "worktree update\n").unwrap();
    git(&source, &["commit", "-am", "worktree update"]); git(&source, &["push"]);
    let result = execute_with_sandbox(&state, &ResourceState::new(), request(linked.to_str().unwrap(), None), false,
        &AtomicBool::new(false), true);
    assert!(result.success, "授权内linked worktree应可快进拉取：{:?}", result.error);
    assert_eq!(fs::read_to_string(linked.join("sample.txt")).unwrap(), "worktree update\n");
}

#[cfg(windows)]
#[test]
fn sandbox_clone_and_fast_forward_use_real_git_and_keep_scope_and_file_protections() {
    let (directory, state, source, remote) = fixture();
    let outside = tempfile::tempdir().unwrap();
    let download = |input, clone| execute_with_sandbox(&state, &ResourceState::new(), input, clone, &AtomicBool::new(false), true);
    let clone = directory.path().join("受限 clone project");
    let result = download(request(clone.to_str().unwrap(), Some(remote.to_string_lossy().into())), true);
    assert!(result.success, "sandbox clone: {:?}", result.error);
    assert_eq!(fs::read_to_string(clone.join("sample.txt")).unwrap(), "first\n");
    fs::write(source.join("sample.txt"), "sandbox update\n").unwrap();
    git(&source, &["commit", "-am", "sandbox update"]); git(&source, &["push"]);
    let result = download(request(clone.to_str().unwrap(), None), false);
    assert!(result.success, "sandbox pull: {:?}", result.error);
    assert_eq!(git(&clone, &["rev-parse", "HEAD"]), git(&source, &["rev-parse", "HEAD"]));
    fs::write(clone.join("untracked.txt"), "preserve\n").unwrap();
    assert!(download(request(clone.to_str().unwrap(), None), false).error.unwrap().contains("未跟踪"));
    assert!(!download(request(clone.to_str().unwrap(), Some(remote.to_string_lossy().into())), true).success);
    assert_eq!(fs::read_to_string(clone.join("untracked.txt")).unwrap(), "preserve\n");
    let escape = outside.path().join("escape");
    assert!(!download(request(escape.to_str().unwrap(), Some(remote.to_string_lossy().into())), true).success);
    assert!(!escape.exists());
    let readonly = state.for_execution(Some(crate::execution_mode::ExecutionMode::Plan));
    assert!(!execute_with_sandbox(&readonly, &ResourceState::new(), request("readonly", Some(remote.to_string_lossy().into())),
        true, &AtomicBool::new(false), true).success);
    assert!(!directory.path().join("readonly").exists());
}

#[cfg(windows)]
#[test]
fn sandbox_https_reaches_network_and_cancel_timeout_do_not_fall_back() {
    for cancel in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("https://127.0.0.1:{}/repo.git", listener.local_addr().unwrap().port());
        let stopped = Arc::new(AtomicBool::new(false)); let flag = stopped.clone();
        let observed = Arc::new(AtomicBool::new(false)); let saw = observed.clone();
        let worker = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Ok((connection, _)) = listener.accept() {
                    saw.store(true, Ordering::Release);
                    if cancel { flag.store(true, Ordering::Release); }
                    std::thread::sleep(Duration::from_secs(3)); drop(connection); return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        let state = WorkspaceState::new(directory.path().into());
        let mut input = request("partial", Some(url)); input.timeout_secs = Some(2);
        let started = Instant::now();
        let result = execute_with_sandbox(&state, &ResourceState::new(), input, true, &stopped, true);
        worker.join().unwrap();
        assert!(observed.load(Ordering::Acquire), "受限Git没有到达网络: {:?}", result.error);
        assert!(!result.success); assert!(started.elapsed() < Duration::from_secs(8));
        let error = result.error.unwrap();
        assert!(error.contains(if cancel { "停止" } else { "超过" }), "{error}");
    }
}

#[cfg(windows)]
#[test]
fn structured_sandbox_preserves_arguments_environment_and_denies_outside_writes() {
    let directory = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(directory.path().into());
    let marker = outside.path().join("forbidden.txt");
    let mut command = crate::process_command::background_command("cmd.exe");
    command.current_dir(directory.path()).env("CODEGHOST_GIT_TEST_VALUE", "structured-value")
        .args(["/D", "/C", &format!("echo %CODEGHOST_GIT_TEST_VALUE%>inside.txt & echo outside>\"{}\"", marker.display())]);
    let result = crate::terminal::run_prepared_sandboxed_command(&state, &ResourceState::new(), &command,
        Duration::from_secs(10), crate::terminal::PreparedSandboxScope { workspace_path: None, write_root: directory.path() },
        &AtomicBool::new(false)).unwrap();
    assert!(result.sandboxed); assert!(!result.success);
    assert!(fs::read_to_string(directory.path().join("inside.txt")).unwrap().contains("structured-value"));
    assert!(!marker.exists());
    assert!(crate::terminal::run_prepared_sandboxed_command(&state, &ResourceState::new(), &command,
        Duration::from_secs(10), crate::terminal::PreparedSandboxScope { workspace_path: None, write_root: outside.path() },
        &AtomicBool::new(false)).is_err(), "结构化写范围也必须重新核验任务授权");
    let revoked = state.for_execution(Some(crate::execution_mode::ExecutionMode::Authorized { key: [0; 32], read_only: false }));
    assert!(crate::terminal::run_prepared_sandboxed_command(&revoked, &ResourceState::new(), &command,
        Duration::from_secs(10), crate::terminal::PreparedSandboxScope { workspace_path: None, write_root: directory.path() },
        &AtomicBool::new(false)).is_err());
}

#[test]
fn clone_and_pull_real_bare_remote_then_reject_dirty_and_diverged_worktree() {
    let (directory, state, source, remote) = fixture();
    let result = execute_at(&state, request("cloned project", Some(remote.to_string_lossy().into())), true);
    assert!(result.success, "{:?}", result.error);
    let clone = directory.path().join("cloned project");
    assert_eq!(fs::read_to_string(clone.join("sample.txt")).unwrap(), "first\n");
    fs::write(source.join("sample.txt"), "second\n").unwrap(); git(&source, &["commit", "-am", "second"]); git(&source, &["push"]);
    let result = execute_at(&state, request(clone.to_str().unwrap(), None), false);
    assert!(result.success, "{:?}", result.error);
    assert_eq!(git(&clone, &["rev-parse", "HEAD"]), git(&source, &["rev-parse", "HEAD"]));
    fs::write(clone.join("untracked.txt"), "preserve").unwrap();
    assert!(execute_at(&state, request(clone.to_str().unwrap(), None), false).error.unwrap().contains("未跟踪"));
    fs::remove_file(clone.join("untracked.txt")).unwrap();
    fs::write(clone.join("sample.txt"), "local\n").unwrap(); git(&clone, &["commit", "-am", "local"]);
    let before = git(&clone, &["rev-parse", "HEAD"]);
    fs::write(source.join("sample.txt"), "remote\n").unwrap(); git(&source, &["commit", "-am", "remote"]); git(&source, &["push"]);
    assert!(!execute_at(&state, request(clone.to_str().unwrap(), None), false).success);
    assert_eq!(git(&clone, &["rev-parse", "HEAD"]), before);
    assert_eq!(fs::read_to_string(clone.join("sample.txt")).unwrap(), "local\n");
    assert!(!clone.join(".git/MERGE_HEAD").exists());
}

#[test]
fn clone_rejects_existing_targets_path_escapes_invalid_urls_and_readonly() {
    let (directory, state, source, remote) = fixture();
    let url = remote.to_string_lossy().into_owned();
    for target in [source.to_str().unwrap(), "../escape", "missing/child"] {
        assert!(!execute_at(&state, request(target, Some(url.clone())), true).success);
    }
    let readonly = state.for_execution(Some(crate::execution_mode::ExecutionMode::Plan));
    assert!(!execute_at(&readonly, request("readonly", Some(url)), true).success);
    assert!(!directory.path().join("readonly").exists());
    for url in ["", "-upload-pack=evil", "ext::command", "http://host/repo", "https://token@host/repo", "https://host/r?token=secret",
        "ssh://user:password@host/repo", "https://host/repo\n", "file:///outside"] {
        assert!(!execute_at(&state, request("invalid", Some(url.into())), true).success, "{url}");
    }
    for url in ["https://example.invalid/repo.git", "ssh://git@example.invalid/repo", "git@example.invalid:owner/repo.git"] {
        assert_eq!(validate_url(&state, None, url), Ok(false));
    }
    assert!(execute_at(&state, request("missing-url", None), true).error.unwrap().contains("仓库地址"));
    let mut invalid = request("timeout", Some("https://host/repo".into())); invalid.timeout_secs = Some(0);
    assert!(!execute_at(&state, invalid, true).success);
    assert!(execute_at(&state, request("not-repo", None), false).error.is_some());
}

#[test]
fn pull_without_upstream_and_url_rewrites_cannot_escape_scope() {
    let (directory, state, source, _) = fixture();
    git(&source, &["branch", "--unset-upstream"]);
    assert!(execute_at(&state, request(source.to_str().unwrap(), None), false).error.unwrap().contains("上游"));
    git(directory.path(), &["config", "--file", source.join(".git/config").to_str().unwrap(), "url.ext::echo.insteadOf", "https://fixture.invalid/"]);
    // 克隆以父目录配置展开地址；仓库配置替换由拉取入口检查。
    git(&source, &["remote", "set-url", "origin", "https://fixture.invalid/repo"]);
    git(&source, &["branch", "--set-upstream-to=origin/main"]);
    assert!(!execute_at(&state, request(source.to_str().unwrap(), None), false).success);
}

#[test]
fn stalled_https_clone_obeys_timeout_and_cancel_without_deleting_partial_target() {
    for cancel in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("https://127.0.0.1:{}/repo.git", listener.local_addr().unwrap().port());
        let stopped = Arc::new(AtomicBool::new(false)); let flag = stopped.clone();
        let stop = std::thread::spawn(move || { if cancel { std::thread::sleep(Duration::from_millis(250)); flag.store(true, Ordering::Release); } });
        let state = WorkspaceState::new(directory.path().into());
        let mut input = request("partial", Some(url)); input.timeout_secs = Some(1);
        let started = Instant::now(); let result = execute(&state, &ResourceState::new(), input, true, &stopped);
        stop.join().unwrap();
        assert!(!result.success); assert!(started.elapsed() < Duration::from_secs(5));
        let error = result.error.unwrap();
        assert!(error.contains(if cancel { "停止" } else { "超过" }), "{error}");
        // Git 可能主动删除自己的空仓库；平台不进行递归清理。
        assert!(!directory.path().join("unexpected").exists());
        drop(listener);
    }
    let directory = tempfile::tempdir().unwrap(); let state = WorkspaceState::new(directory.path().into());
    assert!(!execute(&state, &ResourceState::new(), request("early", Some("https://host/r".into())), true, &AtomicBool::new(true)).success);
    assert!(!directory.path().join("early").exists());
}
