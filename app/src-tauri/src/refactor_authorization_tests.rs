use super::*;
use crate::refactor_git;
use std::fs;

#[test]
fn critical_semantic_rejection_has_a_native_completion_receipt() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    let error = invoke(&workspace, &state, operation(&root, "critical-rejected", json!({
        "operation":"complete_isolation_integration", "id":"missing-isolation"}))).unwrap_err();
    assert!(error.starts_with(COMPLETED_ERROR));
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn stopped_runtime_only_allows_discarding_existing_isolation() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    for arguments in [vec!["init", "-q"], vec!["config", "user.name", "取消测试"],
        vec!["config", "user.email", "test@localhost.invalid"]] { refactor_git::checked(&root, &arguments, None).unwrap(); }
    fs::write(root.join("a.ts"), "original").unwrap();
    refactor_git::checked(&root, &["add", "."], None).unwrap();
    refactor_git::checked(&root, &["commit", "-qm", "测试基线"], None).unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    let isolation = invoke(&workspace, &state, operation(&root, "begin", json!({
        "operation":"begin_isolation", "task_id":"cancel", "paths":["a.ts"]}))).unwrap();
    let path = PathBuf::from(isolation["path"].as_str().unwrap());
    fs::write(path.join("a.ts"), "must not merge").unwrap();
    state.stop().unwrap();
    assert!(invoke(&workspace, &state, operation(&root, "merge", json!({
        "operation":"finish_isolation", "id":isolation["id"], "commit":true}))).is_err());
    assert!(invoke(&workspace, &state, operation(&root, "new", json!({
        "operation":"begin_isolation", "task_id":"new", "paths":["a.ts"]}))).is_err());
    let discarded = invoke(&workspace, &state, operation(&root, "discard", json!({
        "operation":"finish_isolation", "id":isolation["id"], "commit":false}))).unwrap();
    assert_eq!(discarded["status"], "discarded");
    assert_eq!(discarded["cleaned"], true);
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "original");
    assert!(!path.exists());
    fs::create_dir(&path).unwrap();
    assert!(workspace.root_for(path.to_str()).is_err());
}

fn operation(root: &Path, id: &str, request: Value) -> AuthorizedOperation {
    AuthorizedOperation { workspace_path: root.to_string_lossy().into_owned(), operation_id: id.into(),
        request: serde_json::from_value(request).unwrap(), on_progress: Box::new(|_| Ok(())) }
}

fn invoke(workspace: &WorkspaceState, state: &RefactorState, request: AuthorizedOperation) -> RefactorResult<Value> {
    tauri::async_runtime::block_on(execute_authorized(workspace, IndexState::default(), state, request))
}

#[test]
fn explicit_workspace_and_authorization_are_required_for_execution_and_cancellation() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    for path in ["", " ", foreign.path().to_str().unwrap()] {
        let mut request = operation(&root, "rejected", json!({"operation":"list_recoveries"}));
        request.workspace_path = path.into();
        assert!(invoke(&workspace, &state, request).is_err());
        assert!(cancel_authorized(&workspace, &state, path, "rejected".into()).is_err());
    }
    assert!(!root.join(".codeghost").exists());
    assert!(!foreign.path().join(".codeghost").exists());
    assert!(invoke(&workspace, &state, operation(&root, "../invalid", json!({"operation":"list_recoveries"}))).is_err());
    let result = invoke(&workspace, &state, operation(&root, "valid", json!({"operation":"list_recoveries"}))).unwrap();
    assert_eq!(result["batches"], json!([]));
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn cancellation_before_dispatch_cannot_create_or_modify_files() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    cancel_authorized(&workspace, &state, root.to_str().unwrap(), "cancel-first".into()).unwrap();
    let request = operation(&root, "cancel-first", json!({"operation":"execute_batch", "plan":{
        "id":"new-batch", "label":"不能写入", "changes":[{"path":"new.ts", "content":"new", "expectedHash":"missing"}]}}));
    assert!(invoke(&workspace, &state, request).unwrap_err().contains("取消"));
    assert!(!root.join("new.ts").exists());
    assert!(!root.join(".codeghost").exists());
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn active_cancellation_flows_through_real_batch_rollback_and_progress() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = Arc::new(RefactorState::default());
    let events = Arc::new(Mutex::new(Vec::new()));
    let mut request = operation(&root, "cancel-running", json!({"operation":"execute_batch", "plan":{
        "id":"cancel-batch", "label":"回退", "changes":[
            {"path":"first.ts", "content":"new", "expectedHash":"missing"},
            {"path":"second.ts", "content":"new", "expectedHash":"missing"}]}}));
    let observed = events.clone();
    let cancellation = state.clone();
    let identity = refactor_fs::workspace_identity(&root).unwrap();
    request.on_progress = Box::new(move |progress| {
        observed.lock().unwrap().push(progress.phase.clone());
        if progress.phase == "applying" && progress.completed == 1 {
            cancellation.request_cancel("cancel-running".into(), identity.clone())?;
        }
        Ok(())
    });
    let report = invoke(&workspace, &state, request).unwrap();
    assert_eq!(report["status"], "rolled_back");
    assert!(!root.join("first.ts").exists() && !root.join("second.ts").exists());
    assert!(events.lock().unwrap().iter().any(|phase| phase == "rolling_back"));
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn observer_failure_keeps_recovery_state_and_allows_a_later_request() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    let mut request = operation(&root, "observer-error", json!({"operation":"execute_batch", "plan":{
        "id":"observer-batch", "label":"失败", "changes":[{"path":"new.ts", "content":"new", "expectedHash":"missing"}]}}));
    request.on_progress = Box::new(|_| Err("观察器失败".into()));
    assert_eq!(invoke(&workspace, &state, request).unwrap()["status"], "rolled_back");
    assert!(state.active.lock().unwrap().is_empty());
    let records = invoke(&workspace, &state, operation(&root, "after-error", json!({"operation":"list_recoveries"}))).unwrap();
    assert_eq!(records["batches"][0]["status"], "rolled_back");
}

