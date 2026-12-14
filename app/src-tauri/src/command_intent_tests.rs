use super::*;
use serde_json::json;

fn request() -> Request {
    serde_json::from_value(json!({"cmd":"echo ok >> marker","args":[],"timeoutSecs":12,
        "operationId":"12345678-1234-1234-1234-123456789012","trackWorkspaceChanges":true,
        "env":{"TEST_A":"synthetic","TEST_B":"value"}})).unwrap()
}

fn setup() -> (tempfile::TempDir, PersistentKvStore, WorkspaceState) {
    let dir = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(&dir.path().join("data")).unwrap();
    let ws = WorkspaceState::new(dir.path().into());
    (dir,store,ws)
}

fn send(store: &PersistentKvStore, ws: &WorkspaceState, ticket: &str, req: Request, sandbox: bool) -> bool {
    match execute(store, ws, &Default::default(), sandbox, req, ticket, &AtomicBool::new(false)).unwrap() {
        Outcome::Refused { not_started, .. } => { assert!(not_started); false }
        Outcome::Executed(result) => { assert!(result.success, "{}",result.stderr); true }
    }
}

#[test]
fn concurrent_consumption_starts_exactly_one_real_process() {
    let (dir,store,ws) = setup();
    let prepared = prepare(&store,&ws,false,request()).unwrap();
    assert_eq!(prepared.ticket.len(),64);
    assert!(!serde_json::to_string(&prepared).unwrap().contains("synthetic"));
    let barrier = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        let threads:Vec<_> = (0..4).map(|_| scope.spawn(|| {
            barrier.wait();
            send(&store,&ws,&prepared.ticket,request(),false)
        })).collect();
        assert_eq!(threads.into_iter().map(|t| t.join().unwrap()).filter(|ok| *ok).count(),1);
    });
    assert_eq!(std::fs::read_to_string(dir.path().join("marker")).unwrap().trim(),"ok");
}

#[test]
fn a_different_directory_at_the_same_path_is_not_the_approved_target() {
    let (dir,store,ws) = setup();
    let working = dir.path().join("working");
    std::fs::create_dir(&working).unwrap();
    let req = || Request { cwd: Some("working".into()), ..request() };
    let prepared = prepare(&store,&ws,false,req()).unwrap();
    std::fs::rename(&working,dir.path().join("previous")).unwrap();
    std::fs::create_dir(&working).unwrap();
    assert!(!send(&store,&ws,&prepared.ticket,req(),false));
    assert!(!working.join("marker").exists());
}

#[test]
fn changes_in_authority_environment_or_request_consume_without_launch() {
    let (dir,store,ws) = setup();
    for case in 0..9 {
        let prepared = prepare(&store,&ws,false,request()).unwrap();
        let mut req = request();
        match case {
            0 => req.cmd.push(' '),
            1 => req.args.push("changed".into()),
            2 => req.cwd=Some("data".into()),
            3 => req.timeout_secs=Some(3),
            4 => req.env.as_mut().unwrap().clear(),
            5 => req.operation_id=None,
            6 => req.track_workspace_changes=Some(false),
            7 => req.execution_mode=Some(ExecutionMode::Fullauto),
            _ => (),
        }
        assert!(!send(&store,&ws,&prepared.ticket,req,case==8));
        assert!(!send(&store,&ws,&prepared.ticket,request(),false));
    }
    assert!(!dir.path().join("marker").exists());
}

#[test]
fn backend_switch_never_redirects_to_host_or_another_image() {
    let (dir,store,ws) = setup();
    let config = |ch: &str| ShellBackend::Container { engine:crate::container_policy::Engine::Docker,
        executable:dir.path().join("synthetic").to_string_lossy().into(),
        endpoint:if cfg!(windows) {"npipe:////./pipe/docker_engine".into()} else {"unix:///run/docker.sock".into()},
        image:format!("sha256:{}",ch.repeat(64)),uid:1000,gid:1000,sha256:"e".repeat(64) };
    for next in [config("a"),config("b"),ShellBackend::Local{}] {
        let prepared = prepare(&store,&ws,false,request()).unwrap();
        journal::configure(&store,&next).unwrap();
        assert!(!send(&store,&ws,&prepared.ticket,request(),false));
    }
    assert!(!dir.path().join("marker").exists());
    assert!(journal::runs(&store).unwrap().is_empty());
}

#[test]
fn expiry_restart_discard_and_revocation_do_not_allow_execution() {
    let (dir,store,ws) = setup();
    let mut req=request();
    req.execution_mode=Some(ExecutionMode::Plan);
    assert!(prepare(&store,&ws,false,req).is_err());
    let grant=ws.begin_run_access(&crate::run_access::RunAccessRequest {workspace_path:dir.path().to_string_lossy().into(),
        run_id:"shell-test".into(),execution_mode:ExecutionMode::Fullauto,access_scope:"project".into(),
        read_only:false,computer:false,computer_target:None}).unwrap();
    let granted=||Request{execution_mode:Some(serde_json::from_value(json!({"grant":grant})).unwrap()),..request()};
    let prepared=prepare(&store,&ws,false,granted()).unwrap();
    ws.revoke_run_access(&grant).unwrap();
    assert!(!send(&store,&ws,&prepared.ticket,granted(),false));
    let ticket=prepare(&store,&ws,false,request()).unwrap().ticket;
    ws.command_intents.0.lock().unwrap().get_mut(&crate::run_access::parse_key(&ticket).unwrap()).unwrap().0=Instant::now();
    assert!(!send(&store,&ws,&ticket,request(),false));
    let ticket=prepare(&store,&ws,false,request()).unwrap().ticket;
    assert!(!send(&store,&WorkspaceState::new(dir.path().into()),&ticket,request(),false));
    discard(&ws,&ticket).unwrap();
    assert!(!send(&store,&ws,&ticket,request(),false));
    assert!(!dir.path().join("marker").exists());
}
