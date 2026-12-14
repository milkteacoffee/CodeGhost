use super::*;
use std::time::Duration;

fn fixture() -> (tempfile::TempDir, ExecutionLogState) {
    let directory = tempfile::tempdir().unwrap();
    let state = ExecutionLogState::new(directory.path().join("settings"), directory.path().join("CodeGhost/log"));
    (directory, state)
}
fn event() -> LogEvent { LogEvent::new(Category::Tool, Phase::Success, "read_file") }

#[test]
fn model_budget_diagnostics_persist_only_bounded_scalar_fields() {
    let (_directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let mut entry = LogEvent::new(Category::Model, Phase::Start, "request");
    entry.max_output_tokens = Some(65_536);
    entry.thinking_budget_tokens = Some(32_768);
    entry.reasoning_effort = Some("xhigh".into());
    entry.reasoning_enabled = Some(true);
    entry.replay_items = Some(2);
    writer.append(vec![entry]).unwrap();
    let saved = records(&writer);
    let result = &saved.last().unwrap().event;
    assert_eq!(result.max_output_tokens, Some(65_536));
    assert_eq!(result.thinking_budget_tokens, Some(32_768));
    assert_eq!(result.reasoning_effort.as_deref(), Some("xhigh"));
    assert_eq!(result.reasoning_enabled, Some(true));
    assert_eq!(result.replay_items, Some(2));
}

#[test]
fn model_budget_diagnostics_reject_invalid_and_private_fields() {
    for value in [0, 1_000_001, u32::MAX] {
        let mut entry = event();
        entry.max_output_tokens = Some(value);
        entry.thinking_budget_tokens = Some(value);
        entry.reasoning_effort = Some("synthetic-private-cipher".into());
        entry.replay_items = Some(100_001);
        let result = entry.sanitized();
        assert!(result.max_output_tokens.is_none() && result.thinking_budget_tokens.is_none());
        assert!(result.reasoning_effort.is_none() && result.replay_items.is_none());
    }
    for field in ["encrypted_content", "signature", "thinking", "reasoningReplay", "prompt"] {
        let mut raw = serde_json::to_value(event()).unwrap();
        raw[field] = "synthetic-private-cipher".into();
        assert!(serde_json::from_value::<LogEvent>(raw).is_err());
    }
    for effort in ["none", "low", "medium", "high", "xhigh", "max"] {
        let mut entry = event();
        entry.reasoning_effort = Some(effort.into());
        assert_eq!(entry.sanitized().reasoning_effort.as_deref(), Some(effort));
    }
}
#[test]
fn storage_and_budget_diagnostics_keep_fixed_codes_without_raw_details() {
    for operation in ["storage_sessions", "storage_budget", "storage_ledger", "storage_reservations", "storage_providers", "storage_other"] {
        let value = serde_json::json!({ "category": "runtime", "phase": "failure", "operation": operation, "errorCode": "storage" });
        let entry = serde_json::from_value::<LogEvent>(value).unwrap().sanitized();
        assert_eq!(entry.operation, operation);
        assert_eq!(entry.error_code, Some(policy::ErrorCode::Storage));
    }
    let value = serde_json::json!({ "category": "model", "phase": "failure", "operation": "model_call", "errorCode": "budget" });
    assert_eq!(serde_json::from_value::<LogEvent>(value).unwrap().error_code, Some(policy::ErrorCode::Budget));
    let private = serde_json::json!({ "category": "runtime", "phase": "failure", "operation": "storage_other", "errorCode": "storage", "raw": "synthetic-private-data" });
    assert!(serde_json::from_value::<LogEvent>(private).is_err());
}

#[test]
fn mcp_tool_discovery_is_a_recognized_audited_operation() {
    let value = serde_json::json!({ "category": "tool", "phase": "success", "operation": "mcp_search_tools", "count": 4 });
    let entry = serde_json::from_value::<LogEvent>(value).unwrap().sanitized();
    assert_eq!(entry.operation, "mcp_search_tools");
    assert_eq!(entry.count, Some(4));
}

fn records(writer: &Writer) -> Vec<Record> {
    writer.files().unwrap().into_iter().flat_map(|file| fs::read_to_string(file.path).unwrap().lines().skip(1)
        .map(|line| serde_json::from_str::<Record>(line).unwrap()).collect::<Vec<_>>()).collect()
}

#[test]
fn default_starts_locally_before_first_confirmation() {
    let (_directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let status = writer.status();
    assert!(!status.configured);
    assert!(status.active);
    assert_eq!(status.file_count, 1);
    assert_eq!(status.retention_days, 14);
    assert_eq!(status.max_total_bytes, 40 * 1024 * 1024);
    assert_eq!(records(&writer)[0].event.operation, "startup");
    writer.append(vec![event()]).unwrap();
    assert_eq!(records(&writer).len(), 2);
}

#[test]
fn selected_directory_persists_and_previous_logs_stay_untouched() {
    let (directory, state) = fixture();
    let custom = directory.path().join("自选/日志");
    let old = { let writer = state.0.lock().unwrap(); writer.files().unwrap()[0].path.clone() };
    let old_bytes = fs::read(&old).unwrap();
    let configuration_root = {
        let mut writer = state.0.lock().unwrap();
        let status = writer.configure(custom.clone()).unwrap();
        assert!(status.configured && status.active);
        assert_eq!(status.directory, custom.to_string_lossy());
        writer.configuration_root.clone()
    };
    assert_eq!(fs::read(old).unwrap(), old_bytes);
    let restarted = ExecutionLogState::new(configuration_root, directory.path().join("another-default"));
    let mut writer = restarted.0.lock().unwrap();
    let status = writer.status();
    assert!(status.configured && status.active);
    assert_eq!(writer.directory, custom);
}

#[test]
fn invalid_directory_does_not_replace_working_configuration() {
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let original = writer.directory.clone();
    writer.configure(original.clone()).unwrap();
    let config = fs::read(writer.configuration_root.join(CONFIG_FILE)).unwrap();
    let file = directory.path().join("not-a-directory");
    fs::write(&file, "unrelated").unwrap();
    for target in [PathBuf::from("relative"), directory.path().join(".."), file] {
        assert!(writer.configure(target).is_err());
        assert_eq!(writer.directory, original);
        assert_eq!(fs::read(writer.configuration_root.join(CONFIG_FILE)).unwrap(), config);
    }
    assert!(writer.status().active);
}

#[test]
fn broken_configuration_is_visible_and_repairable() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("settings");
    fs::create_dir(&root).unwrap();
    fs::write(root.join(CONFIG_FILE), "{broken").unwrap();
    let state = ExecutionLogState::new(root.clone(), directory.path().join("default"));
    let mut writer = state.0.lock().unwrap();
    assert!(!writer.configured);
    assert!(writer.status().last_error.unwrap().contains("损坏"));
    let default = writer.default_directory.clone();
    assert!(writer.configure(default).unwrap().active);
    assert!(load_configuration(&root).unwrap().is_some());
}

#[test]
fn oversized_or_invalid_configuration_is_not_silently_accepted() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join(CONFIG_FILE), vec![b'x'; MAX_CONFIG_BYTES as usize + 1]).unwrap();
    assert!(load_configuration(directory.path()).is_err());
    fs::write(directory.path().join(CONFIG_FILE), r#"{"schemaVersion":2,"directory":"relative"}"#).unwrap();
    assert!(load_configuration(directory.path()).is_err());
}

