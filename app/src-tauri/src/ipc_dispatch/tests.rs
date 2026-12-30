use super::*;
use serde_json::{json, Value};
use std::{path::Path, sync::mpsc::{self, Receiver}, time::{Duration, Instant}};
use tauri::{ipc::{InvokeResponse, InvokeBody}, test::{mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY}, Webview, WebviewWindow, WebviewWindowBuilder};

#[test]
fn native_cancelled_queued_write_is_never_executed() {
    let directory = tempfile::tempdir().unwrap();
    let app = mock_builder().manage(crate::workspace::WorkspaceState::new(directory.path().into()))
        .manage(crate::command_cancellation::CommandState::default())
        .invoke_handler(|invoke| dispatch(invoke, tauri::generate_handler![
            crate::fs_tools::write_file, crate::command_cancellation::cancel_command,
        ])).build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let (started, ready) = mpsc::channel();
    let (release, released) = mpsc::channel();
    assert!(queue(Lane::Serial).unwrap().sender.send(Box::new(move || {
        started.send(()).unwrap(); released.recv_timeout(Duration::from_secs(5)).unwrap();
    })).is_ok());
    ready.recv_timeout(Duration::from_secs(5)).unwrap();
    let (_, write) = request(&window, "write_file", json!({"path":"never.txt","content":"must not write", "__codeghostOperationId":"queued-write-fixture"}));
    let (_, cancel) = request(&window, "cancel_command", json!({"commandId":"queued-write-fixture"}));
    assert!(result(cancel).is_ok());
    release.send(()).unwrap();
    assert!(result(write).unwrap_err().as_str().unwrap().contains("cancelled"));
    assert!(!directory.path().join("never.txt").exists());
}


#[tauri::command]
fn git_status(delay_ms: u64) -> &'static str {
    std::thread::sleep(Duration::from_millis(delay_ms));
    "finished"
}

#[tauri::command]
fn responsiveness_marker() -> &'static str { "responsive" }

#[tauri::command]
fn stop_process() -> &'static str { "stopped" }

fn request(window: &WebviewWindow<MockRuntime>, command: &str, body: Value) -> (Duration, Receiver<InvokeResponse>) {
    let (sender, receiver) = mpsc::channel();
    let webview: &Webview<MockRuntime> = window.as_ref();
    let started = Instant::now();
    webview.clone().on_message(tauri::webview::InvokeRequest {
        cmd: command.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(), body: InvokeBody::Json(body),
        headers: Default::default(), invoke_key: INVOKE_KEY.into(),
    }, Box::new(move |_, _, response, _, _| { let _ = sender.send(response); }));
    (started.elapsed(), receiver)
}

fn result(response: Receiver<InvokeResponse>) -> Result<Value, Value> {
    match response.recv_timeout(Duration::from_secs(15)).unwrap() {
        InvokeResponse::Ok(body) => Ok(body.deserialize().unwrap()),
        InvokeResponse::Err(error) => Err(error.0),
    }
}

#[test]
fn native_slow_sync_ipc_does_not_block_window_or_stop_lane() {
    let app = mock_builder().invoke_handler(|invoke| dispatch(invoke,
        tauri::generate_handler![git_status, responsiveness_marker, stop_process]))
        .build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let mut pending = Vec::new();
    let started = Instant::now();
    for _ in 0..12 {
        let (elapsed, response) = request(&window, "git_status", json!({"delayMs":150}));
        assert!(elapsed < Duration::from_millis(100), "同步操作占用消息线程：{elapsed:?}");
        pending.push(response);
    }
    let (_, marker) = request(&window, "responsiveness_marker", json!({}));
    assert_eq!(result(marker).unwrap(), "responsive");
    let (_, stop) = request(&window, "stop_process", json!({}));
    assert_eq!(result(stop).unwrap(), "stopped");
    let responsive = started.elapsed();
    assert!(responsive < Duration::from_millis(150), "停止不得等待普通队列：{responsive:?}");
    for response in pending { assert_eq!(result(response).unwrap(), "finished"); }
    println!("EVIDENCE native IPC:12x150ms blocking jobs; window+stop response={responsive:?}");
}

