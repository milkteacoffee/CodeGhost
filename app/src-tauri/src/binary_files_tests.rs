use super::*;
use std::io::Cursor;

struct FailedInput;

impl std::io::Read for FailedInput {
    fn read(&mut self, _buffer: &mut [u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other("测试输入故障"))
    }
}

impl std::io::BufRead for FailedInput {
    fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
        Err(std::io::Error::other("测试输入故障"))
    }
    fn consume(&mut self, _amount: usize) {}
}

struct FailedOutput;

impl Write for FailedOutput {
    fn write(&mut self, _buffer: &[u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other("测试输出故障"))
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

#[test]
fn cli_io_failures_limits_and_non_directory_workspaces_fail_closed() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let args = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    assert!(cli_request(&args, FailedInput).unwrap_err().contains("测试输入故障"));
    assert!(checkpoint_cli_request(&args, FailedInput).unwrap_err().contains("测试输入故障"));
    assert!(cli_request(&args, Cursor::new(vec![b' '; MAX_BASE64_BYTES + 4097])).unwrap_err().contains("过大"));
    assert!(checkpoint_cli_request(&args, Cursor::new(vec![b' '; 1024 * 1024 + 1])).unwrap_err().contains("过大"));
    for invalid in [vec!["--unknown".into(), args[1].clone(), "--allow-write".into()],
        vec!["--workspace".into(), args[1].clone(), "--read-only".into()]] {
        assert!(cli_workspace(&invalid).is_err());
    }
    assert!(cli_workspace(&["--workspace".into(), root.join("missing").to_string_lossy().into_owned(), "--allow-write".into()]).is_err());
    fs::write(root.join("file"), b"unchanged").unwrap();
    assert!(cli_workspace(&["--workspace".into(), root.join("file").to_string_lossy().into_owned(), "--allow-write".into()]).is_err());
    assert_eq!(fs::read(root.join("file")).unwrap(), b"unchanged");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}

#[test]
fn cli_responses_are_structured_and_stdout_failure_is_reported() {
    let mut output = Vec::new();
    assert_eq!(write_cli_response(Ok(serde_json::json!({"bytes":2})), &mut output), 0);
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&output).unwrap(), serde_json::json!({"success":true,"data":{"bytes":2}}));
    output.clear();
    assert_eq!(write_cli_response(Err::<(), _>("明确失败".into()), &mut output), 2);
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&output).unwrap(), serde_json::json!({"success":false,"error":"明确失败"}));
    assert_eq!(write_cli_response(Ok(()), FailedOutput), 2);
}

fn native_cli_process(root: &Path, mode: &str, input: &str) -> serde_json::Value {
    use std::{process::Stdio, time::{Duration, Instant}};
    let mut child = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "binary_files::tests::native_cli_stdio_round_trips", "--nocapture", "--test-threads=1"])
        .env("CODEGHOST_TEST_CLI_MODE", mode).env("CODEGHOST_TEST_CLI_ROOT", root)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if child.try_wait().unwrap().is_some() { break; }
        if Instant::now() >= deadline { let _ = child.kill(); let _ = child.wait(); panic!("原生CLI测试超过15秒"); }
        std::thread::sleep(Duration::from_millis(10));
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let stdout = String::from_utf8(output.stdout).unwrap();
    stdout.lines().find_map(|line| line.find('{').and_then(|offset| serde_json::from_str(&line[offset..]).ok()))
        .expect("子进程应返回结构化原生CLI响应")
}