#[test]
fn unavailable_saved_directory_does_not_silently_switch_to_default() {
    let (directory, state) = fixture();
    let root = state.0.lock().unwrap().configuration_root.clone();
    fs::create_dir_all(&root).unwrap();
    let target = directory.path().join("file-instead-of-directory");
    fs::write(&target, "unrelated").unwrap();
    fs::write(root.join(CONFIG_FILE), serde_json::to_vec(&Configuration { schema_version: 1, directory: target.clone() }).unwrap()).unwrap();
    let restarted = ExecutionLogState::new(root, directory.path().join("fallback"));
    let mut writer = restarted.0.lock().unwrap();
    assert_eq!(writer.directory, target);
    assert!(writer.configured);
    assert!(!writer.status().active);
    assert!(!directory.path().join("fallback").exists());
    let repaired = directory.path().join("repaired");
    assert!(writer.configure(repaired).unwrap().active);
}

#[test]
fn privacy_schema_rejects_raw_fields_and_restricts_all_text_fields() {
    let secret = "synthetic-secret-DO-NOT-EXPORT";
    let mut input = serde_json::to_value(event()).unwrap();
    input["prompt"] = secret.into();
    assert!(serde_json::from_value::<LogEvent>(input).is_err());
    let mut safe = event();
    safe.operation = secret.into(); safe.protocol = Some(secret.into()); safe.trace_id = Some(u64::MAX);
    safe.client_id = Some(u64::MAX); safe.parent_trace_id = Some(u64::MAX);
    safe.provider_ref = Some(0); safe.model_ref = Some(u32::MAX); safe.session_ref = Some(1);
    safe.http_status = Some(999); safe.duration_ms = Some(u64::MAX);
    let result = safe.sanitized();
    assert_eq!(result.operation, "other"); assert_eq!(result.protocol.as_deref(), Some("other"));
    assert!(result.trace_id.is_none() && result.client_id.is_none() && result.parent_trace_id.is_none());
    assert!(result.provider_ref.is_none() && result.model_ref.is_none() && result.http_status.is_none());
    assert_eq!(result.duration_ms, Some(86_400_000));
    assert_eq!(result.session_ref, Some(1));
    assert!(!serde_json::to_string(&result).unwrap().contains(secret));
    let raw = serde_json::json!({"category":"model", "phase":"failure", "operation":"request", "errorCode":secret});
    assert!(serde_json::from_value::<LogEvent>(raw).is_err());
}

