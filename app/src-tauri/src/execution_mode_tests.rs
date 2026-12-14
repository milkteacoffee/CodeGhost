use crate::{execution_mode::ExecutionMode, workspace::WorkspaceState};
use std::fs;

fn machine_access(state: &WorkspaceState) -> WorkspaceState {
    let request = crate::run_access::RunAccessRequest { workspace_path: state.root().unwrap().to_string_lossy().into_owned(),
        run_id: "native-access-regression".into(), execution_mode: ExecutionMode::Fullauto, access_scope: "machine".into(),
        read_only: false, computer: false, computer_target: None };
    let token = state.begin_run_access(&request).unwrap();
    state.for_execution(Some(serde_json::from_value(serde_json::json!({"grant":token})).unwrap()))
}

#[test]
fn full_access_is_per_call_and_other_modes_still_reject_outside_paths() {
    let chat = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(chat.path().to_path_buf());
    let target = project.path().join("outside.txt");
    fs::write(&target, "before").unwrap();
    let text = target.to_string_lossy();
    for mode in [ExecutionMode::Plan, ExecutionMode::Autoedit] {
        let scoped = state.for_execution(Some(mode));
        assert!(scoped.resolve_existing_for(None, &text).is_err());
        assert!(scoped.resolve_for_write_for(None, &text).is_err());
    }
    let full = machine_access(&state);
    assert_eq!(full.resolve_existing_for(None, &text).unwrap(), target.canonicalize().unwrap());
    let written = crate::fs_tools::write_file_in_workspace(&full, text.to_string(), "after".into(), None);
    assert!(written.success, "{:?}", written.error);
    assert_eq!(fs::read_to_string(&target).unwrap(), "after");
    let nested = project.path().join("new/sub/file.txt");
    assert!(crate::fs_tools::write_file_in_workspace(&full, nested.to_string_lossy().into_owned(), "new".into(), None).success);
    assert!(state.resolve_existing_for(None, &text).is_err());
    assert!(full.for_execution(None).resolve_existing_for(None, &text).is_err());
    assert!(state.root_for(Some(&project.path().to_string_lossy())).is_err());
}

#[test]
fn full_access_runs_subprocesses_in_another_directory_with_real_output() {
    let chat = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(chat.path().to_path_buf());
    let target = project.path().join("child-created.txt");
    let script = "require('node:child_process').execFileSync(process.execPath,['-e',\"require('node:fs').writeFileSync(process.argv[1],'child-ok')\",process.argv[1]]);console.log('verified')";
    let full = machine_access(&state);
    let result = crate::terminal::run_command(&full, &crate::system_resources::ResourceState::new(),
        "node".into(), vec!["-e".into(), script.into(), target.to_string_lossy().into_owned()],
        Some(project.path().to_string_lossy().into_owned()), Some(20), None, None, Some(false),
        &std::sync::atomic::AtomicBool::new(false), !full.has_full_access()).unwrap();
    assert!(result.success, "{}", result.stderr);
    assert!(!result.sandboxed);
    assert!(result.stdout.contains("verified"));
    assert_eq!(fs::read_to_string(&target).unwrap(), "child-ok");
    assert!(state.resolve_existing_for(None, &target.to_string_lossy()).is_err());
}

#[test]
fn full_access_git_stays_per_call_and_does_not_authorize_external_roots() {
    let chat = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(chat.path().to_path_buf());
    let repo = project.path().to_string_lossy().into_owned();
    let restricted = state.for_execution(Some(ExecutionMode::Autoedit));
    assert!(!crate::git_tools::git_init_in_workspace(&restricted, repo.clone(), None).success);
    assert!(!project.path().join(".git").exists());
    let full = machine_access(&state);
    let result = crate::git_tools::git_init_in_workspace(&full, repo.clone(), None);
    assert!(result.success, "{:?}", result.error);
    let status = crate::git_tools::git_status_in_workspace(&full, repo.clone(), None);
    assert!(status.success, "{:?}", status.error);
    assert!(!crate::git_tools::git_status_in_workspace(&state, repo, None).success);
    assert!(state.root_for(Some(&project.path().to_string_lossy())).is_err());
}

#[cfg(windows)]
#[test]
fn controlled_command_cannot_write_outside_and_full_access_can() {
    let chat = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(chat.path().to_path_buf());
    let target = outside.path().join("probe.txt");
    for mode in [ExecutionMode::Autoedit, ExecutionMode::Fullauto] {
        let scoped = if mode == ExecutionMode::Fullauto { machine_access(&state) } else { state.for_execution(Some(mode)) };
        let result = crate::terminal::run_command(&scoped, &crate::system_resources::ResourceState::new(),
            "node".into(), vec!["-e".into(), "require('node:fs').writeFileSync(process.argv[1],'probe')".into(), target.to_string_lossy().into_owned()],
            None, Some(20), None, None, Some(false), &std::sync::atomic::AtomicBool::new(false), !scoped.has_full_access()).unwrap();
        assert_eq!(result.sandboxed, mode != ExecutionMode::Fullauto);
        assert_eq!(result.success, mode == ExecutionMode::Fullauto, "{}", result.stderr);
        assert_eq!(target.exists(), mode == ExecutionMode::Fullauto);
    }
}