#[test]
fn native_cli_stdio_round_trips() {
    if let Ok(mode) = std::env::var("CODEGHOST_TEST_CLI_MODE") {
        let root = std::env::var("CODEGHOST_TEST_CLI_ROOT").unwrap();
        let mut args = vec!["--workspace".into(), root, "--allow-write".into()];
        let code = match mode.as_str() {
            "binary" => run_cli(&args),
            "checkpoint" => run_checkpoint_cli(&args),
            "video" => { args.pop(); crate::video_attachments::run_cli(&args) }
            _ => panic!("未知测试入口"),
        };
        assert!(code == 0 || code == 2);
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let created = native_cli_process(&root, "binary", "{\"path\":\"old.bin\",\"content_base64\":\"AP8=\"}\n");
    assert_eq!(created["success"], true);
    assert_eq!(created["data"]["bytes"], 2);
    let checkpoint = native_cli_process(&root, "checkpoint", "{\"operation\":\"create\",\"run_id\":\"stdio\",\"paths\":[\"old.bin\",\"new.bin\"]}\n");
    assert_eq!(checkpoint["data"]["fileCount"], 2);
    fs::write(root.join("old.bin"), [1]).unwrap();
    fs::write(root.join("new.bin"), [2]).unwrap();
    assert_eq!(native_cli_process(&root, "checkpoint", "{\"operation\":\"list\"}\n")["data"].as_array().unwrap().len(), 1);
    let restored = native_cli_process(&root, "checkpoint", "{\"operation\":\"restore\",\"run_id\":\"stdio\"}\n");
    assert_eq!(restored["success"], true);
    assert_eq!(fs::read(root.join("old.bin")).unwrap(), [0, 255]);
    assert!(!root.join("new.bin").exists());
    for mode in ["binary", "checkpoint", "video"] {
        assert_eq!(native_cli_process(&root, mode, "{}\n")["success"], false);
    }
}

#[test]
fn writes_exact_binary_bytes_and_fingerprint_without_payload_in_report() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let bytes = b"\x89PNG\r\n\x1a\n\0\xffbinary";
    let report = write_binary(&workspace, None, "assets/中文.png", &STANDARD.encode(bytes)).unwrap();
    assert_eq!(fs::read(root.join("assets/中文.png")).unwrap(), bytes);
    assert_eq!(report.bytes, bytes.len());
    assert_eq!(report.path, "assets/中文.png");
    assert_eq!(report.sha256, format!("{:x}", Sha256::digest(bytes)));
    assert_eq!(report.fingerprint, format!("sha256:{}", report.sha256));
    assert!(!serde_json::to_string(&report).unwrap().contains(&STANDARD.encode(bytes)));
    assert_eq!(fs::read_dir(root.join("assets")).unwrap().count(), 1);
}

#[test]
fn create_only_never_overwrites_existing_binary() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let report = write_binary_with_policy(&workspace, None, "new.png", "AP8=", true).unwrap();
    assert_eq!(report.bytes, 2);
    assert!(write_binary_with_policy(&workspace, None, "new.png", "AAAA", true).is_err());
    assert_eq!(fs::read(directory.path().join("new.png")).unwrap(), [0, 255]);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn invalid_base64_never_creates_directories_or_overwrites_existing_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    fs::write(root.join("existing.bin"), b"original").unwrap();
    for invalid in ["not-valid-base64!!!", "Zm8", "AA=A", "Zh==", "data:image/png;base64,AAAA", "AA==\n"] {
        assert!(write_binary(&workspace, None, "nested/fail.bin", invalid).is_err());
        assert!(write_binary(&workspace, None, "existing.bin", invalid).is_err());
        assert!(!root.join("nested").exists());
        assert_eq!(fs::read(root.join("existing.bin")).unwrap(), b"original");
    }
}

#[test]
fn workspace_escapes_and_directory_targets_are_rejected() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let foreign = tempfile::tempdir().unwrap();
    for path in ["../escape.bin", ".", "", "assets/../../escape.bin"] {
        assert!(write_binary(&workspace, None, path, "AA==").is_err(), "{path}");
    }
    let outside = foreign.path().join("escape.bin");
    assert!(write_binary(&workspace, None, outside.to_str().unwrap(), "AA==").is_err());
    assert!(write_binary(&workspace, Some(foreign.path().to_str().unwrap()), "escape.bin", "AA==").is_err());
    assert!(!outside.exists());
    assert!(fs::read_dir(&root).unwrap().next().is_none());
}