#[test]
fn rejects_oversized_batch_and_preserves_later_logging() {
    let (_directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    assert!(writer.append(vec![event(); MAX_BATCH + 1]).is_err());
    assert_eq!(records(&writer).len(), 1);
    writer.append(vec![event(); MAX_BATCH]).unwrap();
    assert_eq!(records(&writer).len(), MAX_BATCH + 1);
}

#[test]
fn size_and_day_rotate_and_each_file_remains_bounded() {
    let (_directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let (path, _file, length) = writer.current.as_mut().unwrap();
    File::options().write(true).open(path).unwrap().set_len(MAX_FILE_BYTES).unwrap(); *length = MAX_FILE_BYTES;
    writer.append(vec![event()]).unwrap();
    assert_eq!(writer.files().unwrap().len(), 2);
    writer.current_day = 0;
    writer.append(vec![event()]).unwrap();
    let files = writer.files().unwrap();
    assert_eq!(files.len(), 3);
    assert!(files.iter().all(|entry| entry.bytes <= MAX_FILE_BYTES));
}

#[test]
fn rotation_retention_only_removes_managed_logs() {
    let (_directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let unrelated = writer.directory.join("notes.txt"); fs::write(&unrelated, "keep").unwrap();
    let disguised = writer.directory.join(format!("{PREFIX}aaaaaaaa.jsonl")); fs::write(&disguised, "not a log").unwrap();
    for index in 0..MAX_FILES + 5 {
        let path = writer.directory.join(format!("{PREFIX}bbbbbbbb-{index:x}.jsonl"));
        fs::write(path, FILE_HEADER).unwrap();
    }
    writer.prune(0).unwrap();
    assert_eq!(writer.files().unwrap().len(), MAX_FILES);
    let stale = writer.directory.join(format!("{PREFIX}cccccccc.jsonl"));
    fs::write(&stale, FILE_HEADER).unwrap();
    File::options().write(true).open(&stale).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(1)).unwrap();
    writer.prune(0).unwrap();
    assert!(!stale.exists()); assert_eq!(fs::read_to_string(unrelated).unwrap(), "keep");
    assert_eq!(fs::read_to_string(disguised).unwrap(), "not a log");
    assert!(!managed_name("../codeghost-execution-aaaaaaaa.jsonl"));
    assert!(!managed_name("codeghost-execution-secret.jsonl"));
}

#[test]
fn export_reencodes_records_skips_injected_text_and_contains_no_local_paths() {
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let mut request = LogEvent::new(Category::Model, Phase::Failure, "request");
    request.http_status = Some(429); request.error_code = Some(policy::ErrorCode::RateLimit);
    request.protocol = Some("responses".into()); request.provider_ref = Some(2); request.model_ref = Some(1);
    writer.append(vec![request]).unwrap();
    let path = writer.current.as_ref().unwrap().0.clone();
    let mut injected = serde_json::to_value(records(&writer).remove(0)).unwrap();
    let mut file = OpenOptions::new().append(true).open(&path).unwrap();
    let secret = "synthetic-secret-DO-NOT-EXPORT";
    writeln!(file, "{secret}").unwrap();
    injected["event"]["prompt"] = secret.into();
    writeln!(file, "{injected}").unwrap(); file.flush().unwrap();
    let destination = directory.path().join("support.zip");
    let receipt = export_snapshot(&mut writer, &destination, "v0.0.0.999", 3).unwrap();
    assert_eq!(receipt.file_count, 1); assert_eq!(receipt.event_count, 2); assert_eq!(receipt.skipped_records, 2);
    let mut archive = zip::ZipArchive::new(File::open(destination).unwrap()).unwrap();
    assert_eq!(archive.len(), 3);
    let mut contents = String::new();
    for index in 0..archive.len() { archive.by_index(index).unwrap().read_to_string(&mut contents).unwrap(); }
    assert!(!contents.contains(secret));
    assert!(!contents.contains(directory.path().to_string_lossy().as_ref()));
    assert!(contents.contains("responses") && contents.contains("rate_limit") && contents.contains("429"));
    assert!(contents.contains("clientDroppedEvents") && contents.contains("v0.0.0.999"));
}

#[test]
fn export_never_overwrites_and_validates_destination() {
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let target = directory.path().join("already.zip"); fs::write(&target, "keep").unwrap();
    for destination in [target.clone(), directory.path().join("bad.txt"), PathBuf::from("relative.zip"), directory.path().join("missing/file.zip")] {
        assert!(export_snapshot(&mut writer, &destination, "unknown", 0).is_err());
    }
    assert_eq!(fs::read_to_string(target).unwrap(), "keep");
    let target = directory.path().join("invalid-version.zip");
    export_snapshot(&mut writer, &target, "API_KEY=synthetic-secret", 0).unwrap();
    let mut archive = zip::ZipArchive::new(File::open(target).unwrap()).unwrap();
    let manifest: serde_json::Value = serde_json::from_reader(archive.by_name("manifest.json").unwrap()).unwrap();
    assert_eq!(manifest["productVersion"], "unknown");
}

#[test]
fn historical_export_can_succeed_after_writer_error_and_oversized_files_are_skipped() {
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    writer.last_error = Some("日志磁盘空间不足".into());
    let oversized = writer.directory.join(format!("{PREFIX}dddddddd.jsonl")); fs::write(&oversized, FILE_HEADER).unwrap();
    File::options().write(true).open(&oversized).unwrap().set_len(MAX_FILE_BYTES + 1).unwrap();
    let receipt = export_snapshot(&mut writer, &directory.path().join("recovery.zip"), "v1", 0).unwrap();
    assert_eq!(receipt.file_count, 1); assert_eq!(receipt.skipped_records, 1);
}

#[test]
fn hardlinked_files_are_neither_exported_nor_pruned() {
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let original = directory.path().join("outside.jsonl"); fs::write(&original, FILE_HEADER).unwrap();
    let alias = writer.directory.join(format!("{PREFIX}eeeeeeee.jsonl")); fs::hard_link(&original, &alias).unwrap();
    assert_eq!(writer.files().unwrap().len(), 1);
    writer.prune(0).unwrap(); assert!(alias.exists());
    let path = writer.current.as_ref().unwrap().0.clone();
    fs::hard_link(path, directory.path().join("active-alias")).unwrap();
    assert!(writer.append(vec![event()]).unwrap_err().contains("硬链接"));
}

#[test]
fn concurrent_batches_are_complete_and_ordered() {
    let (_directory, state) = fixture();
    let mut threads = Vec::new();
    for _index in 0..4 {
        let shared = state.0.clone();
        threads.push(std::thread::spawn(move || { for _batch in 0..5 { shared.lock().unwrap().append(vec![event(); 10]).unwrap(); } }));
    }
    for thread in threads { thread.join().unwrap(); }
    let writer = state.0.lock().unwrap(); let records = records(&writer);
    assert_eq!(records.len(), 201);
    assert!(records.windows(2).all(|pair| pair[0].sequence < pair[1].sequence));
}

#[test]
fn invalid_stored_record_identity_is_not_shareable() {
    for run_id in ["", "API_KEY=synthetic-secret", "abc/path", &"a".repeat(65)] {
        let record = Record { schema_version: 1, timestamp: 1, run_id: run_id.into(), sequence: 1, event: event() };
        assert!(record.sanitized().is_none());
    }
    let record = Record { schema_version: 2, timestamp: 1, run_id: "abc-def".into(), sequence: 1, event: event() };
    assert!(record.sanitized().is_none());
}

#[test]
fn native_commands_share_state_and_export_real_zip() {
    let (directory, state) = fixture();
    let app = tauri::test::mock_app();
    app.manage(state);
    tauri::async_runtime::block_on(async {
        let status = execution_log_status(app.state()).await.unwrap(); assert!(status.active);
        append_execution_logs(vec![event()], app.state()).await.unwrap();
        assert!(append_execution_logs(vec![event(); MAX_BATCH + 1], app.state()).await.is_err());
        let selected = directory.path().join("command-logs");
        assert!(configure_execution_log(selected.to_string_lossy().into(), app.state()).await.unwrap().configured);
        let destination = directory.path().join("command.zip");
        let receipt = export_execution_logs(destination.to_string_lossy().into(), "v1.2.3".into(), 2, app.state()).await.unwrap();
        assert!(receipt.event_count > 0 && destination.is_file());
        assert!(configure_execution_log("relative".into(), app.state()).await.is_err());
        assert!(export_execution_logs(destination.to_string_lossy().into(), "v1".into(), 0, app.state()).await.is_err());
        record_shutdown(app.handle());
        assert!(records(&app.state::<ExecutionLogState>().0.lock().unwrap()).iter().any(|record| record.event.operation == "shutdown"));
    });
}

#[test]
fn native_ipc_commands_reject_private_fields_and_export_sanitized_records() {
    let (directory, state) = fixture();
    let app = tauri::test::mock_builder().manage(state)
        .invoke_handler(tauri::generate_handler![crate::execution_log::execution_log_status,
            crate::execution_log::configure_execution_log, crate::execution_log::append_execution_logs,
            crate::execution_log::export_execution_logs])
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let invoke = |command: &str, body: serde_json::Value| {
        tauri::test::get_ipc_response(&webview, tauri::webview::InvokeRequest {
            cmd: command.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(), invoke_key: tauri::test::INVOKE_KEY.into(),
        }).map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };
    assert_eq!(invoke("execution_log_status", serde_json::json!({})).unwrap()["active"], true);
    assert!(invoke("append_execution_logs", serde_json::json!({ "events": [{
        "category": "model", "phase": "failure", "operation": "request", "prompt": "synthetic-private"
    }] })).is_err());
    invoke("append_execution_logs", serde_json::json!({ "events": [event()] })).unwrap();
    let selected = directory.path().join("ipc-logs");
    assert_eq!(invoke("configure_execution_log", serde_json::json!({ "directory": selected })).unwrap()["configured"], true);
    let destination = directory.path().join("ipc.zip");
    assert!(invoke("export_execution_logs", serde_json::json!({ "path": destination,
        "productVersion": "v1.0.0", "droppedEvents": 3 })).unwrap()["eventCount"].as_u64().unwrap() > 0);
    assert!(destination.is_file());
    assert!(invoke("configure_execution_log", serde_json::json!({})).is_err());
    assert!(invoke("export_execution_logs", serde_json::json!({})).is_err());
    let _state = app.unmanage::<ExecutionLogState>().unwrap();
    assert!(invoke("execution_log_status", serde_json::json!({})).is_err());
}

#[test]
fn poisoned_log_service_and_io_failures_remain_explicit_and_private() {
    let (_directory, state) = fixture();
    let shared = state.0.clone();
    assert!(std::thread::spawn(move || { let _guard = shared.lock().unwrap(); panic!("synthetic poison"); }).join().is_err());
    state.record(event());
    let app = tauri::test::mock_app(); app.manage(state);
    tauri::async_runtime::block_on(async {
        assert!(execution_log_status(app.state()).await.is_err());
        assert!(configure_execution_log("relative".into(), app.state()).await.is_err());
        assert!(append_execution_logs(vec![event()], app.state()).await.is_err());
        assert!(export_execution_logs("relative.zip".into(), "v1".into(), 0, app.state()).await.is_err());
    });
    let message = io_error(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "synthetic-private"));
    assert!(message.contains("PermissionDenied") && !message.contains("synthetic-private"));
    #[cfg(windows)]
    assert!(prepare_directory(Path::new(r"\\synthetic-server\share\logs")).unwrap_err().contains("本地磁盘"));
}

#[test]
fn panic_hook_records_only_fixed_event_without_deadlock() {
    const CHILD_FLAG: &str = "CODEGHOST_LOG_PANIC_TEST";
    if std::env::var_os(CHILD_FLAG).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "execution_log::tests::panic_hook_records_only_fixed_event_without_deadlock", "--nocapture"])
            .env(CHILD_FLAG, "1").output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        return;
    }
    let (_directory, state) = fixture(); state.install_panic_hook();
    assert!(std::panic::catch_unwind(|| panic!("synthetic-private-panic")).is_err());
    let writer = state.0.lock().unwrap();
    assert!(std::panic::catch_unwind(|| panic!("synthetic-private-locked")).is_err());
    let events = records(&writer);
    assert_eq!(events.iter().filter(|record| record.event.operation == "panic").count(), 1);
    assert!(!serde_json::to_string(&events).unwrap().contains("synthetic-private"));
}

