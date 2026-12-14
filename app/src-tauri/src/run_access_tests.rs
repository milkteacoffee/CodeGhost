use crate::{execution_mode::ExecutionMode, workspace::WorkspaceState, run_access::RunAccessRequest};

#[test]
fn automatic_computer_permission_keeps_project_files_scoped_and_rejects_readonly() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(root.path().into());
    let mut request = RunAccessRequest { workspace_path: root.path().to_string_lossy().into_owned(), run_id: "auto-desktop".into(),
        execution_mode: ExecutionMode::Autoedit, access_scope: "project".into(), read_only: false, computer: true, computer_target: Some("desktop-auto".into()) };
    let token = state.begin_run_access(&request).unwrap();
    let grant = state.computer_grant(&token).unwrap();
    assert!(grant.computer_desktop);
    assert!(!grant.full_access);
    let mode = serde_json::from_value(serde_json::json!({"grant": token})).unwrap();
    let path = outside.path().join("private.txt");
    std::fs::write(&path, "must-not-read").unwrap();
    assert!(state.for_execution(Some(mode)).resolve_existing(&path.to_string_lossy()).is_err());
    state.revoke_run_access(&token).unwrap();
    assert!(grant.check().is_err());
    request.read_only = true;
    assert!(state.begin_run_access(&request).is_err());
    request.read_only = false;
    request.execution_mode = ExecutionMode::Plan;
    assert!(state.begin_run_access(&request).is_err());
}

#[test]
fn automatic_computer_permission_requires_saved_explicit_opt_in() {
    let root = tempfile::tempdir().unwrap();
    let store = crate::persistent_kv::PersistentKvStore::from_app_data(root.path()).unwrap();
    let request = RunAccessRequest { workspace_path: root.path().to_string_lossy().into_owned(), run_id: "auto-desktop".into(),
        execution_mode: ExecutionMode::Fullauto, access_scope: "project".into(), read_only: false, computer: true, computer_target: Some("desktop-auto".into()) };
    assert!(crate::run_access::check_computer_preferences(&store, &request).is_err());
    store.set("codeghost.prefs.v1", "{\"executionAccess\":{\"computerEnabled\":true}}").unwrap();
    assert!(crate::run_access::check_computer_preferences(&store, &request).is_ok());
    store.set("codeghost.prefs.v1", "{\"executionAccess\":{\"computerEnabled\":false}}").unwrap();
    assert!(crate::run_access::check_computer_preferences(&store, &request).is_err());
}

#[test]
fn native_grant_binds_workspace_revokes_all_clones_and_keeps_legacy_modes_scoped() {
    let root = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(root.path().into());
    let target = outside.path().join("authorized.txt"); std::fs::write(&target, "before").unwrap();
    let path = target.to_string_lossy().into_owned();
    assert!(state.for_execution(Some(ExecutionMode::Fullauto)).resolve_existing(&path).is_err());
    let request = RunAccessRequest { workspace_path: root.path().to_string_lossy().into_owned(), run_id: "test-run".into(),
        execution_mode: ExecutionMode::Fullauto, access_scope: "machine".into(), read_only: false, computer: false, computer_target: None };
    let token = state.begin_run_access(&request).unwrap();
    let mode: ExecutionMode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
    let active = state.for_execution(Some(mode));
    assert_eq!(active.resolve_existing(&path).unwrap(), target.canonicalize().unwrap());
    assert!(crate::fs_tools::write_file_in_workspace(&active, path.clone(), "after".into(), None).success);
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "after");
    assert!(active.root_for(Some(&outside.path().to_string_lossy())).is_err());
    let child = root.path().join("src"); std::fs::create_dir(&child).unwrap();
    std::fs::write(root.path().join("root.txt"), "root-contract").unwrap();
    let (read, _) = active.resolve_read_for(Some(&child.to_string_lossy()), "../root.txt").unwrap();
    assert_eq!(std::fs::read_to_string(read).unwrap(), "root-contract");
    let (read, _) = active.resolve_read_for(Some(&child.to_string_lossy()), &path).unwrap();
    assert_eq!(std::fs::read_to_string(read).unwrap(), "after");
    state.revoke_run_access(&token).unwrap();
    assert!(active.resolve_existing(&path).is_err());
    assert!(state.for_execution(Some(mode)).resolve_existing(&path).is_err());
    assert!(state.resolve_existing(&path).is_err());
}

#[test]
fn project_readonly_forgery_and_computer_authority_fail_closed() {
    let root = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(root.path().into());
    let mut request = RunAccessRequest { workspace_path: root.path().to_string_lossy().into_owned(), run_id: "scoped-run".into(),
        execution_mode: ExecutionMode::Autoedit, access_scope: "project".into(), read_only: true, computer: false, computer_target: None };
    let token = state.begin_run_access(&request).unwrap();
    let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
    let scoped = state.for_execution(Some(mode));
    assert!(!crate::fs_tools::write_file_in_workspace(&scoped, "no.txt".into(), "no".into(), None).success);
    assert!(state.computer_grant(&token).is_err());
    request.workspace_path = outside.path().to_string_lossy().into_owned();
    assert!(state.begin_run_access(&request).is_err());
    let forged = serde_json::from_value(serde_json::json!({"grant":"0".repeat(64)})).unwrap();
    assert!(state.for_execution(Some(forged)).root().is_err());
    assert!(serde_json::from_value::<ExecutionMode>(serde_json::json!({"grant":"bad"})).is_err());
}