#[test]
fn exact_32mib_boundary_succeeds_and_one_extra_byte_is_rejected() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let mut bytes = vec![0xa5; MAX_BINARY_WRITE_BYTES];
    let report = write_binary(&workspace, None, "limit.bin", &STANDARD.encode(&bytes)).unwrap();
    assert_eq!(report.bytes, MAX_BINARY_WRITE_BYTES);
    assert_eq!(fs::read(root.join("limit.bin")).unwrap(), bytes);
    bytes.push(0xff);
    assert!(write_binary(&workspace, None, "limit.bin", &STANDARD.encode(&bytes)).unwrap_err().contains("32MiB"));
    bytes.push(0xff);
    assert!(write_binary(&workspace, None, "big/new.bin", &STANDARD.encode(bytes)).is_err());
    assert!(!root.join("big").exists());
    assert_eq!(fs::metadata(root.join("limit.bin")).unwrap().len(), MAX_BINARY_WRITE_BYTES as u64);
}

#[test]
fn empty_file_and_atomic_replacement_have_exact_sizes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    assert_eq!(write_binary(&workspace, None, "a.bin", "AAAA").unwrap().bytes, 3);
    assert_eq!(write_binary(&workspace, None, "a.bin", "").unwrap().bytes, 0);
    assert_eq!(fs::read(root.join("a.bin")).unwrap(), b"");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}

#[test]
fn cli_requires_explicit_authorization_and_valid_request_shape() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let args = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    for invalid in [vec![], args[..2].to_vec(), vec!["--workspace".into(), ".".into(), "--allow-write".into()]] {
        assert!(cli_request(&invalid, Cursor::new(b"{}")).is_err());
    }
    for request in [r#"{}"#, r#"{"path":"a.bin","content_base64":"AA==","extra":true}"#] {
        assert!(cli_request(&args, Cursor::new(request)).is_err());
    }
    assert!(!root.join("a.bin").exists());
    let report = cli_request(&args, Cursor::new(r#"{"path":"a.bin","content_base64":"AP8="}"#)).unwrap();
    assert_eq!(report.bytes, 2);
    assert_eq!(fs::read(root.join("a.bin")).unwrap(), [0, 255]);
}

#[cfg(windows)]
#[test]
fn locked_target_keeps_original_and_cleans_temporary_file() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let workspace = WorkspaceState::new(root.clone());
    let path = root.join("locked.bin");
    fs::write(&path, b"original").unwrap();
    let held = fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).open(&path).unwrap();
    assert!(write_binary(&workspace, None, "locked.bin", "AP8=").is_err());
    drop(held);
    assert_eq!(fs::read(path).unwrap(), b"original");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}