#[test]
fn project_fullauto_command_grant_starts_without_tree_preparation_and_remains_revocable() {
    let project = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(project.path().into());
    let nested = project.path().join("many-unrelated-files");
    fs::create_dir(&nested).unwrap();
    for index in 0..3000 { fs::write(nested.join(format!("{index}.txt")), "unrelated").unwrap(); }
    let request = crate::run_access::RunAccessRequest { workspace_path: project.path().to_string_lossy().into_owned(),
        run_id: "project-command-regression".into(), execution_mode: ExecutionMode::Fullauto, access_scope: "project".into(),
        read_only: false, computer: false, computer_target: None };
    let token = state.begin_run_access(&request).unwrap();
    let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
    let access = state.for_execution(Some(mode));
    assert!(!access.commands_require_sandbox());
    assert!(!access.has_full_access());
    assert!(access.resolve_for_write_for(None, &outside.path().join("outside.txt").to_string_lossy()).is_err());
    let started = std::time::Instant::now();
    let result = crate::terminal::run_command(&access, &crate::system_resources::ResourceState::new(),
        "node".into(), vec!["-e".into(), "require('node:fs').writeFileSync('result.txt','verified');console.log('verified')".into()],
        None, Some(5), None, None, Some(false), &std::sync::atomic::AtomicBool::new(false), access.commands_require_sandbox()).unwrap();
    assert!(result.success && !result.sandboxed, "{}", result.stderr);
    assert_eq!(fs::read_to_string(project.path().join("result.txt")).unwrap(), "verified");
    assert!(started.elapsed() < std::time::Duration::from_secs(5), "不应等待整树标签准备");
    for mode in [ExecutionMode::Fullauto, ExecutionMode::Autoedit, ExecutionMode::Plan] {
        assert!(state.for_execution(Some(mode)).commands_require_sandbox(), "字符串模式不能签发命令授权");
    }
    let readonly = state.for_execution(Some(serde_json::from_value(serde_json::json!({"grant":token,"readOnly":true})).unwrap()));
    assert!(readonly.commands_require_sandbox());
    state.revoke_run_access(&token).unwrap();
    assert!(access.commands_require_sandbox());
    assert!(access.root().is_err());
}

#[test]
fn empty_directory_tool_rejects_roots_nonempty_storage_outside_and_readonly() {
    let project = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(project.path().into());
    for name in ["empty", "not-empty", ".codeghost", ".CODEGHOST/protected"] { fs::create_dir_all(project.path().join(name)).unwrap(); }
    fs::write(project.path().join("not-empty/file.txt"), "keep").unwrap();
    for path in [".", "not-empty", ".codeghost", ".CODEGHOST/protected", &outside.path().to_string_lossy()] {
        assert!(!crate::fs_tools::remove_empty_dir_in_workspace(&state, path.into(), None).success, "不应删除 {path}");
    }
    let readonly = state.for_execution(Some(ExecutionMode::Plan));
    assert!(!crate::fs_tools::remove_empty_dir_in_workspace(&readonly, "empty".into(), None).success);
    assert!(crate::fs_tools::remove_empty_dir_in_workspace(&state, "empty".into(), None).success);
    assert!(!project.path().join("empty").exists());
    assert!(project.path().join("not-empty/file.txt").exists());
    #[cfg(windows)]
    {
        let target = project.path().join("target"); fs::create_dir(&target).unwrap();
        let link = project.path().join("alias");
        let status = crate::process_command::background_command("cmd").args(["/d", "/c", "mklink", "/j"])
            .arg(&link).arg(&target).output().unwrap();
        assert!(status.status.success(), "{}", String::from_utf8_lossy(&status.stderr));
        assert!(!crate::fs_tools::remove_empty_dir_in_workspace(&state, link.to_string_lossy().into_owned(), None).success);
        assert!(target.exists()); fs::remove_dir(link).unwrap();
    }
}

#[test]
fn directory_checkpoint_failure_leaves_storage_untouched_and_next_file_can_be_saved() {
    let project = tempfile::tempdir().unwrap();
    fs::create_dir(project.path().join("empty")).unwrap();
    fs::write(project.path().join("file.txt"), "before").unwrap();
    let state = WorkspaceState::new(project.path().into());
    let error = crate::checkpoint::create_at(&state, None, "directory-regression", None, vec!["empty".into()]).unwrap_err();
    assert!(error.contains("CHECKPOINT_PATH_IS_DIRECTORY"));
    assert!(!project.path().join(".codeghost").exists());
    crate::checkpoint::create_at(&state, None, "directory-regression", None, vec!["file.txt".into()]).unwrap();
}