#[cfg(windows)]
#[test]
fn configuration_file_locked_against_replacement_preserves_current_directory() {
    use std::os::windows::fs::OpenOptionsExt;
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    prepare_directory(&writer.configuration_root).unwrap();
    let destination = writer.configuration_root.join(CONFIG_FILE);
    fs::write(&destination, "synthetic original configuration").unwrap();
    let guard = OpenOptions::new().read(true).share_mode(0x3).open(&destination).unwrap();
    let original = writer.directory.clone();
    assert!(writer.configure(directory.path().join("replacement-logs")).is_err());
    assert_eq!(writer.directory, original); assert!(!writer.configured);
    assert_eq!(fs::read_to_string(&destination).unwrap(), "synthetic original configuration");
    writer.directory_identity = None;
    drop(writer);
    state.record(event());
    assert!(state.0.lock().unwrap().last_error.is_some());
    drop(guard);
}

#[test]
fn configured_directory_with_new_file_conflict_reports_inactive_then_recovers() {
    let (directory, state) = fixture();
    let mut writer = state.0.lock().unwrap();
    let selected = directory.path().join("selected-with-conflict"); prepare_directory(&selected).unwrap();
    let conflict = selected.join(format!("{PREFIX}{}-{:x}.jsonl", writer.run_id, writer.sequence + 1));
    fs::write(&conflict, "unrelated existing file").unwrap();
    let status = writer.configure(selected.clone()).unwrap();
    assert!(status.configured && !status.active && status.last_error.is_some());
    assert_eq!(load_configuration(&writer.configuration_root).unwrap().unwrap().directory, selected);
    writer.append(vec![event()]).unwrap(); assert!(writer.status().active);
    assert_eq!(fs::read_to_string(conflict).unwrap(), "unrelated existing file");
    record_shutdown(tauri::test::mock_app().handle());
}
