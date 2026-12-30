use super::*;

#[cfg(windows)]
#[test]
fn native_checkpoint_atomic_write_supports_long_application_data_paths() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("a".repeat(100)).join("b".repeat(100));
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    let key = format!("codeghost.continuation.{}.history.{}", "a".repeat(64), "b".repeat(64));
    assert!(store.path(&key).unwrap().as_os_str().len() > 260);
    assert!(store.compare_exchange(&key, None, Some("checkpoint")).unwrap().swapped);
    let reopened = PersistentKvStore::from_app_data(&data).unwrap();
    assert_eq!(reopened.get(&key).unwrap().as_deref(), Some("checkpoint"));
    assert!(reopened.compare_exchange(&key, Some("checkpoint"), Some("updated")).unwrap().swapped);
    assert_eq!(store.get(&key).unwrap().as_deref(), Some("updated"));
}

#[test]
fn continuation_history_key_survives_native_cas_and_reopen() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    let key = format!("codeghost.continuation.{}.history.{}", "a".repeat(64), "b".repeat(64));
    assert_eq!(key.len(), 160);
    let marker = "codeghost.kv-migrated-sha256.375e803d95e8d47c11ad326c83a69a91ad3814d8723bd67ca67111fc66a8dd69";
    assert_eq!(migration_marker_key(&key), marker);
    assert!(store.compare_exchange(&key, None, Some("{\"sequence\":1}")).unwrap().swapped);
    assert_eq!(store.get(marker).unwrap().as_deref(), Some("done"));
    let reopened = PersistentKvStore::from_app_data(directory.path()).unwrap();
    assert_eq!(reopened.get(&key).unwrap().as_deref(), Some("{\"sequence\":1}"));
    let conflict = reopened.compare_exchange(&key, None, Some("must-not-overwrite")).unwrap();
    assert!(!conflict.swapped);
    assert_eq!(conflict.current_value.as_deref(), Some("{\"sequence\":1}"));
    assert!(reopened.compare_exchange(&key, Some("{\"sequence\":1}"), None).unwrap().swapped);
    assert_eq!(store.get(&key).unwrap(), None);
    assert_eq!(store.get(marker).unwrap().as_deref(), Some("removed"));
}

#[test]
fn longest_keys_keep_guarded_cas_bounds_conflicts_and_legacy_layout() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    assert_eq!(migration_marker_key("codeghost.prefs.v1"), "codeghost.kv-migrated.prefs.v1");
    let last_legacy = MAX_KEY_BYTES - ("codeghost.kv-migrated.".len() - "codeghost.".len());
    for length in [last_legacy, last_legacy + 1, MAX_KEY_BYTES] {
        let key = format!("codeghost.{}", "x".repeat(length - "codeghost.".len()));
        let marker = migration_marker_key(&key);
        assert!(validate_key(&marker).is_ok());
        assert!(store.compare_exchange_guarded(&key, None, Some("first"), &[]).unwrap().swapped);
        let guards = [guarded::SnapshotGuard { key: "codeghost.guard".into(), expected: Some("missing".into()) }];
        assert!(!store.compare_exchange_guarded(&key, Some("first"), None, &guards).unwrap().swapped);
        assert_eq!(store.get(&key).unwrap().as_deref(), Some("first"));
        assert_eq!(store.get(&marker).unwrap().as_deref(), Some("done"));
        assert!(store.compare_exchange_guarded(&key, Some("first"), None, &[]).unwrap().swapped);
        assert_eq!(store.get(&marker).unwrap().as_deref(), Some("removed"));
    }
    let invalid = format!("codeghost.{}", "x".repeat(MAX_KEY_BYTES + 1 - "codeghost.".len()));
    assert!(store.compare_exchange(&invalid, None, Some("rejected")).is_err());
}

#[test]
fn project_conventions_reopen_only_by_workspace_key() {
    let directory = tempfile::tempdir().unwrap();
    let key = format!("codeghost.project-conventions.v1.{}", "a".repeat(64));
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    assert!(store.compare_exchange(&key, None, Some("{}")).unwrap().swapped);
    let reopened = PersistentKvStore::from_app_data(directory.path()).unwrap();
    assert!(reopened.list().unwrap().iter().all(|entry| !entry.key.contains("project-conventions.")));
    assert_eq!(reopened.get(&key).unwrap().as_deref(), Some("{}"));
    assert!(reopened.compare_exchange(&key, Some("{}"), None).unwrap().swapped);
    assert!(store.get(&key).unwrap().is_none());
}

