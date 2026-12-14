use crate::{indexer::IndexState, refactor::{self, RefactorRequest}, refactor_fs, refactor_git};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path, process::{Command, Stdio}, time::{Duration, Instant}};

fn dispatch(root: &Path, request: Value) -> Result<Value, String> {
    refactor::execute(root, &IndexState::default(), serde_json::from_value(request).unwrap(), &mut |_| Ok(()))
}

#[test]
fn batch_dispatch_preserves_bytes_and_requires_rollback_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("a.ts"), b"export const original = 1;\r\n").unwrap();
    let report = dispatch(&root, json!({"operation":"batch_replace", "label":"命令测试", "edits":[
        {"path":"a.ts", "old_text":"original", "new_text":"renamed"}]})).unwrap();
    assert_eq!(report["status"], "committed");
    assert!(dispatch(&root, json!({"operation":"rollback_batch", "id":report["id"], "confirmed":false})).is_err());
    assert!(fs::read_to_string(root.join("a.ts")).unwrap().contains("renamed"));
    assert_eq!(dispatch(&root, json!({"operation":"rollback_batch", "id":report["id"], "confirmed":true})).unwrap()["status"], "rolled_back");
    assert_eq!(fs::read(root.join("a.ts")).unwrap(), b"export const original = 1;\r\n");
    let recovery = dispatch(&root, json!({"operation":"list_recoveries"})).unwrap();
    assert_eq!(recovery["batches"].as_array().unwrap().len(), 1);
    assert_eq!(recovery["isolations"], json!([]));
}

#[test]
fn rename_dispatch_requires_matching_preview_and_syntactic_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("a.ts"), "export const original = 1;\n").unwrap();
    let request = json!({"old_name":"original", "new_name":"renamed", "fallback_reason":"未配置LSP"});
    let preview = dispatch(&root, json!({"operation":"rename_preview", "request":request})).unwrap();
    assert_eq!(preview["confidence"], "syntactic");
    assert_eq!(preview["fallbackReason"], "未配置LSP");
    let warning = preview["note"].as_str().unwrap();
    assert!(warning.contains("可能混入同名不同作用域"));
    assert!(warning.contains("allow_syntactic显式确认"));
    assert_eq!(dispatch(&root, json!({"operation":"rename_targets", "preview_id":preview["id"]})).unwrap(), json!(["a.ts"]));
    assert!(dispatch(&root, json!({"operation":"apply_rename", "preview_id":preview["id"], "request":request})).is_err());
    let result = dispatch(&root, json!({"operation":"apply_rename", "preview_id":preview["id"], "request":request, "allow_syntactic":true})).unwrap();
    assert_eq!(result["status"], "committed");
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "export const renamed = 1;\n");
}

#[test]
fn textual_rename_dispatch_requires_its_own_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let original = "local original = 1\nprint(original)\n-- original\n";
    fs::write(root.join("main.lua"), original).unwrap();
    let request = json!({"old_name":"original", "new_name":"renamed", "include_comments":true});
    let preview = dispatch(&root, json!({"operation":"rename_preview", "request":request})).unwrap();
    assert_eq!(preview["confidence"], "textual");
    assert_eq!(preview["locations"].as_array().unwrap().len(), 3);
    assert!(preview["note"].as_str().unwrap().contains("allow_textual显式确认"));
    assert_eq!(fs::read_to_string(root.join("main.lua")).unwrap(), original);
    assert!(dispatch(&root, json!({"operation":"apply_rename", "preview_id":preview["id"], "request":request,
        "allow_syntactic":true})).unwrap_err().contains("allow_textual"));
    assert!(dispatch(&root, json!({"operation":"apply_rename", "preview_id":preview["id"], "request":request,
        "allow_textual":false})).unwrap_err().contains("allow_textual"));
    assert_eq!(fs::read_to_string(root.join("main.lua")).unwrap(), original);
    let result = dispatch(&root, json!({"operation":"apply_rename", "preview_id":preview["id"], "request":request,
        "allow_textual":true})).unwrap();
    assert_eq!(result["status"], "committed");
    assert_eq!(fs::read_to_string(root.join("main.lua")).unwrap(),
        "local renamed = 1\nprint(renamed)\n-- renamed\n");
}

