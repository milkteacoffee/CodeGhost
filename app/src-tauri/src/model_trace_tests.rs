use super::*;

fn sample() -> Event {
    serde_json::from_value(json!({"traceId":"test-request-1", "phase":"request", "timestamp":now(), "context":{"providerId":"company-relay", "model":"fixture-model", "sessionId":"session-1"},
    "endpoint":"https://fixture.invalid", "operation":"chat/completions", "bodyState":"redacted-json", "requestBody":{"messages":[{"role":"user","content":"synthetic business request"}]}})).unwrap()
}
fn configure(store: &TraceStore, mode: Mode) {
    store
        .configure(
            Policy {
                mode,
                retention_days: 7,
            },
            true,
        )
        .unwrap();
}

#[test]
fn default_off_requires_content_consent_and_persists_policy() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    assert!(matches!(store.get_policy().unwrap().mode, Mode::Off));
    store.append(sample()).unwrap();
    assert_eq!(store.status().unwrap().file_count, 0);
    assert!(store
        .configure(
            Policy {
                mode: Mode::Content,
                retention_days: 7
            },
            false
        )
        .is_err());
    configure(&store, Mode::Metadata);
    let restarted = TraceStore::from_app_data(root.path()).unwrap();
    assert!(matches!(
        restarted.get_policy().unwrap().mode,
        Mode::Metadata
    ));
    assert!(store
        .configure(
            Policy {
                mode: Mode::Metadata,
                retention_days: 365
            },
            false
        )
        .is_err());
}
#[test]
fn metadata_rechecks_policy_and_strips_body_before_disk() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    store.append(sample()).unwrap();
    let content = fs::read_to_string(&store.files().unwrap()[0].path).unwrap();
    assert!(!content.contains("synthetic business request"));
    assert!(content.contains("metadata-only"));
    configure(&store, Mode::Off);
    store.append(sample()).unwrap();
    assert_eq!(store.files().unwrap().len(), 1);
}
#[test]
fn exports_retained_jsonl_and_manifest_after_disabling_without_overwrite() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Content);
    store.append(sample()).unwrap();
    configure(&store, Mode::Off);
    let target = root.path().join("audit.zip");
    let receipt = export::write(&store, &target, "v0.0.3.11", 2).unwrap();
    assert_eq!(receipt["events"], 1);
    let mut archive = zip::ZipArchive::new(fs::File::open(&target).unwrap()).unwrap();
    let mut content = String::new();
    archive
        .by_name("requests.jsonl")
        .unwrap()
        .read_to_string(&mut content)
        .unwrap();
    let record: Value = serde_json::from_str(content.trim()).unwrap();
    assert_eq!(record["event"]["context"]["sessionId"], "session-1");
    assert!(content.contains("synthetic business request"));
    let mut manifest = String::new();
    archive
        .by_name("manifest.json")
        .unwrap()
        .read_to_string(&mut manifest)
        .unwrap();
    let manifest: Value = serde_json::from_str(&manifest).unwrap();
    assert_eq!(manifest["clientDroppedEvents"], 2);
    assert_eq!(manifest["tamperResistant"], false);
    assert!(export::write(&store, &target, "v0.0.3.11", 0).is_err());
    assert!(export::write(&store, &root.path().join("invalid.json"), "v1", 0).is_err());
}
#[test]
fn corrupted_policy_or_record_is_not_silently_exported_or_overwritten() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Content);
    store.append(sample()).unwrap();
    fs::write(&store.files().unwrap()[0].path, b"broken").unwrap();
    let target = root.path().join("broken.zip");
    assert!(export::write(&store, &target, "v1", 0).is_err());
    assert!(!target.exists());
    fs::write(store.directory.join("policy.json"), b"broken").unwrap();
    assert!(store.get_policy().is_err());
    assert!(store.append(sample()).is_err());
    assert_eq!(
        fs::read(store.directory.join("policy.json")).unwrap(),
        b"broken"
    );
}
#[test]
fn retention_only_prunes_exact_managed_regular_files() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    let old = store
        .directory
        .join("trace-0000000000001-1-0000000000.json");
    fs::write(&old, b"old").unwrap();
    let foreign = store.directory.join("trace-not-our-record.json");
    fs::write(&foreign, b"user-owned").unwrap();
    store.append(sample()).unwrap();
    assert!(!old.exists());
    assert_eq!(fs::read(&foreign).unwrap(), b"user-owned");
    assert_eq!(store.status().unwrap().file_count, 1);
}
#[test]
fn oversized_or_malformed_record_does_not_remove_previous_evidence() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Content);
    store.append(sample()).unwrap();
    let mut huge = sample();
    huge.request_body = Some(json!({"text":"x".repeat(MAX_EVENT_BYTES as usize)}));
    assert!(store.append(huge).is_err());
    for endpoint in [
        "https://user:pass@fixture.invalid",
        "https://fixture.invalid/?api_key=secret",
        "https://fixture.invalid/path",
        "file:///test",
    ] {
        let mut invalid = sample();
        invalid.endpoint = Some(endpoint.into());
        assert!(store.append(invalid).is_err());
    }
    let mut invalid = sample();
    invalid.phase = "bogus".into();
    assert!(store.append(invalid).is_err());
    assert_eq!(store.files().unwrap().len(), 1);
}
#[test]
fn concurrent_writers_do_not_overwrite_each_other() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let path = root.path().to_path_buf();
            std::thread::spawn(move || {
                TraceStore::from_app_data(&path)
                    .unwrap()
                    .append(sample())
                    .unwrap()
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(store.status().unwrap().file_count, 8);
}
#[test]
fn hardlinks_are_rejected_before_read_prune_or_export() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    let protected = root.path().join("protected.txt");
    fs::write(&protected, b"never-delete").unwrap();
    fs::hard_link(
        &protected,
        store
            .directory
            .join("trace-0000000000001-1-0000000000.json"),
    )
    .unwrap();
    assert!(store.status().is_err());
    assert!(store.append(sample()).is_err());
    assert_eq!(fs::read(&protected).unwrap(), b"never-delete");
}
#[test]
fn native_runtime_can_record_but_not_change_policy_or_export() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(
        dispatch(root.path(), "model_trace_policy", &json!({})).unwrap()["mode"],
        "off"
    );
    assert!(dispatch(root.path(), "configure_model_trace", &json!({})).is_err());
    assert!(dispatch(root.path(), "export_model_trace", &json!({})).is_err());
}