#[test]
fn native_real_file_and_git_ipc_preserve_contract_and_authorization() {
    let directory = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let app = mock_builder().manage(crate::workspace::WorkspaceState::new(directory.path().into()))
        .invoke_handler(|invoke| dispatch(invoke, tauri::generate_handler![
            crate::file_intent::prepare_file_action, crate::fs_tools::write_file, crate::fs_tools::read_file, crate::fs_tools::list_dir,
            crate::git_tools::git_status, crate::workspace::get_workspace_info,
        ])).build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let mut args=json!({"path":"fixture.txt","content":"真实后台写入"});
    assert!(result(request(&window,"write_file",args.clone()).1).is_err());
    let (_,ticket)=request(&window,"prepare_file_action",json!({"operation":"write_file","parameters":args}));
    args["fileTicket"]=result(ticket).unwrap();
    let (_, write) = request(&window, "write_file", args);
    assert_eq!(result(write).unwrap()["success"], true);
    let (_, read) = request(&window, "read_file", json!({"path":"fixture.txt"}));
    assert_eq!(result(read).unwrap()["data"], "真实后台写入");
    let (_, denied) = request(&window, "read_file", json!({"path":"fixture.txt","workspacePath":outside.path()}));
    assert_eq!(result(denied).unwrap()["success"], false);
    let git = crate::process_command::background_command("git").args(["init", "--quiet"]).current_dir(directory.path()).output().unwrap();
    assert!(git.status.success());
    let (_, status) = request(&window, "git_status", json!({"repoPath":"."}));
    assert_eq!(result(status).unwrap()["success"], true);
    assert_eq!(std::fs::read_to_string(directory.path().join("fixture.txt")).unwrap(), "真实后台写入");
}

#[test]
fn native_project_conventions_ipc_checks_workspace_and_reuses_stamps() {
    let directory = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    std::fs::write(root.join("STYLEGUIDE.md"), "优先复用封装").unwrap();
    let app = mock_builder().manage(crate::workspace::WorkspaceState::new(root.clone()))
        .invoke_handler(|invoke| dispatch(invoke, tauri::generate_handler![
            crate::project_conventions::read_project_conventions,
        ])).build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let read = |args| result(request(&window, "read_project_conventions", args).1);
    let first = read(json!({"workspacePath": root})).unwrap();
    let guide = &first["files"][0];
    assert_eq!(guide["content"], "优先复用封装");
    let previous = json!([{"path": guide["path"], "stamp": guide["stamp"]}]);
    let cached = read(json!({"workspacePath": root, "previous": previous})).unwrap();
    assert_eq!(cached["files"][0]["kind"], "guide");
    assert!(cached["files"][0].get("content").is_none());
    assert!(read(json!({"workspacePath": outside.path().canonicalize().unwrap()})).is_err());
}

#[test]
fn native_queue_is_bounded_serial_and_survives_job_panic() {
    let queue = WorkQueue::new("bounded-test", 1, 1).unwrap();
    let (started, ready) = mpsc::channel();
    let (release, released) = mpsc::channel();
    assert!(queue.sender.try_send(Box::new(move || { started.send(()).unwrap(); released.recv().unwrap(); })).is_ok());
    ready.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(queue.sender.try_send(Box::new(|| panic!("synthetic worker panic"))).is_ok());
    assert!(queue.sender.try_send(Box::new(|| panic!("must not execute"))).is_err());
    release.send(()).unwrap();
    let (done, complete) = mpsc::channel();
    assert!(queue.sender.send(Box::new(move || { done.send(()).unwrap(); })).is_ok());
    complete.recv_timeout(Duration::from_secs(2)).unwrap();
}

#[test]
fn native_registered_sync_commands_have_explicit_dispatch_lanes() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let registered = std::fs::read_to_string(root.join("lib.rs")).unwrap();
    let signature = regex::Regex::new(r"#\[tauri::command[^\]]*\]\s*(?:pub(?:\([^)]*\))?\s+)?fn\s+(\w+)").unwrap();
    let inline = ["notify_task_attention", "cancel_command", "abort_curl_provider_fetch", "command_sandbox_status", "command_sandbox_set_enabled", "cancel_refactor", "cancel_codeghost_update", "codeghost_update_capability"];
    for entry in std::fs::read_dir(root).unwrap().flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|extension| extension != "rs") || path.file_name().unwrap().to_string_lossy().contains("tests") { continue; }
        let text = std::fs::read_to_string(&path).unwrap();
        for capture in signature.captures_iter(&text) {
            let name = &capture[1];
            if registered.contains(name) { assert!(lane(name).is_some() || inline.contains(&name), "同步IPC缺少线程分类：{}::{name}", path.display()); }
        }
    }
    assert_eq!(lane("unknown_command"), None);
    assert_eq!(lane("cancel_command"), None);
    assert_eq!(lane("write_file"), Some(Lane::Serial));
    assert_eq!(lane("stop_process"), Some(Lane::Control));
    assert_eq!(lane("abort_http_provider_fetch"), Some(Lane::Control));
    assert_eq!(lane("lsp_runtime"), Some(Lane::Concurrent));
}
