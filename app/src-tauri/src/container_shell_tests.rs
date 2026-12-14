use super::*;
use crate::container_policy::Engine;
use std::{fs, path::PathBuf, sync::Arc};

fn fixture(mode: &str) -> (tempfile::TempDir, tempfile::TempDir, tempfile::TempDir, ShellBackend) {
    let fixture = tempfile::tempdir().unwrap();
    let executable = fixture.path().join(if cfg!(windows) { "engine-fixture.exe" } else { "engine-fixture" });
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/fixtures/container-engine-fixture.rs");
    let output = crate::process_command::background_command("rustc").args(["--edition=2021"]).arg(source).arg("-o").arg(&executable).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let data = tempfile::tempdir().unwrap(); let workspace = tempfile::tempdir().unwrap();
    fs::write(data.path().join("fixture-mode"), mode).unwrap();
    let config = ShellBackend::Container { engine: Engine::Docker, executable: executable.to_string_lossy().into_owned(),
        endpoint: if cfg!(windows) { "npipe:////./pipe/docker_engine".into() } else { "unix:///run/docker.sock".into() },
        image: format!("sha256:{}", "a".repeat(64)), uid: 65534, gid: 65534,
        sha256: crate::container_engine::executable_hash(&executable).unwrap() };
    journal::configure(&PersistentKvStore::from_app_data(data.path()).unwrap(), &config).unwrap();
    (fixture, data, workspace, config)
}

fn execute(data: &Path, workspace: &Path, config: &ShellBackend, cancel: &AtomicBool) -> CommandResult {
    let store = PersistentKvStore::from_app_data(data).unwrap(); let workspace = WorkspaceState::new(workspace.into());
    run(&store, config, &workspace, "/bin/sh".into(), vec!["-c".into(), "synthetic-never-executed".into()], None,
        Some(2), None, None, Some(true), cancel, None).unwrap()
}

#[test]
fn container_cli_contract_keeps_nonzero_exit_and_does_not_execute_on_host() {
    let (_fixture, data, workspace, config) = fixture("exit7");
    let output = execute(data.path(), workspace.path(), &config, &AtomicBool::new(false));
    assert!(!output.success); assert_eq!(output.exit_code, Some(7)); assert!(!output.outcome_unknown); assert!(output.sandboxed);
    assert!(output.stdout.contains("container-fixture-output"));
    let runs = journal::runs(&PersistentKvStore::from_app_data(data.path()).unwrap()).unwrap();
    assert_eq!(runs.len(), 1); assert_eq!(runs[0].state, RunState::Exited); assert!(runs[0].cleanup_complete);
    let log = fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    assert_eq!(log.lines().filter(|line| line.contains("\"start\"")).count(), 1); assert!(log.contains("--network=none"));
    let persisted = PersistentKvStore::from_app_data(data.path()).unwrap().get(journal::JOURNAL_KEY).unwrap().unwrap();
    assert!(!persisted.contains("synthetic-never-executed"));
}

#[test]
fn container_cli_unknown_survives_restart_and_blocks_replay_until_proven_stopped() {
    let (_fixture, data, workspace, config) = fixture("unknown");
    let output = execute(data.path(), workspace.path(), &config, &AtomicBool::new(false));
    assert!(!output.success); assert!(output.outcome_unknown); assert_eq!(output.exit_code, None);
    let store = PersistentKvStore::from_app_data(data.path()).unwrap();
    assert!(journal::runs(&store).unwrap()[0].pending()); assert!(journal::configure(&store, &ShellBackend::Local {}).is_err());
    let root = WorkspaceState::new(workspace.path().into());
    assert!(run(&store, &config, &root, "ignored".into(), vec![], None, Some(1), None, None, None, &AtomicBool::new(false),None).is_err());
    let log = fs::read_to_string(data.path().join("fixture-calls")).unwrap(); assert_eq!(log.lines().filter(|line| line.contains("\"start\"")).count(), 1);
    // 独立引擎状态证明退出，再重建存储实例核对；不重放start。
    let state = fs::read_to_string(data.path().join("fixture-state")).unwrap();
    fs::write(data.path().join("fixture-state"), format!("{}\nexited\n0", state.lines().next().unwrap())).unwrap();
    let recovered = reconcile(&PersistentKvStore::from_app_data(data.path()).unwrap(), false).unwrap();
    assert_eq!(recovered[0].exit_code, Some(0)); assert!(!recovered[0].pending()); assert!(recovered[0].cleanup_complete);
    assert_eq!(fs::read_to_string(data.path().join("fixture-calls")).unwrap().lines().filter(|line| line.contains("\"start\"")).count(), 1);
}