#[test]
fn checkpoint_cli_reuses_native_binary_snapshots_and_rejects_invalid_requests() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let args = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    fs::write(root.join("old.bin"), [0, 255, 128]).unwrap();
    for request in ["{}", r#"{"operation":"unknown"}"#, r#"{"operation":"list","extra":true}"#, r#"{"operation":"create","run_id":"../bad","paths":["old.bin"]}"#] {
        assert!(checkpoint_cli_request(&args, Cursor::new(request)).is_err(), "{request}");
    }
    assert!(checkpoint_cli_request(&args[..2], Cursor::new(r#"{"operation":"list"}"#)).is_err());
    let report = checkpoint_cli_request(&args, Cursor::new(r#"{"operation":"create","run_id":"binary-cli","paths":["old.bin","new.bin"]}"#)).unwrap();
    assert_eq!(report["fileCount"], 2);
    fs::write(root.join("old.bin"), [12]).unwrap();
    fs::write(root.join("new.bin"), [5]).unwrap();
    let list = checkpoint_cli_request(&args, Cursor::new(r#"{"operation":"list"}"#)).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    let restored = checkpoint_cli_request(&args, Cursor::new(r#"{"operation":"restore","run_id":"binary-cli"}"#)).unwrap();
    assert_eq!(restored["restored"], serde_json::json!(["old.bin"]));
    assert_eq!(restored["removed"], serde_json::json!(["new.bin"]));
    assert_eq!(fs::read(root.join("old.bin")).unwrap(), [0, 255, 128]);
    assert!(!root.join("new.bin").exists());
}

#[test]
fn ipc_binary_failures_never_return_a_success_or_modify_original_bytes() {
    use tauri::{test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY}, WebviewWindowBuilder};
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("existing.bin"), b"original").unwrap();
    let app = mock_builder().manage(WorkspaceState::new(root.clone()))
        .invoke_handler(tauri::generate_handler![crate::fs_tools::write_binary_file])
        .build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "binary-failure", Default::default()).build().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    for body in [
        serde_json::json!({"path":"existing.bin","contentBase64":"AAAA","createOnly":true}),
        serde_json::json!({"path":"new/failure.bin","contentBase64":"not-base64"}),
        serde_json::json!({"path":"../escape.bin","contentBase64":"AAAA"}),
        serde_json::json!({"path":"foreign.bin","contentBase64":"AAAA","workspacePath":foreign.path()}),
    ] {
        let window = window.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let result = get_ipc_response(&window, tauri::webview::InvokeRequest {
                cmd: "write_binary_file".into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(), invoke_key: INVOKE_KEY.into(),
            });
            let _ = sender.send(result.unwrap().deserialize::<serde_json::Value>().unwrap());
        });
        let result = receiver.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert_eq!(result["success"], false);
        assert!(result["data"].is_null());
        assert!(!result["error"].as_str().unwrap().is_empty());
        assert_eq!(fs::read(root.join("existing.bin")).unwrap(), b"original");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert!(fs::read_dir(foreign.path()).unwrap().next().is_none());
    }
}

#[cfg(windows)]
#[test]
fn binary_replacement_respects_sharing_locks_and_removes_its_temporary_file() {
    use std::os::windows::fs::OpenOptionsExt;
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("locked.bin");
    let workspace = WorkspaceState::new(root.clone());
    fs::write(&path, b"original").unwrap();
    let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    let outcome = write_binary(&workspace, None, "locked.bin", "AAAA");
    drop(lock);
    assert!(outcome.unwrap_err().contains("提交失败"));
    assert_eq!(fs::read(path).unwrap(), b"original");
    assert_eq!(fs::read_dir(root).unwrap().count(), 1);
}

#[test]
fn ipc_checkpoint_restores_small_original_after_large_binary_write_and_removes_new_file() {
    use tauri::{test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY}, WebviewWindowBuilder};
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("old.bin"), b"\0\xfforiginal").unwrap();
    let app = mock_builder().manage(WorkspaceState::new(root.clone()))
        .invoke_handler(tauri::generate_handler![crate::fs_tools::write_binary_file,
            crate::checkpoint::create_checkpoint, crate::checkpoint::restore_checkpoint])
        .build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "binary", Default::default()).build().unwrap();
    let invoke = |command: &str, body: serde_json::Value| {
        get_ipc_response(&window, tauri::webview::InvokeRequest {
            cmd: command.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(), invoke_key: INVOKE_KEY.into(),
        }).unwrap().deserialize::<serde_json::Value>().unwrap()
    };
    let checkpoint = serde_json::json!({"workspacePath":root,"runId":"binary-test","paths":["old.bin","new.bin"]});
    assert_eq!(invoke("create_checkpoint", checkpoint)["fileCount"], 2);
    let content = STANDARD.encode(vec![0xa5; 9 * 1024 * 1024]);
    for path in ["old.bin", "new.bin"] {
        let result = invoke("write_binary_file", serde_json::json!({"workspacePath":root,"path":path,"contentBase64":content}));
        assert_eq!(result["success"], true, "{result}");
    }
    let report = invoke("restore_checkpoint", serde_json::json!({"workspacePath":root,"runId":"binary-test"}));
    assert_eq!(report["restored"], serde_json::json!(["old.bin"]));
    assert_eq!(report["removed"], serde_json::json!(["new.bin"]));
    assert_eq!(fs::read(root.join("old.bin")).unwrap(), b"\0\xfforiginal");
    assert!(!root.join("new.bin").exists());
}