#[test]
fn isolation_dispatch_checks_confirmation_and_identity_before_cleanup() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    for arguments in [vec!["init", "-q"], vec!["config", "user.name", "命令测试"],
        vec!["config", "user.email", "test@localhost.invalid"]] {
        refactor_git::checked(&root, &arguments, None).unwrap();
    }
    fs::write(root.join("a.ts"), "original").unwrap();
    refactor_git::checked(&root, &["add", "a.ts"], None).unwrap();
    refactor_git::checked(&root, &["commit", "-qm", "合成基线"], None).unwrap();
    let isolation = dispatch(&root, json!({"operation":"begin_isolation", "task_id":"命令", "paths":["a.ts"]})).unwrap();
    let candidate = Path::new(isolation["path"].as_str().unwrap());
    fs::write(candidate.join("a.ts"), "must not merge").unwrap();
    assert!(dispatch(&root, json!({"operation":"cleanup_isolation", "id":isolation["id"],
        "expected_identity":isolation["pathIdentity"], "confirmed":false})).is_err());
    assert!(dispatch(&root, json!({"operation":"cleanup_isolation", "id":isolation["id"],
        "expected_identity":"wrong", "confirmed":true})).is_err());
    assert!(candidate.exists());
    assert_eq!(dispatch(&root, json!({"operation":"cleanup_isolation", "id":isolation["id"],
        "expected_identity":isolation["pathIdentity"], "confirmed":true})).unwrap()["status"], "cleaned");
    assert!(!candidate.exists());
    let next = dispatch(&root, json!({"operation":"begin_isolation", "task_id":"取消", "paths":["a.ts"]})).unwrap();
    assert_eq!(dispatch(&root, json!({"operation":"finish_isolation", "id":next["id"], "commit":false})).unwrap()["status"], "discarded");
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "original");
}

#[test]
fn execute_batch_observer_failure_rolls_back_and_rejects_headless_commands() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let request: RefactorRequest = serde_json::from_value(json!({"operation":"execute_batch", "plan":{
        "id":"cancelled-batch", "label":"取消", "changes":[
            {"path":"a.ts", "content":"new", "expectedHash":refactor_fs::fingerprint(None)}]}})).unwrap();
    let report = refactor::execute(&root, &IndexState::default(), request, &mut |_| Err("取消".into())).unwrap();
    assert_eq!(report["status"], "rolled_back");
    assert!(!root.join("a.ts").exists());
    for request in [json!({"operation":"run_command", "cmd":"node"}),
        json!({"operation":"acquire_lease", "read_only":true, "owner_pid":std::process::id()}),
        json!({"operation":"release_lease", "lease_id":"lease", "owner_pid":std::process::id()})] {
        assert!(dispatch(&root, request).unwrap_err().contains("headless"));
    }
    assert!(dispatch(Path::new("relative"), json!({"operation":"list_recoveries"})).is_err());
    assert!(serde_json::from_value::<RefactorRequest>(json!({"operation":"list_recoveries", "unsafe":true})).is_err());
}

#[test]
#[ignore = "由cli_dispatch通过独立子进程驱动，不是独立验收项"]
fn cli_probe() {
    let arguments: Vec<String> = serde_json::from_str(&std::env::var("CODEGHOST_REFACTOR_PROBE_ARGS").unwrap()).unwrap();
    let expected: i32 = std::env::var("CODEGHOST_REFACTOR_PROBE_STATUS").unwrap().parse().unwrap();
    assert_eq!(refactor::run_cli(&arguments), expected);
}

fn cli_request(arguments: &[String], input: &[u8], expected: i32) -> Value {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["refactor_command_tests::cli_probe", "--exact", "--ignored", "--nocapture"])
        .env("CODEGHOST_REFACTOR_PROBE_ARGS", serde_json::to_string(arguments).unwrap())
        .env("CODEGHOST_REFACTOR_PROBE_STATUS", expected.to_string())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let mut child = command.spawn().unwrap();
    // 与真实父进程保持一致：请求后不关闭取消通道。
    child.stdin.as_mut().unwrap().write_all(input).unwrap();
    let started = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() > Duration::from_secs(20) {
            child.kill().unwrap(); child.wait().unwrap(); panic!("原生CLI测试超过20秒");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stdout));
    String::from_utf8(output.stdout).unwrap().lines().find_map(|line|
        line.find('{').and_then(|offset| serde_json::from_str(&line[offset..]).ok())).expect("真实CLI必须输出JSON")
}