#[test]
fn container_cli_cancel_uses_exact_identity_and_waits_for_stopped_receipt() {
    let (_fixture, data, workspace, config) = fixture("cancel");
    let cancel = Arc::new(AtomicBool::new(false)); let flag = cancel.clone(); let data_path = data.path().to_path_buf();
    let worker = std::thread::spawn(move || { for _ in 0..200 {
        if fs::read_to_string(data_path.join("fixture-state")).unwrap_or_default().contains("running") { flag.store(true, Ordering::Release); return; }
        std::thread::sleep(std::time::Duration::from_millis(10));
    } panic!("fixture never started"); });
    let output = execute(data.path(), workspace.path(), &config, &cancel); worker.join().unwrap();
    assert!(!output.success); assert!(output.cancelled); assert!(!output.outcome_unknown); assert_eq!(output.exit_code, Some(137));
    let log = fs::read_to_string(data.path().join("fixture-calls")).unwrap(); assert!(log.contains("\"kill\"")); assert!(!log.contains("prune") && !log.contains("--force"));
}

#[test]
fn container_start_race_cannot_release_slot_before_created_container_is_removed() {
    let (_fixture, data, workspace, config) = fixture("nostart-rm-fail");
    let output = execute(data.path(), workspace.path(), &config, &AtomicBool::new(false));
    assert!(output.outcome_unknown); assert_eq!(output.exit_code, None);
    let store = PersistentKvStore::from_app_data(data.path()).unwrap(); assert!(journal::runs(&store).unwrap()[0].pending());
    assert!(journal::configure(&store, &ShellBackend::Local {}).is_err());
    fs::write(data.path().join("fixture-mode"), "nostart").unwrap();
    let recovered = reconcile(&store, false).unwrap(); assert_eq!(recovered[0].state, RunState::NotStarted);
    assert!(recovered[0].cleanup_complete); assert_eq!(recovered[0].exit_code, None);
}

#[test]
fn container_process_lock_prevents_live_owner_from_being_reconciled_or_deleted() {
    let data = tempfile::tempdir().unwrap(); let store = PersistentKvStore::from_app_data(data.path()).unwrap();
    let lease = RunLock::acquire(&store).unwrap(); assert!(RunLock::acquire(&store).is_err());
    assert!(reconcile(&store, false).is_err()); drop(lease); assert!(RunLock::acquire(&store).is_ok());
}

const OPERATION: &str = "b1e8d5d4-1163-4201-b815-72a0b668c881";
fn execute_operation(data: &Path, workspace: &Path, config: &ShellBackend) -> CommandResult {
    let store=PersistentKvStore::from_app_data(data).unwrap();let root=WorkspaceState::new(workspace.into());
    run(&store,config,&root,"/bin/sh".into(),vec!["-c".into(),"synthetic-never-executed".into()],None,
        Some(2),None,None,None,&AtomicBool::new(false),Some(OPERATION.into())).unwrap()
}

#[test]
fn refuses_unexpected_start_without_taking_ownership_even_after_restart() {
    let (_fixture, data, workspace, config) = fixture("unexpected-start");
    let output = execute_operation(data.path(), workspace.path(), &config);
    assert!(output.outcome_unknown && !output.success);
    let store = PersistentKvStore::from_app_data(data.path()).unwrap();
    assert!(reconcile(&store, true).unwrap()[0].start_conflict);
    let calls = fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    assert!(!calls.contains("\"start\"") && !calls.contains("\"rm\"") && !calls.contains("\"kill\""));
}

#[test]
fn failed_attach_cannot_report_verified_success_from_an_exit_code_alone() {
    let (_fixture, data, workspace, config) = fixture("attach-failed");
    let output = execute_operation(data.path(), workspace.path(), &config);
    assert_eq!(output.exit_code, Some(0));
    assert!(!output.success);
}

