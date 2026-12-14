use super::*;
#[test]
fn native_push_dispatch_binds_scoped_authority_and_stops_before_execution() {
    let fixture=tempfile::tempdir().unwrap();
    let repo=fixture.path().join("repo");let remote=fixture.path().join("remote.git");
    let git=|root:&std::path::Path,args:&[&str]| {
        let output=crate::process_command::background_command("git").args(["-c","user.name=Fixture","-c","user.email=fixture@example.invalid"])
            .args(args).current_dir(root).output().unwrap();
        assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
    };
    git(fixture.path(),&["init","--template=","-b","main",repo.to_str().unwrap()]);
    git(fixture.path(),&["init","--template=","--bare",remote.to_str().unwrap()]);
    std::fs::write(repo.join("fixture.txt"),"test").unwrap();
    git(&repo,&["add","fixture.txt"]);git(&repo,&["commit","-m","fixture"]);
    git(&repo,&["remote","add","origin",remote.to_str().unwrap()]);
    git(&repo,&["push","-u","origin","main"]);
    let store=PersistentKvStore::from_app_data(&fixture.path().join("data")).unwrap();
    let workspace=WorkspaceState::new(fixture.path().into());let leases=leases::Leases::new(store.app_data_root());let resources=Default::default();
    let args=json!({"repoPath":repo.to_str().unwrap()});
    assert!(dispatch(&store,Some(&workspace),&leases,false,None,&resources,"prepare_git_push",&args.to_string()).is_err());
    let prepared=dispatch(&store,Some(&workspace),&leases,true,None,&resources,"prepare_git_push",&args.to_string()).unwrap();
    assert!(prepared["ticket"].as_str().unwrap().len()==64);
    let commands=commands::Commands::new(true,false);
    commands.cancel(&json!({"commandId":"before-push"})).unwrap();
    let result=commands.prepared_push(&store,Some(&workspace),&json!({"ticket":prepared["ticket"],"commandId":"before-push"})).unwrap();
    assert_eq!(result["notStarted"],true);assert_eq!(result["output"]["success"],false);
    assert!(commands::Commands::new(false,false).prepared_push(&store,Some(&workspace),&json!({"ticket":prepared["ticket"]})).is_err());
    let prepared=dispatch(&store,Some(&workspace),&leases,true,None,&resources,"prepare_git_push",&args.to_string()).unwrap();
    dispatch(&store,Some(&workspace),&leases,true,None,&resources,"discard_git_push",&json!({"ticket":prepared["ticket"]}).to_string()).unwrap();
    let result=commands.prepared_push(&store,Some(&workspace),&json!({"ticket":prepared["ticket"]})).unwrap();
    assert_eq!(result["notStarted"],true);
    // Exercise the actual QuickJS invoke route and shared cancellation/registry wiring.
    let source=format!(r#"(async()=>{{
        const plan=await invoke('prepare_git_push',{{repoPath:{repo}}});
        const first=await invoke('execute_prepared_git_push',{{ticket:plan.ticket}});
        const repeated=await invoke('execute_prepared_git_push',{{ticket:plan.ticket}});
        return JSON.stringify({{first,repeated}});
    }})()"#,repo=serde_json::to_string(repo.to_str().unwrap()).unwrap());
    let value=tauri::async_runtime::block_on(evaluate_authorized(&source,&fixture.path().join("runtime-data"),Some(fixture.path()),true,
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),std::time::Duration::from_secs(15))).unwrap();
    let result=value;
    assert_eq!(result["first"]["notStarted"],false);
    assert_eq!(result["first"]["output"]["success"],true);
    assert_eq!(result["repeated"]["notStarted"],true);
    let prepared=dispatch(&store,Some(&workspace),&leases,true,None,&resources,"prepare_git_push",&args.to_string()).unwrap();
    let config=crate::container_policy::ShellBackend::Container {
        engine:crate::container_policy::Engine::Docker,executable:std::env::current_exe().unwrap().to_string_lossy().into(),
        endpoint:if cfg!(windows){"npipe:////./pipe/docker_engine".into()}else{"unix:///tmp/fixture.sock".into()},
        image:format!("sha256:{}","a".repeat(64)),sha256:"b".repeat(64),uid:1000,gid:1000
    };
    store.set(crate::container_journal::CONFIG_KEY,&serde_json::to_string(&config).unwrap()).unwrap();
    assert!(dispatch(&store,Some(&workspace),&leases,true,None,&resources,"prepare_git_push",&args.to_string()).is_err());
    let result=commands.prepared_push(&store,Some(&workspace),&json!({"ticket":prepared["ticket"]})).unwrap();
    assert_eq!(result["notStarted"],true);
    assert!(result["output"]["stderr"].as_str().unwrap().contains("关闭网络"));
    store.set(crate::container_journal::CONFIG_KEY,r#"{"backend":"local"}"#).unwrap();
    let result=commands.prepared_push(&store,Some(&workspace),&json!({"ticket":prepared["ticket"]})).unwrap();
    assert_eq!(result["notStarted"],true,"环境变更后不保留可重用的旧凭据");
}
