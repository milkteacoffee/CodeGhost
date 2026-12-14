use std::fs;
use crate::{workspace::WorkspaceState, execution_mode::ExecutionMode};

#[test]
fn review_security_hardlinks_cannot_mutate_outside_file() {
    let project = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("outside.txt"); fs::write(&secret, "original").unwrap();
    fs::hard_link(&secret, project.path().join("linked.txt")).unwrap();
    let workspace = WorkspaceState::new(project.path().to_path_buf());
    assert!(workspace.resolve_for_write_for(None, "linked.txt").is_err());
    assert!(crate::atomic_text::write(&workspace, None, "linked.txt", b"overwrite").is_err());
    assert_eq!(fs::read_to_string(secret).unwrap(), "original");
}

#[test]
#[cfg_attr(windows, ignore = "需要符号链接创建权限；当前账号不具备，不把未执行记为通过")]
fn review_security_dangling_links_and_link_ancestors_are_rejected() {
    let project = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("missing.txt"); let link = project.path().join("dangling.txt");
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&target, &link).expect("requires Windows developer-mode symlink support for this security test");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let workspace = WorkspaceState::new(project.path().to_path_buf());
    assert!(workspace.resolve_for_write_for(None, "dangling.txt").is_err());
    assert!(crate::atomic_text::write(&workspace, None, "dangling.txt", b"must not escape").is_err());
    assert!(!target.exists());
}

#[cfg(windows)]
#[test]
fn review_security_directory_junction_cannot_redirect_a_new_write() {
    let project = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let link = project.path().join("redirect");
    let status = crate::process_command::background_command("cmd.exe")
        .args(["/D", "/C", "mklink", "/J"]).arg(&link).arg(outside.path()).output().unwrap();
    assert!(status.status.success(), "junction fixture creation must actually succeed");
    let workspace = WorkspaceState::new(project.path().to_path_buf());
    assert!(crate::atomic_text::write(&workspace, None, "redirect/missing.txt", b"outside").is_err());
    assert!(!outside.path().join("missing.txt").exists());
    fs::remove_dir(link).unwrap();
}

#[test]
fn review_security_plan_and_fullauto_cannot_enlarge_write_roots() {
    let project = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(project.path().to_path_buf());
    let plan = workspace.for_execution(Some(ExecutionMode::Plan));
    assert!(plan.resolve_for_write_for(None, "blocked.txt").is_err());
    let full = workspace.for_execution(Some(ExecutionMode::Fullauto));
    assert!(full.resolve_for_write_for(None, &outside.path().join("outside.txt").to_string_lossy()).is_err());
    assert!(full.resolve_for_write_for(None, "allowed.txt").is_ok());
}

#[test]
fn review_security_atomic_text_writes_complete_bytes() {
    let project = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(project.path().to_path_buf());
    crate::atomic_text::write(&workspace, None, "src/file.txt", b"first").unwrap();
    crate::atomic_text::write(&workspace, None, "src/file.txt", b"second").unwrap();
    assert_eq!(fs::read(project.path().join("src/file.txt")).unwrap(), b"second");
    assert_eq!(fs::read_dir(project.path().join("src")).unwrap().count(), 1);
}