#[test]
fn contradictory_start_history_cannot_be_cleared_by_readonly_recovery_or_disappearance() {
    let (_fixture, data, workspace, config) = fixture("unknown");
    assert!(execute_operation(data.path(), workspace.path(), &config).outcome_unknown);
    let store = PersistentKvStore::from_app_data(data.path()).unwrap();
    let root = WorkspaceState::new(workspace.path().into());
    let state = data.path().join("fixture-state");
    let name = journal::runs(&store).unwrap()[0].name.clone();
    journal::update(&store, &name, |run| {
        run.start_requested = false;
        run.state = RunState::Prepared;
        Ok(())
    }).unwrap();
    fs::write(&state, format!("{name}\nexited\n0")).unwrap();
    let inspect = || inspect_operation(&store, &root, &workspace.path().to_string_lossy(), OPERATION).unwrap();
    assert_eq!(inspect()["state"], "unknown");
    assert!(reconcile(&store, false).unwrap()[0].pending());
    let id = "c".repeat(64);
    assert!(release_conflict(&store, name.as_str(), &id).is_err());
    fs::remove_file(state).unwrap();
    assert_eq!(inspect()["state"], "unknown");
    assert!(reconcile(&store, false).unwrap()[0].pending());
    assert!(journal::configure(&store, &ShellBackend::Local {}).is_err());
    assert!(release_conflict(&store, &name, &"a".repeat(64)).is_err());
    let guard = RunLock::acquire(&store).unwrap();
    assert!(release_conflict(&store, &name, &id).is_err());
    drop(guard);
    release_conflict(&store, &name, &id).unwrap();
    assert!(release_conflict(&store, &name, &id).is_err());
    assert_eq!(inspect()["state"], "unknown");
    let entry = journal::runs(&store).unwrap().remove(0);
    assert!(entry.start_conflict && entry.cleanup_complete && !entry.pending());
    assert!(journal::begin(&store, &config, entry).is_err());
    journal::configure(&store, &ShellBackend::Local {}).unwrap();
    let calls = fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    assert!(!calls.contains("\"rm\"") && !calls.contains("\"kill\""));
    assert_eq!(calls.lines().filter(|line| line.contains("\"start\"")).count(), 1);
}

#[test]
fn task_operation_recovers_exact_exit_after_store_reopen_without_replay_or_cleanup() {
    let (_fixture,data,workspace,config)=fixture("unknown");
    assert!(execute_operation(data.path(),workspace.path(),&config).outcome_unknown);
    let before=fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    let state=fs::read_to_string(data.path().join("fixture-state")).unwrap();let name=state.lines().next().unwrap();
    fs::write(data.path().join("fixture-state"),format!("{name}\nexited\n7")).unwrap();
    let store=PersistentKvStore::from_app_data(data.path()).unwrap();let root=WorkspaceState::new(workspace.path().into());
    let recovered=inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).unwrap();
    assert_eq!(recovered,serde_json::json!({"operationId":OPERATION,"state":"exited","exitCode":7}));
    assert_eq!(journal::runs(&store).unwrap()[0].operation_id.as_deref(),Some(OPERATION));
    let after=fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    for line in after[before.len()..].lines() {assert!(line.contains("\"inspect\""),"只读恢复包含其他调用：{line}");}
    fs::remove_file(data.path().join("fixture-state")).unwrap();
    assert_eq!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).unwrap()["exitCode"],7,
        "已持久退出事实不会因容器被外部清理而丢失");
    assert_eq!(fs::read_to_string(data.path().join("fixture-calls")).unwrap(),after);
    assert_eq!(after.lines().filter(|line|line.contains("\"start\"")).count(),1);
}

#[test]
fn task_operation_requires_exact_project_id_and_releases_no_live_owner() {
    let (_fixture,data,workspace,config)=fixture("unknown");execute_operation(data.path(),workspace.path(),&config);
    let store=PersistentKvStore::from_app_data(data.path()).unwrap();let other=tempfile::tempdir().unwrap();
    let other_root=WorkspaceState::new(other.path().into());let root=WorkspaceState::new(workspace.path().into());
    let before=fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    assert_eq!(inspect_operation(&store,&other_root,&other.path().to_string_lossy(),OPERATION).unwrap()["state"],"unknown");
    assert_eq!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),"b1e8d5d4-1163-4201-b815-72a0b668c882").unwrap()["state"],"unknown");
    assert!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),"bad").is_err());
    let lock=RunLock::acquire(&store).unwrap();assert!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).is_err());drop(lock);
    assert_eq!(fs::read_to_string(data.path().join("fixture-calls")).unwrap(),before);
    let state=fs::read_to_string(data.path().join("fixture-state")).unwrap();
    fs::write(data.path().join("fixture-state"),format!("{}\nexited\n0",state.lines().next().unwrap())).unwrap();
    assert_eq!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).unwrap()["exitCode"],0);
}

#[test]
fn task_operation_does_not_infer_success_from_missing_or_unstarted_inflight_container() {
    let (_fixture,data,workspace,config)=fixture("unknown");execute_operation(data.path(),workspace.path(),&config);
    let store=PersistentKvStore::from_app_data(data.path()).unwrap();let root=WorkspaceState::new(workspace.path().into());
    let state=fs::read_to_string(data.path().join("fixture-state")).unwrap();let name=state.lines().next().unwrap();
    fs::write(data.path().join("fixture-state"),format!("{name}\ncreated\n0")).unwrap();
    assert_eq!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).unwrap()["state"],"unknown");
    fs::remove_file(data.path().join("fixture-state")).unwrap();
    assert_eq!(inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).unwrap()["state"],"unknown");
    // 模拟只保存create意图、从未发出start的独立恢复点。
    journal::update(&store,name,|run|{run.start_requested=false;Ok(())}).unwrap();
    let receipt=inspect_operation(&store,&root,&workspace.path().to_string_lossy(),OPERATION).unwrap();
    assert_eq!(receipt["state"],"not-started");assert!(receipt["exitCode"].is_null());
    let log=fs::read_to_string(data.path().join("fixture-calls")).unwrap();assert!(!log.contains("\"rm\"")&&!log.contains("\"kill\""));
}

