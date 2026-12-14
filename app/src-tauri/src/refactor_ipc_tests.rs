use super::*;
use std::{fs, sync::mpsc, time::Duration};
use tauri::{Listener, Manager, WebviewWindow, WebviewWindowBuilder};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};

#[cfg(target_env = "msvc")]
#[link(name = "resource", kind = "static", modifiers = "-bundle")]
unsafe extern "C" {}

fn application(root: &Path) -> (tauri::App<MockRuntime>, WebviewWindow<MockRuntime>) {
    let app = mock_builder()
        .manage(WorkspaceState::new(root.to_path_buf()))
        .manage(IndexState::default())
        .manage(RefactorState::default())
        .invoke_handler(tauri::generate_handler![refactor_operation, cancel_refactor])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    (app, window)
}

fn invoke(window: &WebviewWindow<MockRuntime>, command: &str, body: Value) -> Result<Value, Value> {
    let request = tauri::webview::InvokeRequest {
        cmd: command.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    };
    let window = window.clone();
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let response = get_ipc_response(&window, request)
            .map(|body| body.deserialize::<Value>().unwrap());
        let _ = sender.send(response);
    });
    receiver.recv_timeout(Duration::from_secs(10)).expect("原生 Mock IPC 应在10秒内响应")
}

fn body(root: &Path, operation_id: &str, request: Value) -> Value {
    json!({"workspacePath":root, "operationId":operation_id, "request":request})
}

fn batch() -> Value {
    json!({"operation":"execute_batch", "plan":{
        "id":"ipc-batch", "label":"IPC原生批次", "changes":[
            {"path":"first.ts", "content":"after", "expectedHash":refactor_fs::fingerprint(Some(b"before\r\n"))},
            {"path":"new.ts", "content":"created", "expectedHash":"missing"}
        ]}})
}

#[test]
fn ipc_batch_progress_and_confirmed_rollback_preserve_original_bytes() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    fs::write(root.join("first.ts"), b"before\r\n").unwrap();
    let (app, window) = application(&root);
    let progress = Arc::new(Mutex::new(Vec::<Value>::new()));
    let events = progress.clone();
    app.listen("refactor-progress", move |event| {
        events.lock().unwrap().push(serde_json::from_str(event.payload()).unwrap());
    });
    let report = invoke(&window, "refactor_operation", body(&root, "ipc-run", batch())).unwrap();
    assert_eq!(report["status"], "committed");
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"after");
    assert_eq!(fs::read(root.join("new.ts")).unwrap(), b"created");
    let events = progress.lock().unwrap().clone();
    assert_eq!(events.len(), 4);
    for event in &events {
        assert_eq!(event["workspacePath"], root.to_str().unwrap());
        assert_eq!(event["operationId"], "ipc-run");
    }
    assert_eq!(events[0]["progress"]["phase"], "applying");
    assert_eq!(events.last().unwrap()["progress"]["phase"], "committed");
    let rollback = json!({"operation":"rollback_batch", "id":"ipc-batch", "confirmed":false});
    assert!(invoke(&window, "refactor_operation", body(&root, "not-confirmed", rollback)).is_err());
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"after");
    let rollback = json!({"operation":"rollback_batch", "id":"ipc-batch", "confirmed":true});
    let report = invoke(&window, "refactor_operation", body(&root, "rollback", rollback)).unwrap();
    assert_eq!(report["status"], "rolled_back");
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"before\r\n");
    assert!(!root.join("new.ts").exists());
    assert!(app.state::<RefactorState>().active.lock().unwrap().is_empty());
}

#[test]
fn ipc_cancellation_before_execution_rejects_writes_and_cleans_active_state() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    fs::write(root.join("first.ts"), b"before\r\n").unwrap();
    let (app, window) = application(&root);
    let cancel = json!({"workspacePath":root, "operationId":"cancelled"});
    assert_eq!(invoke(&window, "cancel_refactor", cancel).unwrap(), true);
    let error = invoke(&window, "refactor_operation", body(&root, "cancelled", batch())).unwrap_err();
    assert!(error.as_str().unwrap().contains("取消"));
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"before\r\n");
    assert!(!root.join("new.ts").exists());
    assert!(!root.join(".codeghost").exists());
    assert!(app.state::<RefactorState>().active.lock().unwrap().is_empty());
}