#[test]
fn message_resources_are_explicit_reads_and_never_bulk_loaded_on_startup() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    let key = "codeghost.message-resource.00000000-0000-4000-8000-000000000000.0";
    store.compare_exchange(key, None, Some("\"saved-image-content\"")).unwrap();
    assert!(store.list().unwrap().iter().all(|entry| !entry.key.contains("message-resource.")));
    assert_eq!(store.get(key).unwrap().as_deref(), Some("\"saved-image-content\""));
}

#[test]
fn shared_migration_requires_verified_vault_write_before_removing_legacy_file() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    let legacy = store.directory.join("codeghost__key__fixture.json");
    fs::write(&legacy, "fixture-only-value").unwrap();
    let vault = std::cell::RefCell::new(None::<String>);
    let count = store.migrate_secrets_with(
        |id| { assert_eq!(id,"fixture"); Ok(vault.borrow().clone()) },
        |id,value| { assert_eq!(id,"fixture"); *vault.borrow_mut()=Some(value); Ok(()) },
    ).unwrap();
    assert_eq!(count,1);
    assert!(!legacy.exists());
    assert_eq!(vault.borrow().as_deref(),Some("fixture-only-value"));
    assert_eq!(store.migrate_secrets_with(|_|panic!("无需读取凭据"),|_,_|panic!("无需写入凭据")).unwrap(),0);
}

#[test]
fn shared_migration_preserves_legacy_on_conflict_failure_or_unverified_write() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    let legacy = store.directory.join("codeghost__key__fixture.json");
    fs::write(&legacy, "fixture-only-value").unwrap();
    assert!(store.migrate_secrets_with(|_|Ok(Some("different".into())),|_,_|panic!("不得覆盖冲突凭据")).is_err());
    assert_eq!(fs::read_to_string(&legacy).unwrap(),"fixture-only-value");
    assert!(store.migrate_secrets_with(|_|Err("fixture read error".into()),|_,_|panic!("不得写入")).is_err());
    assert!(legacy.exists());
    assert!(store.migrate_secrets_with(|_|Ok(None),|_,_|Err("fixture write error".into())).is_err());
    assert!(legacy.exists());
    assert!(store.migrate_secrets_with(|_|Ok(None),|_,_|Ok(())).unwrap_err().contains("读回校验"));
    assert_eq!(fs::read_to_string(&legacy).unwrap(),"fixture-only-value");
}

#[test]
fn shared_store_reads_existing_layout_and_rejects_invalid_mutations() {
    let directory = tempfile::tempdir().unwrap();
    let gui = PersistentKvStore::from_app_data(directory.path()).unwrap();
    let cli = PersistentKvStore::from_app_data(directory.path()).unwrap();
    fs::write(directory.path().join("persistent-kv/codeghost__sessions.json"), "[]").unwrap();
    assert_eq!(cli.get("codeghost.sessions").unwrap().as_deref(), Some("[]"));
    assert!(cli.compare_exchange("codeghost.sessions", Some("[]"), Some("[1]")).unwrap().swapped);
    assert_eq!(gui.get("codeghost.sessions").unwrap().as_deref(), Some("[1]"));
    assert!(!gui.compare_exchange("codeghost.sessions", Some("[]"), Some("lost")).unwrap().swapped);
    assert!(cli.set("codeghost.key.qwen", "forbidden").is_err());
    assert!(cli.remove("../codeghost.sessions").is_err());
    assert!(cli.compare_exchange("codeghost.oversized", None, Some(&"x".repeat(MAX_VALUE_BYTES + 1))).is_err());
    assert_eq!(gui.get("codeghost.kv-migrated.oversized").unwrap(), None);
    let entries = gui.list().unwrap();
    assert!(entries.iter().any(|entry| entry.key == "codeghost.sessions" && entry.value == "[1]"));
    cli.remove("codeghost.sessions").unwrap();
    assert_eq!(gui.get("codeghost.sessions").unwrap(), None);
    assert!(PersistentKvStore::from_app_data(Path::new("relative")).is_err());
}

