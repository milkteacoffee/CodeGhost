use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY}, WebviewWindow, WebviewWindowBuilder};

fn invoke(window: &WebviewWindow<MockRuntime>, command: &str, body: Value) -> Result<Value, Value> {
    let window = window.clone();
    let command = command.to_string();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let result = get_ipc_response(&window, tauri::webview::InvokeRequest {
            cmd: command, callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(), invoke_key: INVOKE_KEY.into(),
        }).map(|body| body.deserialize().unwrap());
        let _ = sender.send(result);
    });
    receiver.recv_timeout(Duration::from_secs(20)).expect("后台服务IPC必须有界返回")
}

#[test]
fn process_service_ipc_starts_checks_modified_project_and_stops_real_server() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    std::fs::write(root.join("server.cjs"), r#"const http=require('node:http'),fs=require('node:fs');
        const server=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end(fs.readFileSync('payload.txt','utf8'));});
        server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));
        setTimeout(()=>process.exit(99),30000);"#).unwrap();
    std::fs::write(root.join("payload.txt"), "version-one").unwrap();
    let app = mock_builder().manage(crate::workspace::WorkspaceState::new(root.clone()))
        .manage(crate::processes::ProcessState::default()).manage(crate::system_resources::ResourceState::new())
        .manage(crate::command_cancellation::CommandState::default())
        .manage(crate::command_sandbox::CommandSandboxState::default())
        .invoke_handler(tauri::generate_handler![crate::process_intent::prepare_process_action, crate::processes::start_process, crate::processes::process_status,
            crate::processes::stop_process, crate::process_service::check_process_service, crate::fs_tools::write_file])
        .build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "service-ipc", Default::default()).build().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let mut input = json!({"cmd":"node","args":["server.cjs"],"cwd":root,"workspacePath":root});
    assert!(invoke(&window, "start_process", input.clone()).is_err());
    let mut action = input.clone();
    action["kind"] = json!("start");
    action["cwd"] = json!(foreign.path());
    assert!(invoke(&window, "prepare_process_action", json!({"action":action})).is_err());
    action["cwd"] = json!(root);
    input["actionTicket"] = invoke(&window, "prepare_process_action", json!({"action":action})).unwrap();
    let started = invoke(&window, "start_process", input.clone()).unwrap();
    assert!(invoke(&window, "start_process", input).is_err());
    assert_eq!(started["running"], true);
    let deadline = Instant::now();
    let address = loop {
        let status = invoke(&window, "process_status", json!({"processId":started["id"]})).unwrap();
        assert_eq!(status["running"], true);
        if let Some(address) = status["stdout"].as_str().unwrap().lines().find(|line| line.starts_with("http://127.0.0.1:")) { break address.to_string(); }
        assert!(deadline.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(20));
    };
    let request = json!({"processId":started["id"],"pid":started["pid"],"url":address,"requestId":"service-ipc-check"});
    let checked = invoke(&window, "check_process_service", request.clone()).unwrap();
    assert_eq!(checked["ready"], true); assert_eq!(checked["body_preview"], "version-one");
    let written = invoke(&window, "write_file", json!({"path":"payload.txt","content":"version-two","workspacePath":root})).unwrap();
    assert_eq!(written["success"], true);
    let checked = invoke(&window, "check_process_service", request.clone()).unwrap();
    assert_eq!(checked["ready"], true); assert_eq!(checked["body_preview"], "version-two");
    let stopped = invoke(&window, "stop_process", json!({"processId":started["id"]})).unwrap();
    assert_eq!(stopped["running"], false);
    assert!(invoke(&window, "check_process_service", request).is_err());
}