fn assert_binary_change_report(report: &BinaryWriteReport, target: &Path, bytes: &[u8], changed: Option<bool>) {
    assert_eq!(report.changed, changed);
    assert_eq!(report.bytes, bytes.len());
    assert_eq!(report.sha256, format!("{:x}", Sha256::digest(bytes)));
    assert_eq!(report.fingerprint, format!("sha256:{}", report.sha256));
    assert_eq!(fs::read(target).unwrap(), bytes);
    let json = serde_json::to_value(report).unwrap();
    match changed {
        Some(expected) => assert_eq!(json.get("changed"), Some(&serde_json::json!(expected))),
        None => assert!(json.get("changed").is_none(), "{json}"),
    }
}

#[test]
fn content_change_binary_new_file_reports_true_and_exact_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let bytes = b"\0\xff\x80\r\nbinary";
    let report = write_binary(&workspace, None, "nested/中文.bin", &STANDARD.encode(bytes)).unwrap();
    assert_binary_change_report(&report, &directory.path().join("nested/中文.bin"), bytes, Some(true));
    assert_eq!(report.path, "nested/中文.bin");
    assert_eq!(fs::read_dir(directory.path().join("nested")).unwrap().count(), 1);
}

#[test]
fn content_change_binary_identical_bytes_report_false() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("same.bin");
    let bytes = b"\0\xff\x80same\r\n";
    fs::write(&path, bytes).unwrap();
    let report = write_binary(&workspace, None, "same.bin", &STANDARD.encode(bytes)).unwrap();
    assert_binary_change_report(&report, &path, bytes, Some(false));
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn content_change_binary_same_length_and_resized_overwrites_report_true() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("changed.bin");
    for (before, after) in [
        (&b"\0\xff\x80"[..], &b"\0\xfe\x80"[..]),
        (&b"longer\0\xff"[..], &b"\0\xff"[..]),
        (&b"\0\xff"[..], &b"longer\0\xff"[..]),
    ] {
        fs::write(&path, before).unwrap();
        let report = write_binary(&workspace, None, "changed.bin", &STANDARD.encode(after)).unwrap();
        assert_binary_change_report(&report, &path, after, Some(true));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}

#[test]
fn content_change_binary_zero_bytes_creation_rewrite_and_truncation_are_distinct() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("empty.bin");
    for (bytes, changed) in [
        (&b""[..], true), (&b""[..], false), (&b"\0\xff"[..], true),
        (&b""[..], true), (&b""[..], false),
    ] {
        let report = write_binary(&workspace, None, "empty.bin", &STANDARD.encode(bytes)).unwrap();
        assert_binary_change_report(&report, &path, bytes, Some(changed));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}