#[test]
fn cli_dispatch_rejects_invalid_requests_and_executes_native_operations() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let arguments = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    assert_eq!(cli_request(&[], b"", 2)["success"], false);
    assert_eq!(cli_request(&["--workspace".into(), " ".into(), "--allow-write".into()], b"", 2)["success"], false);
    assert_eq!(cli_request(&arguments, b"invalid\n", 2)["success"], false);
    assert_eq!(cli_request(&arguments, b"{\"operation\":\"list_recoveries\"}\n", 0)["data"]["batches"], json!([]));
    let acquired = cli_request(&arguments, format!("{}\n", json!({"operation":"acquire_lease", "read_only":true, "owner_pid":std::process::id()})).as_bytes(), 0);
    assert!(acquired["data"].as_str().is_some());
    assert_eq!(cli_request(&arguments, format!("{}\n", json!({"operation":"release_lease", "lease_id":acquired["data"], "owner_pid":std::process::id()})).as_bytes(), 0)["success"], true);
    let output = cli_request(&arguments, b"{\"operation\":\"run_command\",\"cmd\":\"node\",\"args\":[\"-e\",\"console.log('native-command')\"],\"timeout_secs\":5}\n", 0);
    assert_eq!(output["data"]["exit_code"], 0);
    assert!(output["data"]["stdout"].as_str().unwrap().contains("native-command"));
    let git = cli_request(&arguments, b"{\"operation\":\"run_command\",\"cmd\":\"git\",\"args\":[\"--version\"],\"timeout_secs\":5}\n", 0);
    assert_eq!(git["data"]["success"], true, "Git 不得等待父进程取消通道：{git}");
    assert!(git["data"]["stdout"].as_str().unwrap().contains("git version"));
}

#[test]
fn cli_batch_commit_and_rollback_preserve_original_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let arguments = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    std::fs::write(root.join("original.ts"), b"original\r\n").unwrap();
    let request = json!({"operation":"execute_batch", "plan":{"id":"cli-batch", "label":"CLI原字节回退",
        "changes":[{"path":"original.ts", "content":"updated\n", "expectedHash":refactor_fs::fingerprint(Some(b"original\r\n"))},
            {"path":"created.ts", "content":"created", "expectedHash":"missing"}]}});
    assert_eq!(cli_request(&arguments, format!("{request}\n").as_bytes(), 0)["data"]["status"], "committed");
    assert_eq!(std::fs::read(root.join("original.ts")).unwrap(), b"updated\n");
    let rollback = json!({"operation":"rollback_batch", "id":"cli-batch", "confirmed":true});
    assert_eq!(cli_request(&arguments, format!("{rollback}\n").as_bytes(), 0)["data"]["status"], "rolled_back");
    assert_eq!(std::fs::read(root.join("original.ts")).unwrap(), b"original\r\n");
    assert!(!root.join("created.ts").exists());
}

#[test]
fn cli_oversized_request_is_rejected_before_any_metadata_write() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let arguments = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    let response = cli_request(&arguments, &vec![b' '; 48 * 1024 * 1024 + 1], 2);
    assert!(response["error"].as_str().unwrap().contains("48MiB"));
    assert!(std::fs::read_dir(&root).unwrap().next().is_none());
}

#[test]
fn cli_cancel_line_marks_command_cancelled_without_waiting_for_completion() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let arguments = vec!["--workspace".into(), root.to_string_lossy().into_owned(), "--allow-write".into()];
    let request = json!({"operation":"run_command", "cmd":"node",
        "args":["-e", "setTimeout(() => process.exit(0), 10000)"], "timeout_secs":15});
    let started = Instant::now();
    let response = cli_request(&arguments, format!("{request}\ncancel\n").as_bytes(), 0);
    assert_eq!(response["data"]["cancelled"], true, "{response}");
    assert_eq!(response["data"]["success"], false, "{response}");
    assert!(started.elapsed() < Duration::from_secs(8), "取消不能等到命令自然结束");
}