#[test]
fn session_history_uses_a_separate_bounded_capacity_without_relaxing_other_keys() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    let history = format!("{{\"work\":[],\"fixture\":\"{}\"}}", "x".repeat(MAX_VALUE_BYTES));
    store.set("codeghost.sessions", &history).unwrap();
    assert_eq!(store.get("codeghost.sessions").unwrap().as_deref(), Some(history.as_str()));
    assert!(store.list().unwrap().iter().any(|entry| entry.key == "codeghost.sessions" && entry.value == history));
    assert!(store.set("codeghost.prefs.v1", &history).is_err());
    assert!(validate_value_size(&store.path("codeghost.sessions").unwrap(), MAX_SESSION_BYTES as u64 + 1).is_err());
    assert!(store.compare_exchange("codeghost.sessions", Some(&history), Some("{\"work\":[]}")).unwrap().swapped);
}

#[test]
fn independent_store_handles_serialize_compare_exchange() {
    let directory = tempfile::tempdir().unwrap();
    PersistentKvStore::from_app_data(directory.path()).unwrap().set("codeghost.counter", "0").unwrap();
    let workers: Vec<_> = (0..4).map(|_| {
        let root = directory.path().to_owned();
        std::thread::spawn(move || {
            let store = PersistentKvStore::from_app_data(&root).unwrap();
            for _ in 0..30 {
                let mut expected = store.get("codeghost.counter").unwrap();
                loop {
                    let next = (expected.as_deref().unwrap().parse::<usize>().unwrap() + 1).to_string();
                    let result = store.compare_exchange("codeghost.counter", expected.as_deref(), Some(&next)).unwrap();
                    if result.swapped { break; }
                    expected = result.current_value;
                }
            }
        })
    }).collect();
    for worker in workers { worker.join().unwrap(); }
    assert_eq!(PersistentKvStore::from_app_data(directory.path()).unwrap().get("codeghost.counter").unwrap().as_deref(), Some("120"));
}

#[test]
fn compare_exchange_conflict_and_atomic_removal() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("health.json");
    assert!(compare_exchange_file(&path, None, Some("first")).unwrap().swapped);
    let conflict = compare_exchange_file(&path, None, Some("lost")).unwrap();
    assert!(!conflict.swapped);
    assert_eq!(conflict.current_value.as_deref(), Some("first"));
    assert!(!compare_exchange_file(&path, Some("stale"), None).unwrap().swapped);
    assert!(compare_exchange_file(&path, Some("first"), None).unwrap().swapped);
    assert_eq!(read_file(&path).unwrap(), None);
    assert!(compare_exchange_file(&path, None, Some(&"x".repeat(MAX_VALUE_BYTES + 1))).is_err());
}

#[test]
fn host_mutex_keeps_concurrent_cas_updates() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("health.json");
    write_atomic(&path, "0").unwrap();
    let lock = std::sync::Arc::new(PersistentKvLock::new());
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
    let workers: Vec<_> = (0..4).map(|_| {
        let path = path.clone();
        let lock = lock.clone();
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            barrier.wait();
            for _ in 0..20 {
                let mut expected = {
                    let _guard = lock.0.lock().unwrap();
                    read_file(&path).unwrap()
                };
                loop {
                    let value = (expected.as_ref().unwrap().parse::<usize>().unwrap() + 1).to_string();
                    let result = {
                        let _guard = lock.0.lock().unwrap();
                        compare_exchange_file(&path, expected.as_deref(), Some(&value)).unwrap()
                    };
                    if result.swapped { break; }
                    expected = result.current_value;
                }
            }
        })
    }).collect();
    for worker in workers { worker.join().unwrap(); }
    assert_eq!(read_file(&path).unwrap().as_deref(), Some("80"));
}

#[test]
fn rejects_non_app_keys() {
    assert!(validate_key("evil").is_err());
    assert!(validate_key("../codeghost.sessions").is_err());
    assert!(validate_key("codeghost.sessions").is_ok());
    assert!(validate_key("codeghost.prefs.v1").is_ok());
    assert!(validate_key("codeghost.key.qwen").is_err());
}

#[test]
fn maps_dots_to_safe_file_names() {
    assert_eq!(file_name("codeghost.prefs.v1"), "codeghost__prefs__v1.json");
}