#[test]
fn content_change_binary_above_8mib_identical_and_late_changes_are_observed() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("large.bin");
    let mut bytes = vec![0xa5; 8 * 1024 * 1024 + 1];
    assert!(bytes.len() < MAX_BINARY_WRITE_BYTES);
    fs::write(&path, &bytes).unwrap();
    let same = write_binary(&workspace, None, "large.bin", &STANDARD.encode(&bytes)).unwrap();
    assert_binary_change_report(&same, &path, &bytes, Some(false));
    *bytes.last_mut().unwrap() ^= 1;
    let changed = write_binary(&workspace, None, "large.bin", &STANDARD.encode(&bytes)).unwrap();
    assert_binary_change_report(&changed, &path, &bytes, Some(true));
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn content_change_binary_32mib_boundary_succeeds_and_overflow_preserves_original() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("limit.bin");
    assert_eq!(MAX_BINARY_WRITE_BYTES, 32 * 1024 * 1024);
    let mut bytes = vec![0xa5; MAX_BINARY_WRITE_BYTES];
    let encoded = STANDARD.encode(&bytes);
    let created = write_binary(&workspace, None, "limit.bin", &encoded).unwrap();
    assert_binary_change_report(&created, &path, &bytes, Some(true));
    let same = write_binary(&workspace, None, "limit.bin", &encoded).unwrap();
    assert_binary_change_report(&same, &path, &bytes, Some(false));
    drop(encoded);
    bytes.push(0xff);
    let error = write_binary(&workspace, None, "limit.bin", &STANDARD.encode(&bytes)).unwrap_err();
    assert!(error.contains("32MiB"));
    bytes.pop();
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn content_change_binary_create_only_identical_target_is_still_an_error() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("create.bin");
    let created = write_binary_with_policy(&workspace, None, "create.bin", "AP8=", true).unwrap();
    assert_binary_change_report(&created, &path, &[0, 255], Some(true));
    assert!(write_binary_with_policy(&workspace, None, "create.bin", "AP8=", true).is_err());
    assert_eq!(fs::read(&path).unwrap(), [0, 255]);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn content_change_binary_workspace_result_serializes_changed_inside_report() {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("wrapped.bin");
    for (encoded, bytes, changed) in [("AP8=", &[0u8, 255][..], true),
        ("AP8=", &[0u8, 255][..], false), ("AP4=", &[0u8, 254][..], true)] {
        let result = crate::fs_tools::write_binary_file_in_workspace(
            &workspace, "wrapped.bin".into(), encoded.into(), None, None,
        );
        assert!(result.success, "{:?}", result.error);
        assert!(result.error.is_none());
        assert_binary_change_report(result.data.as_ref().unwrap(), &path, bytes, Some(changed));
        let json = serde_json::to_value(&result).unwrap();
        assert_eq!(json["data"]["changed"], changed);
    }
    let failed = crate::fs_tools::write_binary_file_in_workspace(
        &workspace, "wrapped.bin".into(), "not-base64".into(), None, None,
    );
    assert!(!failed.success);
    assert!(failed.data.is_none());
    assert!(failed.error.is_some());
    assert_eq!(failed.changed, None);
    let json = serde_json::to_value(&failed).unwrap();
    assert!(json.get("changed").is_none(), "{json}");
    assert_eq!(fs::read(path).unwrap(), [0, 254]);
}

#[cfg(windows)]
#[test]
fn content_change_binary_unknown_observation_never_reports_unchanged() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_WRITE};
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("unobserved.bin");
    let bytes = b"\0\xffsame";
    fs::write(&path, bytes).unwrap();
    // Read observation is denied; Windows may also refuse replacement of this open target.
    let held = fs::OpenOptions::new().read(true)
        .share_mode(FILE_SHARE_WRITE | FILE_SHARE_DELETE).open(&path).unwrap();
    assert_eq!(crate::fs_tools::file_change::content_changed(&path, bytes), None);
    let result = crate::fs_tools::write_binary_file_in_workspace(
        &workspace, "unobserved.bin".into(), STANDARD.encode(bytes), None, None,
    );
    drop(held);
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(result.changed, None);
    assert!(json.get("changed").is_none(), "{json}");
    if result.success {
        assert!(result.error.is_none());
        assert_binary_change_report(result.data.as_ref().unwrap(), &path, bytes, None);
    } else {
        assert!(result.data.is_none());
        assert!(result.error.as_ref().unwrap().contains("提交失败"));
        assert!(json["data"].is_null(), "{json}");
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[cfg(windows)]
#[test]
fn content_change_binary_locked_commit_failure_preserves_bytes_and_cleans_temporary() {
    use std::os::windows::fs::OpenOptionsExt;
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    let path = directory.path().join("locked.bin");
    fs::write(&path, [0, 255]).unwrap();
    let held = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    assert_eq!(crate::fs_tools::file_change::content_changed(&path, &[0, 255]), None);
    let result = crate::fs_tools::write_binary_file_in_workspace(
        &workspace, "locked.bin".into(), "AP8=".into(), None, None,
    );
    drop(held);
    assert!(!result.success);
    assert!(result.data.is_none());
    assert!(result.error.as_ref().unwrap().contains("提交失败"));
    assert_eq!(result.changed, None);
    let json = serde_json::to_value(&result).unwrap();
    assert!(json.get("changed").is_none(), "{json}");
    assert_eq!(fs::read(path).unwrap(), [0, 255]);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}