#[test]
fn ipc_cancel_from_progress_rolls_back_a_partially_written_batch() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    fs::write(root.join("first.ts"), b"before\r\n").unwrap();
    let (app, window) = application(&root);
    let cancel_window = window.clone();
    let cancel_root = root.clone();
    let (sender, receiver) = mpsc::channel();
    let listener = app.listen("refactor-progress", move |event| {
        let value: Value = serde_json::from_str(event.payload()).unwrap();
        if value["operationId"] == "cancel-running" && value["progress"]["phase"] == "applying"
            && value["progress"]["completed"] == 1 {
            let bytes = fs::read(cancel_root.join("first.ts")).unwrap();
            let cancel = json!({"workspacePath":cancel_root, "operationId":"cancel-running"});
            let response = invoke(&cancel_window, "cancel_refactor", cancel);
            sender.send((bytes, response)).unwrap();
        }
    });
    let report = invoke(&window, "refactor_operation", body(&root, "cancel-running", batch())).unwrap();
    app.unlisten(listener);
    let (intermediate, cancelled) = receiver.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(intermediate, b"after");
    assert_eq!(cancelled.unwrap(), true);
    assert_eq!(report["status"], "rolled_back");
    assert!(report["error"].as_str().unwrap().contains("取消"));
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"before\r\n");
    assert!(!root.join("new.ts").exists());
    assert!(app.state::<RefactorState>().active.lock().unwrap().is_empty());
}

#[test]
fn ipc_rejects_unauthorized_roots_and_malformed_requests_without_metadata() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let (app, window) = application(&root);
    for path in ["", foreign.path().to_str().unwrap()] {
        let request = json!({"workspacePath":path, "operationId":"unauthorized",
            "request":{"operation":"list_recoveries"}});
        assert!(invoke(&window, "refactor_operation", request).is_err());
        let cancel = json!({"workspacePath":path, "operationId":"unauthorized"});
        assert!(invoke(&window, "cancel_refactor", cancel).is_err());
    }
    for request in [json!({"operation":"unknown"}), json!({"operation":"list_recoveries", "unsafe":true})] {
        assert!(invoke(&window, "refactor_operation", body(&root, "invalid", request)).is_err());
    }
    assert!(invoke(&window, "refactor_operation", json!({"workspacePath":root})).is_err());
    assert!(!root.join(".codeghost").exists());
    assert!(!foreign.path().join(".codeghost").exists());
    assert!(app.state::<RefactorState>().active.lock().unwrap().is_empty());
}

#[test]
fn ipc_cancellation_from_another_authorized_root_cannot_cancel_current_batch() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let foreign_root = foreign.path().canonicalize().unwrap();
    fs::write(root.join("first.ts"), b"before\r\n").unwrap();
    let (app, window) = application(&root);
    app.state::<WorkspaceState>().authorize_root(foreign_root.to_str().unwrap()).unwrap();
    let other_window = WebviewWindowBuilder::new(&app, "other", Default::default()).build().unwrap();
    let (sender, receiver) = mpsc::channel();
    let listener = app.listen("refactor-progress", move |event| {
        let value: Value = serde_json::from_str(event.payload()).unwrap();
        if value["operationId"] == "protected-operation" && value["progress"]["phase"] == "applying"
            && value["progress"]["completed"] == 1 {
            let request = json!({"workspacePath":foreign_root, "operationId":"protected-operation"});
            sender.send(invoke(&other_window, "cancel_refactor", request)).unwrap();
        }
    });
    let response = invoke(&window, "refactor_operation", body(&root, "protected-operation", batch())).unwrap();
    app.unlisten(listener);
    let error = receiver.recv_timeout(Duration::from_secs(2)).unwrap().unwrap_err();
    assert!(error.as_str().unwrap().contains("不属于当前工作区"));
    assert_eq!(response["status"], "committed");
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"after");
    assert_eq!(fs::read(root.join("new.ts")).unwrap(), b"created");
    assert!(!foreign.path().join(".codeghost").exists());
    assert!(app.state::<RefactorState>().active.lock().unwrap().is_empty());
}

#[test]
fn ipc_late_cancel_cannot_relabel_a_committed_batch_as_rolled_back() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    fs::write(root.join("first.ts"), b"before\r\n").unwrap();
    let (app, window) = application(&root);
    let report = invoke(&window, "refactor_operation", body(&root, "finished", batch())).unwrap();
    assert_eq!(report["status"], "committed");
    let cancel = json!({"workspacePath":root, "operationId":"finished"});
    assert_eq!(invoke(&window, "cancel_refactor", cancel).unwrap(), true);
    let request = json!({"operation":"list_recoveries"});
    let recoveries = invoke(&window, "refactor_operation", body(&root, "inspect", request)).unwrap();
    assert_eq!(recoveries["batches"][0]["status"], "committed");
    assert_eq!(fs::read(root.join("first.ts")).unwrap(), b"after");
    assert_eq!(fs::read(root.join("new.ts")).unwrap(), b"created");
    assert!(app.state::<RefactorState>().active.lock().unwrap().is_empty());
}
