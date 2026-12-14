use super::*;
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use tauri::ipc::InvokeResponse;
use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
use tauri::{Webview, WebviewWindow, WebviewWindowBuilder};

#[tauri::command]
fn responsiveness_marker() -> &'static str {
    "responsive"
}

fn application(root: &Path) -> (tauri::App<MockRuntime>, WebviewWindow<MockRuntime>) {
    let app = mock_builder()
        .manage(WorkspaceState::new(root.to_path_buf()))
        .manage(ResourceState::default())
        .invoke_handler(tauri::generate_handler![
            detect_toolchains,
            discover_project_checks,
            discover_project_check_report,
            responsiveness_marker,
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    (app, window)
}

fn dispatch(window: &WebviewWindow<MockRuntime>, command: &str, body: Value)
    -> (Duration, Receiver<InvokeResponse>)
{
    let request = tauri::webview::InvokeRequest {
        cmd: command.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    };
    let (sender, receiver) = mpsc::channel();
    let webview: &Webview<MockRuntime> = window.as_ref();
    let started = Instant::now();
    webview.clone().on_message(request, Box::new(move |_, _, response, _, _| {
        let _ = sender.send(response);
    }));
    (started.elapsed(), receiver)
}

fn response(receiver: Receiver<InvokeResponse>) -> Result<Value, Value> {
    match receiver.recv_timeout(Duration::from_secs(150)).expect("原生探测必须有界返回") {
        InvokeResponse::Ok(body) => Ok(body.deserialize().unwrap()),
        InvokeResponse::Err(error) => Err(error.0),
    }
}

#[test]
fn empty_check_report_exposes_discovery_completeness() {
    let root = tempfile::tempdir().unwrap();
    let (_app, window) = application(root.path());
    let (_, pending) = dispatch(&window, "discover_project_check_report", json!({}));
    let report = response(pending).unwrap();
    assert_eq!(report["complete"], true);
    assert_eq!(report["omitted_checks"], 0);
    assert_eq!(report["checks"], json!([]));
}

#[test]
fn toolchain_ipc_dispatch_does_not_block_window_messages() {
    let root = tempfile::tempdir().unwrap();
    let (_app, window) = application(root.path());
    let (elapsed, pending) = dispatch(&window, "detect_toolchains", json!({}));
    let (_, marker) = dispatch(&window, "responsiveness_marker", json!({}));
    assert_eq!(response(marker).unwrap(), "responsive");
    let toolchains = response(pending).unwrap();
    assert_eq!(toolchains.as_array().unwrap().len(), 20);
    println!("detect_toolchains IPC dispatch: {elapsed:?}");
    assert!(elapsed < Duration::from_millis(250), "版本探测不得占用窗口消息线程：{elapsed:?}");
}

#[test]
fn background_discovery_preserves_workspace_authorization_and_result_shapes() {
    let root = tempfile::tempdir().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let (_app, window) = application(root.path());
    for command in ["discover_project_checks", "discover_project_check_report"] {
        let (elapsed, pending) = dispatch(&window, command, json!({}));
        let value = response(pending).unwrap();
        assert!(elapsed < Duration::from_millis(250), "目录与能力探测不得占用窗口线程");
        if command == "discover_project_checks" {
            assert!(value.as_array().unwrap().is_empty());
        } else {
            assert!(value["checks"].as_array().unwrap().is_empty());
            assert!(value["unavailable"].as_array().unwrap().is_empty());
        }
        let (_, denied) = dispatch(&window, command, json!({"workspacePath":foreign.path()}));
        assert!(response(denied).is_err(), "后台执行不能扩大工作区授权");
    }
}

#[test]
fn generated_desktop_context_contains_a_visible_window_icon() {
    let context: tauri::Context<MockRuntime> = tauri::generate_context!(test = true);
    let icon = context.default_window_icon().expect("桌面窗口必须包含内嵌品牌图标");
    assert!(icon.width() >= 32 && icon.height() >= 32);
    assert_eq!(icon.rgba().len(), (icon.width() * icon.height() * 4) as usize);
    assert!(icon.rgba().chunks_exact(4).any(|pixel| pixel[3] > 0 && pixel[2] > pixel[0]));
}
