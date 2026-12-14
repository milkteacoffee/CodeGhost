use super::*;
use std::{path::Path, sync::Arc};
fn git(root: &Path, args: &[&str]) -> String {
    let output=crate::process_command::background_command("git")
        .env("GIT_CONFIG_NOSYSTEM","1").env("GIT_CONFIG_GLOBAL",if cfg!(windows){"NUL"}else{"/dev/null"})
        .args(["-c","user.name=Fixture","-c","user.email=fixture@example.invalid"]).args(args).current_dir(root).output().unwrap();
    assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap().trim().into()
}
fn fixture() -> (tempfile::TempDir, WorkspaceState, PathBuf, PathBuf) {
    let dir=tempfile::tempdir().unwrap();
    let repo=dir.path().join("repo");let remote=dir.path().join("remote.git");
    git(dir.path(),&["init","--template=","-b","main",repo.to_str().unwrap()]);
    git(dir.path(),&["init","--template=","--bare",remote.to_str().unwrap()]);
    std::fs::write(repo.join("file.txt"),"first").unwrap();
    git(&repo,&["add","file.txt"]);git(&repo,&["commit","-m","first"]);
    git(&repo,&["remote","add","origin",remote.to_str().unwrap()]);
    git(&repo,&["push","-u","origin","main"]);
    std::fs::write(repo.join("file.txt"),"second").unwrap();
    git(&repo,&["commit","-am","second"]);
    let workspace=WorkspaceState::new(dir.path().into());
    (dir,workspace,repo,remote)
}
fn send(workspace:&WorkspaceState, mode:Option<ExecutionMode>, ticket:&str)->PushOutcome {
    execute(workspace,&Default::default(),mode,ticket,None,&AtomicBool::new(false),false)
}
#[test]
fn native_ticket_is_single_use_and_pushes_only_the_prepared_commit() {
    let (_dir,workspace,repo,remote)=fixture();
    let prepared=prepare(&workspace,None,repo.to_str().unwrap(),None).unwrap();
    let json=serde_json::to_string(&prepared).unwrap();
    assert!(!json.contains("\"url\""));
    assert_eq!(prepared.ticket.len(),64);
    let result=send(&workspace,None,&prepared.ticket);
    assert!(!result.not_started);assert!(result.output.success);
    assert_eq!(git(&remote,&["rev-parse","refs/heads/main"]),prepared.commit);
    assert!(send(&workspace,None,&prepared.ticket).not_started);
}
#[test]
fn native_ticket_rejects_changed_commit_branch_and_remote_before_sending() {
    for kind in ["commit","branch","remote"] {
        let (dir,workspace,repo,remote)=fixture();
        let old=git(&remote,&["rev-parse","refs/heads/main"]);
        let prepared=prepare(&workspace,None,repo.to_str().unwrap(),None).unwrap();
        match kind {
            "commit"=>{std::fs::write(repo.join("file.txt"),"third").unwrap();git(&repo,&["commit","-am","third"]);},
            "branch"=>{git(&repo,&["branch","other"]);git(&repo,&["symbolic-ref","HEAD","refs/heads/other"]);},
            _=>{git(&repo,&["remote","set-url","--push","origin",dir.path().join("missing.git").to_str().unwrap()]);}
        }
        let result=send(&workspace,None,&prepared.ticket);
        assert!(result.not_started);assert!(!result.output.outcome_unknown);
        assert_eq!(git(&remote,&["rev-parse","refs/heads/main"]),old);
        assert!(send(&workspace,None,&prepared.ticket).not_started);
    }
}
#[test]
fn native_ticket_is_consumed_atomically_for_concurrent_callers() {
    let (_dir,workspace,repo,remote)=fixture();
    let prepared=prepare(&workspace,None,repo.to_str().unwrap(),None).unwrap();
    let workspace=Arc::new(workspace);let barrier=Arc::new(std::sync::Barrier::new(2));
    let threads:Vec<_>=(0..2).map(|_|{
        let workspace=workspace.clone();let barrier=barrier.clone();let token=prepared.ticket.clone();
        std::thread::spawn(move||{barrier.wait();send(&workspace,None,&token)})
    }).collect();
    let results:Vec<_>=threads.into_iter().map(|thread|thread.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r|r.not_started).count(),1);
    assert_eq!(results.iter().filter(|r|r.output.success).count(),1);
    assert_eq!(git(&remote,&["rev-parse","refs/heads/main"]),prepared.commit);
}
#[test]
fn native_ticket_binds_run_grant_and_rejects_revocation_expiry_and_restart() {
    let (dir,workspace,repo,remote)=fixture();
    let old=git(&remote,&["rev-parse","refs/heads/main"]);
    let request=crate::run_access::RunAccessRequest {workspace_path:dir.path().to_string_lossy().into(),run_id:"push-test".into(),
        execution_mode:ExecutionMode::Fullauto,access_scope:"project".into(),read_only:false,computer:false,computer_target:None};
    let grant=workspace.begin_run_access(&request).unwrap();
    let mode=Some(serde_json::from_value(serde_json::json!({"grant":grant})).unwrap());
    let active=workspace.for_execution(mode);
    let prepared=prepare(&active,mode,repo.to_str().unwrap(),None).unwrap();
    assert!(send(&active,None,&prepared.ticket).not_started);
    let prepared=prepare(&active,mode,repo.to_str().unwrap(),None).unwrap();
    workspace.revoke_run_access(&grant).unwrap();
    assert!(send(&active,mode,&prepared.ticket).not_started);
    let prepared=prepare(&workspace,None,repo.to_str().unwrap(),None).unwrap();
    workspace.push_intents.entries.lock().unwrap().get_mut(&crate::run_access::parse_key(&prepared.ticket).unwrap()).unwrap().deadline=Instant::now();
    assert!(send(&workspace,None,&prepared.ticket).not_started);
    let prepared=prepare(&workspace,None,repo.to_str().unwrap(),None).unwrap();
    assert!(send(&WorkspaceState::new(dir.path().into()),None,&prepared.ticket).not_started);
    discard(&workspace,&prepared.ticket).unwrap();
    assert!(send(&workspace,None,&prepared.ticket).not_started);
    assert_eq!(git(&remote,&["rev-parse","refs/heads/main"]),old);
}
#[test]
fn native_preparation_rejects_readonly_multiple_targets_and_address_rewriting() {
    let (_dir,workspace,repo,remote)=fixture();
    assert!(prepare(&workspace.for_execution(Some(ExecutionMode::Plan)),Some(ExecutionMode::Plan),repo.to_str().unwrap(),None).is_err());
    git(&repo,&["remote","set-url","--add","--push","origin",remote.to_str().unwrap()]);
    git(&repo,&["remote","set-url","--add","--push","origin",remote.to_str().unwrap()]);
    assert!(prepare(&workspace,None,repo.to_str().unwrap(),None).is_err());
    git(&repo,&["config","--unset-all","remote.origin.pushurl"]);
    git(&repo,&["config","url.https://fixture.invalid/.insteadOf","https://rewrite.invalid/"]);
    assert!(prepare(&workspace,None,repo.to_str().unwrap(),None).is_err());
}
