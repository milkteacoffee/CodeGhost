use super::*;
use crate::container_policy::Engine;

fn config() -> ShellBackend { ShellBackend::Container { engine: Engine::Docker,
    executable: if cfg!(windows) { "C:\\fixture\\docker.exe".into() } else { "/fixture/docker".into() },
    endpoint: if cfg!(windows) { "npipe:////./pipe/docker_engine".into() } else { "unix:///run/docker.sock".into() },
    image: format!("sha256:{}", "a".repeat(64)), uid: 65534, gid: 65534, sha256: "b".repeat(64) } }
fn run() -> Run { let config = config(); Run { operation_id:None, name: format!("codeghost-{}", "a".repeat(32)), container_id: None,
    project_digest: "a".repeat(64), command_digest: "b".repeat(64), config_digest: config_digest(&config).unwrap(), config,
    created_at: 1, timeout_secs: 5, start_requested: false, start_conflict: false, state: RunState::Prepared, exit_code: None, cleanup_complete: false } }

#[test]
fn legacy_intent_is_readable_but_contradictory_start_cannot_be_final() {
    let data = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(data.path()).unwrap();
    let mut value = serde_json::json!([run()]);
    value[0].as_object_mut().unwrap().remove("startConflict");
    store.set(JOURNAL_KEY, &value.to_string()).unwrap();
    assert!(!runs(&store).unwrap()[0].start_conflict);
    value[0]["startConflict"] = true.into();
    value[0]["containerId"] = "c".repeat(64).into();
    value[0]["state"] = "not-started".into();
    store.set(JOURNAL_KEY, &value.to_string()).unwrap();
    assert!(runs(&store).is_err());
}

#[test]
fn persistent_pending_intent_survives_reopen_and_blocks_new_commands_and_downgrade() {
    let root = tempfile::tempdir().unwrap(); let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    assert_eq!(configuration(&store).unwrap(), ShellBackend::Local {});
    configure(&store, &config()).unwrap(); let intent = run(); begin(&store, &config(), intent.clone()).unwrap();
    let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    assert_eq!(runs(&store).unwrap()[0].name, intent.name); assert!(runs(&store).unwrap()[0].pending());
    assert!(begin(&store, &config(), run()).is_err()); assert!(configure(&store, &ShellBackend::Local {}).is_err());
    update(&store, &intent.name, |run| { run.state = RunState::NotStarted; run.cleanup_complete = true; Ok(()) }).unwrap();
    configure(&store, &ShellBackend::Local {}).unwrap(); assert_eq!(configuration(&store).unwrap(), ShellBackend::Local {});
}

#[test]
fn malformed_state_preserves_original_bytes_and_never_assumes_empty_or_local() {
    let root = tempfile::tempdir().unwrap(); let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    store.set(CONFIG_KEY, "{broken").unwrap(); assert!(configuration(&store).is_err()); assert_eq!(store.get(CONFIG_KEY).unwrap().as_deref(), Some("{broken"));
    store.set(JOURNAL_KEY, "{broken").unwrap(); assert!(runs(&store).is_err()); assert_eq!(store.get(JOURNAL_KEY).unwrap().as_deref(), Some("{broken"));
    assert!(configure(&store, &ShellBackend::Local {}).is_err());
}

#[test]
fn runtime_cannot_modify_native_policy_and_intents_or_smuggle_unknown_config_fields() {
    for command in ["persistent_kv_set", "persistent_kv_remove", "persistent_kv_compare_exchange", "persistent_kv_compare_exchange_guarded"] {
        for key in [CONFIG_KEY, JOURNAL_KEY] { assert!(guard_runtime_storage(command, &serde_json::json!({"key":key})).is_err()); }
        for key in ["codeghost.shell-backend__native__v1", "codeghost.SHELL-BACKEND.native.v1", "codeghost.container-journal__native.v1"] {
            assert!(guard_runtime_storage(command, &serde_json::json!({"key":key})).is_err(), "未保护存储文件别名：{key}");
        }
        assert!(guard_runtime_storage(command, &serde_json::json!({"key":"codeghost.sessions"})).is_ok());
    }
    assert!(guard_runtime_storage("persistent_kv_get", &serde_json::json!({"key":CONFIG_KEY})).is_ok());
    assert!(serde_json::from_value::<ShellBackend>(serde_json::json!({"backend":"local","execute":"unsafe"})).is_err());
}

#[test]
fn two_concurrent_native_runs_cannot_claim_the_same_global_container_slot() {
    let root = tempfile::tempdir().unwrap(); configure(&PersistentKvStore::from_app_data(root.path()).unwrap(), &config()).unwrap();
    let workers: Vec<_> = (0..4).map(|index| { let root = root.path().to_path_buf(); std::thread::spawn(move || {
        let store = PersistentKvStore::from_app_data(&root).unwrap(); let mut intent = run(); intent.name = format!("codeghost-{index:032x}");
        begin(&store, &config(), intent).is_ok()
    }) }).collect();
    assert_eq!(workers.into_iter().filter_map(|worker| worker.join().ok()).filter(|passed| *passed).count(), 1);
    assert_eq!(runs(&PersistentKvStore::from_app_data(root.path()).unwrap()).unwrap().len(), 1);
}

#[test]
fn operation_identity_cannot_replay_after_reopen_or_alias_multiple_containers() {
    let root = tempfile::tempdir().unwrap(); let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    configure(&store, &config()).unwrap(); let mut first = run();
    first.operation_id = Some("b1e8d5d4-1163-4201-b815-72a0b668c881".into());
    begin(&store, &config(), first.clone()).unwrap();
    update(&store, &first.name, |record| { record.state=RunState::NotStarted;record.cleanup_complete=true;Ok(()) }).unwrap();
    let reopened = PersistentKvStore::from_app_data(root.path()).unwrap();
    let mut replay=first.clone();replay.name=format!("codeghost-{}","d".repeat(32));
    assert!(begin(&reopened,&config(),replay.clone()).unwrap_err().contains("禁止再次执行"));
    let mut previous=runs(&reopened).unwrap();previous.push(replay);
    let raw=serde_json::to_string(&previous).unwrap();reopened.set(JOURNAL_KEY,&raw).unwrap();
    assert!(runs(&reopened).unwrap_err().contains("关联重复"));
    assert_eq!(reopened.get(JOURNAL_KEY).unwrap().as_deref(),Some(raw.as_str()));
}

#[test]
fn legacy_records_remain_readable_and_invalid_exit_facts_are_not_confirmed() {
    let root=tempfile::tempdir().unwrap();let store=PersistentKvStore::from_app_data(root.path()).unwrap();
    let mut legacy=serde_json::to_value(run()).unwrap();legacy.as_object_mut().unwrap().remove("operationId");
    store.set(JOURNAL_KEY,&serde_json::json!([legacy]).to_string()).unwrap();
    assert!(runs(&store).unwrap()[0].operation_id.is_none());
    for (state,exit) in [(RunState::Exited,None),(RunState::NotStarted,Some(0))] {
        let mut invalid=run();invalid.state=state;invalid.exit_code=exit;
        let raw=serde_json::to_string(&vec![invalid]).unwrap();store.set(JOURNAL_KEY,&raw).unwrap();
        assert!(runs(&store).is_err());assert_eq!(store.get(JOURNAL_KEY).unwrap().as_deref(),Some(raw.as_str()));
    }
    for invalid in ["", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "B1e8d5d4-1163-4201-b815-72a0b668c881"] {assert!(!valid_operation(invalid));}
}