#[cfg(feature = "native-cli-runtime")]
#[test]
fn native_agent_restart_preserves_operation_link_and_readonly_inspection_without_replay() {
    let (_fixture,data,workspace,_config)=fixture("unknown");
    let script=format!(r#"(async()=>{{
      const request={{cmd:'/bin/sh',args:['-c','synthetic-never-executed'],operationId:{id}}};
      const output=await invoke('exec_command',{{...request,commandTicket:(await invoke('prepare_command',{{request}})).ticket}});
      return JSON.stringify(output);
    }})()"#,id=serde_json::json!(OPERATION));
    let output=tauri::async_runtime::block_on(crate::js_runtime::evaluate_with_command_policy(&script,data.path(),Some(workspace.path()),
        true,false,Arc::new(AtomicBool::new(false)),std::time::Duration::from_secs(15))).unwrap();
    assert_eq!(output["outcome_unknown"],true);
    let state=fs::read_to_string(data.path().join("fixture-state")).unwrap();
    fs::write(data.path().join("fixture-state"),format!("{}\nexited\n0",state.lines().next().unwrap())).unwrap();
    let before=fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    let query=format!(r#"(async()=>JSON.stringify(await invoke('inspect_container_operation',{{operationId:{id},workspacePath:{root}}})))()"#,
        id=serde_json::json!(OPERATION),root=serde_json::json!(workspace.path().to_string_lossy()));
    let output=tauri::async_runtime::block_on(crate::js_runtime::evaluate_with_command_policy(&query,data.path(),Some(workspace.path()),
        false,false,Arc::new(AtomicBool::new(false)),std::time::Duration::from_secs(15))).unwrap();
    assert_eq!(output["operationId"],OPERATION);assert_eq!(output["state"],"exited");assert_eq!(output["exitCode"],0);
    let after=fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    assert_eq!(after[before.len()..].lines().count(),1);assert!(after[before.len()..].contains("\"inspect\""));
}

#[cfg(feature = "native-cli-runtime")]
#[test]
fn container_native_runtime_preserves_backend_and_cannot_rewrite_policy_or_escalate_readonly() {
    let (_fixture, data, workspace, _config) = fixture("exit7");
    let script = format!(r#"(async()=>{{
      let protectedPolicy=false;
      try {{ await invoke('persistent_kv_set',{{key:{key},value:'{{"backend":"local"}}'}}); }}
      catch(error) {{ protectedPolicy=String(error).includes('Agent'); }}
      const environment=await invoke('get_runtime_environment');
      const request={{cmd:'/bin/sh',args:['-c','synthetic-never-executed'],backend:'local',sandboxed:false}};
      const command=await invoke('exec_command',{{...request,commandTicket:(await invoke('prepare_command',{{request}})).ticket}});
      return JSON.stringify({{protectedPolicy,environment,command}});
    }})()"#, key = serde_json::json!(journal::CONFIG_KEY));
    let output = tauri::async_runtime::block_on(crate::js_runtime::evaluate_with_command_policy(&script, data.path(), Some(workspace.path()),
        true, false, Arc::new(AtomicBool::new(false)), std::time::Duration::from_secs(15))).unwrap();
    assert_eq!(output["protectedPolicy"], true); assert_eq!(output["environment"]["os"], "linux");
    assert_eq!(output["command"]["exit_code"], 7); assert_eq!(output["command"]["sandboxed"], true);
    let before = fs::read_to_string(data.path().join("fixture-calls")).unwrap();
    let readonly = r#"(async()=>{try{await invoke('exec_command',{cmd:'must-not-run',args:[],allowWrite:true,executionMode:'full-auto'});return 'incorrect'}catch(error){return JSON.stringify({denied:String(error).includes('只读')})}})()"#;
    let output = tauri::async_runtime::block_on(crate::js_runtime::evaluate_with_command_policy(readonly, data.path(), Some(workspace.path()),
        false, false, Arc::new(AtomicBool::new(false)), std::time::Duration::from_secs(5))).unwrap();
    assert_eq!(output["denied"], true); assert_eq!(fs::read_to_string(data.path().join("fixture-calls")).unwrap(), before);
}