#[test]
fn request_parameters_reject_prompt_and_native_reasoning_in_metadata() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    let mut event = sample();
    event.request_parameters = Some(json!({"model":"fixture", "max_tokens":4096,
        "thinking":{"type":"enabled", "budget_tokens":2048}, "reasoning":{"effort":"high"}}));
    store.append(event.clone()).unwrap();
    for invalid in [
        json!({"messages":["prompt"]}),
        json!({"reasoning":{"encrypted_content":"private"}}),
        json!({"thinking":{"budget_tokens":{"nested":"not-a-budget"}}}),
    ] {
        event.request_parameters = Some(invalid);
        assert!(store.append(event.clone()).is_err());
    }
    assert_eq!(store.files().unwrap().len(), 1);
}

#[test]
fn capacity_prunes_oldest_and_preserves_foreign_numeric_names() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    let foreign = store.directory.join("trace-1-1-1.json");
    fs::write(&foreign, b"user-owned").unwrap();
    let stamp = now() - 1000;
    for sequence in 0..MAX_FILES {
        fs::write(
            store
                .directory
                .join(format!("trace-{stamp:013}-1-{sequence:010}.json")),
            b"capacity-fixture",
        )
        .unwrap();
    }
    store.append(sample()).unwrap();
    assert_eq!(store.files().unwrap().len(), MAX_FILES);
    assert!(!store
        .directory
        .join(format!("trace-{stamp:013}-1-0000000000.json"))
        .exists());
    assert_eq!(fs::read(foreign).unwrap(), b"user-owned");
}

#[test]
fn storage_bytes_limit_is_enforced_before_new_event() {
    let root = tempfile::tempdir().unwrap();
    let store = TraceStore::from_app_data(root.path()).unwrap();
    configure(&store, Mode::Metadata);
    let stamp = now() - 1000;
    for sequence in 0..22 {
        let file = fs::File::create(
            store
                .directory
                .join(format!("trace-{stamp:013}-1-{sequence:010}.json")),
        )
        .unwrap();
        file.set_len(MAX_EVENT_BYTES).unwrap();
    }
    store.append(sample()).unwrap();
    assert!(store.status().unwrap().total_bytes <= MAX_TOTAL_BYTES);
    assert!(!store
        .directory
        .join(format!("trace-{stamp:013}-1-0000000000.json"))
        .exists());
}