#[test]
fn switching_current_workspace_does_not_retarget_a_running_batch() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let workspace = Arc::new(WorkspaceState::new(root.clone()));
    let state = RefactorState::default();
    let mut request = operation(&root, "frozen-root", json!({"operation":"execute_batch", "plan":{
        "id":"frozen-batch", "label":"原工作区", "changes":[{"path":"new.ts", "content":"original workspace", "expectedHash":"missing"}]}}));
    let workspace_switch = workspace.clone();
    let changed_root = foreign.path().to_string_lossy().into_owned();
    request.on_progress = Box::new(move |_| workspace_switch.set_root(&changed_root));
    assert_eq!(invoke(&workspace, &state, request).unwrap()["status"], "committed");
    assert_eq!(fs::read_to_string(root.join("new.ts")).unwrap(), "original workspace");
    assert!(!foreign.path().join("new.ts").exists());
    assert_eq!(workspace.root().unwrap(), foreign.path().canonicalize().unwrap());
}

#[test]
fn isolation_authorization_is_revoked_after_finish_or_confirmed_cleanup() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().join("workspace");
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    for arguments in [vec!["init", "-q"], vec!["config", "user.name", "授权测试"],
        vec!["config", "user.email", "test@localhost.invalid"]] { refactor_git::checked(&root, &arguments, None).unwrap(); }
    fs::write(root.join("a.ts"), b"original").unwrap();
    refactor_git::checked(&root, &["add", "a.ts"], None).unwrap();
    refactor_git::checked(&root, &["commit", "-qm", "合成前像"], None).unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    for cleanup in [false, true] {
        let isolation = invoke(&workspace, &state, operation(&root, "begin", json!({"operation":"begin_isolation", "task_id":"授权", "paths":["a.ts"]}))).unwrap();
        let child = isolation["path"].as_str().unwrap();
        assert!(workspace.root_for(Some(child)).is_ok());
        let request = if cleanup {
            json!({"operation":"cleanup_isolation", "id":isolation["id"], "expected_identity":isolation["pathIdentity"], "confirmed":true})
        } else { json!({"operation":"finish_isolation", "id":isolation["id"], "commit":false}) };
        invoke(&workspace, &state, operation(&root, "finish", request)).unwrap();
        assert!(!Path::new(child).exists());
        fs::create_dir(child).unwrap();
        assert!(workspace.root_for(Some(child)).unwrap_err().contains("未由用户授权"));
        assert!(state.active.lock().unwrap().is_empty());
    }
}

#[test]
fn dropped_finish_caller_still_revokes_completed_isolation_authorization() {
    use std::{future::Future, task::{Context, Waker}, time::Duration};
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    for arguments in [vec!["init", "-q"], vec!["config", "user.name", "授权测试"],
        vec!["config", "user.email", "test@localhost.invalid"]] { refactor_git::checked(&root, &arguments, None).unwrap(); }
    fs::write(root.join("a.ts"), b"original").unwrap();
    refactor_git::checked(&root, &["add", "."], None).unwrap();
    refactor_git::checked(&root, &["commit", "-qm", "initial"], None).unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let state = RefactorState::default();
    let isolation = invoke(&workspace, &state, operation(&root, "begin-detached", json!({
        "operation":"begin_isolation", "task_id":"detached", "paths":["a.ts"]}))).unwrap();
    let path = PathBuf::from(isolation["path"].as_str().unwrap());
    fs::write(path.join("a.ts"), b"changed").unwrap();
    let (started, observed) = std::sync::mpsc::channel();
    let (release, proceed) = std::sync::mpsc::channel();
    let mut request = operation(&root, "finish-detached", json!({
        "operation":"finish_isolation", "id":isolation["id"], "commit":true}));
    request.on_progress = Box::new(move |progress| {
        if progress.phase == "applying" && progress.completed == 0 {
            started.send(()).map_err(|error| format!("测试调用方已退出：{error}"))?;
            proceed.recv_timeout(Duration::from_secs(10)).map_err(|error| format!("测试继续信号未到达：{error}"))?;
        }
        Ok(())
    });
    let mut pending = Box::pin(execute_authorized(&workspace, IndexState::default(), &state, request));
    assert!(pending.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending());
    observed.recv_timeout(Duration::from_secs(10)).unwrap();
    drop(pending);
    release.send(()).unwrap();
    let started = Instant::now();
    while !state.active.lock().unwrap().is_empty() {
        assert!(started.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(fs::read(root.join("a.ts")).unwrap(), b"changed");
    assert!(!path.exists());
    fs::create_dir(&path).unwrap();
    assert!(workspace.root_for(path.to_str()).is_err(), "已完成隔离不能因调用方退出而保留授权");
}
