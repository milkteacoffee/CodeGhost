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
fn preparation_reports_effective_scope_without_command_or_environment_values() {
    let (dir, store, ws) = setup();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    let mut req = request();
    req.cwd = Some("sub".into());
    let prepared = prepare(&store, &ws, true, req).unwrap();
    let report = serde_json::to_value(&prepared).unwrap();
    let scope = &report["boundary"];
    assert_eq!(scope["kind"], "appContainer");
    assert_eq!(scope["timeoutSecs"], 12);
    assert_ne!(scope["root"], report["directory"]);
    assert!(same_file::is_same_file(scope["root"].as_str().unwrap(), dir.path()).unwrap());
    for value in ["TEST_A", "synthetic", "marker"] { assert!(!report.to_string().contains(value)); }
    let local = prepare(&store, &ws, false, Request { timeout_secs: None, ..request() }).unwrap();
    let local = serde_json::to_value(local).unwrap();
    assert_eq!(local["boundary"]["kind"], "local");
    assert_eq!(local["boundary"]["timeoutSecs"], 120);
    let grant = ws.begin_run_access(&crate::run_access::RunAccessRequest {
        workspace_path: dir.path().to_string_lossy().into(), run_id: "shell-scope".into(),
        execution_mode: ExecutionMode::Fullauto, access_scope: "project".into(),
        read_only: false, computer: false, computer_target: None,
    }).unwrap();
    let req = Request { execution_mode: Some(serde_json::from_value(json!({"grant":grant})).unwrap()), ..request() };
    let granted = prepare(&store, &ws, true, req).unwrap();
    assert_eq!(serde_json::to_value(granted).unwrap()["boundary"]["kind"], "unrestricted");
}

#[test]
fn script_change_or_replacement_invalidates_the_ticket_even_in_a_subdirectory() {
    let (dir, store, ws) = setup();
    let cwd = dir.path().join("scripts");
    std::fs::create_dir(&cwd).unwrap();
    let entry = cwd.join("task.cjs");
    let req = || Request {
        cmd: "node".into(),
        args: vec!["task.cjs".into()],
        cwd: Some("scripts".into()),
        ..request()
    };
    for case in 0..3 {
        let source = "require('fs').writeFileSync('marker','a')";
        std::fs::write(&entry, source).unwrap();
        let approved = prepare(&store, &ws, false, req()).unwrap();
        assert!(!serde_json::to_string(&approved).unwrap().contains("writeFileSync"));
        match case {
            0 => std::fs::write(&entry, source.replace("'a'", "'b'")).unwrap(),
            1 => {
                std::fs::rename(&entry, cwd.join("previous.cjs")).unwrap();
                std::fs::write(&entry, source).unwrap();
            }
            _ => std::fs::remove_file(&entry).unwrap(),
        }
        assert!(!send(&store, &ws, &approved.ticket, req(), false));
        assert!(!cwd.join("marker").exists());
        assert!(!send(&store, &ws, &approved.ticket, req(), false));
    }
    std::fs::write(&entry, "require('fs').writeFileSync('marker','ok')").unwrap();
    let fresh = prepare(&store, &ws, false, req()).unwrap();
    assert!(send(&store, &ws, &fresh.ticket, req(), false));
    assert_eq!(std::fs::read_to_string(cwd.join("marker")).unwrap(), "ok");
}

#[test]
fn interpreter_entries_and_package_scripts_are_rechecked_before_execution() {
    let (dir, store, ws) = setup();
    for (cmd, args, file) in [
        ("node", vec!["--test", "test.mjs"], "test.mjs"),
        ("python3", vec!["-u", "job.py"], "job.py"),
        ("pwsh", vec!["-NoProfile", "-File", "job.ps1"], "job.ps1"),
        ("bash", vec!["job.sh"], "job.sh"),
        ("npm", vec!["run", "build"], "package.json"),
    ] {
        let path = dir.path().join(file);
        std::fs::write(&path, "original").unwrap();
        let req = || Request { cmd: cmd.into(), args: args.iter().map(|s| s.to_string()).collect(), ..request() };
        let approved = prepare(&store, &ws, false, req()).unwrap();
        std::fs::write(&path, "modified").unwrap();
        assert!(take(&store, &ws, false, &req(), &approved.ticket).is_err(), "{cmd}");
    }
}

#[test]
fn changed_entry_resolution_consumes_the_ticket() {
    let (dir, store, ws) = setup();
    let sub = dir.path().join("sub");
    std::fs::create_dir(&sub).unwrap();
    let req = || Request { cmd: "node".into(), args: vec!["./entry.cjs".into()], cwd: Some("sub".into()), ..request() };
    let ticket = prepare(&store, &ws, false, req()).unwrap().ticket;
    std::fs::write(sub.join("entry.cjs"), "original").unwrap();
    assert!(take(&store, &ws, false, &req(), &ticket).is_err());
    let npm = || Request { cmd: "npm".into(), args: vec!["test".into()], ..req() };
    std::fs::write(dir.path().join("package.json"), "{}").unwrap();
    let ticket = prepare(&store, &ws, false, npm()).unwrap().ticket;
    std::fs::write(sub.join("package.json"), "{}").unwrap();
    assert!(take(&store, &ws, false, &npm(), &ticket).is_err());
    assert!(prepare(&store, &ws, false, Request { args: vec!["../../outside.cjs".into()], ..req() }).is_err());
    let root = ws.root().unwrap();
    let container_req = |path: &str| Request { args: vec![path.into()], ..req() };
    assert!(entry::capture(&root, &root, &container_req("/workspace/sub/entry.cjs"), true).unwrap().is_some());
    assert!(entry::capture(&root, &root, &container_req("/opt/bin/script.cjs"), true).unwrap().is_none());
    let inline = Request { args: vec!["-e".into(), "require('./entry.cjs')".into()], ..req() };
    assert!(entry::capture(&root, &root, &inline, false).unwrap().is_none());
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
        if matches!(next, ShellBackend::Container { .. }) {
            let prepared = prepare(&store, &ws, true, request()).unwrap();
            assert_eq!(serde_json::to_value(&prepared).unwrap()["boundary"]["kind"], "container");
            discard(&ws, &prepared.ticket).unwrap();
        }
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
