use super::*;

#[test]
fn session_project_run_authority_restores_saved_root_from_child_and_rejects_foreign_parent() {
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().join("project"); let child = root.join("src");
    std::fs::create_dir_all(&child).unwrap();
    let store = PersistentKvStore::from_app_data(&fixture.path().join("data")).unwrap();
    store.set("codeghost.sessions", &json!({"work":[{"id":"saved-session","workspacePath":root,"projectRootPath":root,"messages":[]}]}).to_string()).unwrap();
    let workspace = WorkspaceState::new(child.clone()); let leases = leases::Leases::new(fixture.path());
    let resources = crate::system_resources::ResourceState::new();
    let mut args = json!({"sessionId":"saved-session","workspacePath":child,"projectRootPath":fixture.path()});
    assert!(dispatch(&store, Some(&workspace), &leases, true, None, &resources, "authorize_session_project", &args.to_string()).is_err());
    args["projectRootPath"] = json!(root);
    assert!(dispatch(&store, Some(&workspace), &leases, true, None, &resources, "authorize_session_project", &args.to_string()).is_ok());
    let token = workspace.begin_run_access(&crate::run_access::RunAccessRequest { workspace_path: root.to_string_lossy().into_owned(),
        run_id:"session-run".into(), execution_mode:crate::execution_mode::ExecutionMode::Fullauto,
        access_scope:"project".into(),read_only:false,computer:false,computer_target:None }).unwrap();
    let mode = serde_json::from_value(json!({"grant":token})).unwrap();
    std::fs::write(root.join("contract.txt"),"stable-root").unwrap();
    let read = workspace.for_execution(Some(mode)).resolve_read_for(Some(&child.to_string_lossy()), "../contract.txt");
    assert!(read.is_ok(), "稳定项目根应允许从子目录读取项目内父文件：{read:?}");
    assert_eq!(read.unwrap().0, root.join("contract.txt").canonicalize().unwrap());
    args["sessionId"] = json!("foreign");
    assert!(dispatch(&store, Some(&workspace), &leases, true, None, &resources, "authorize_session_project", &args.to_string()).is_err());
}

#[test]
fn graceful_interrupt_revokes_existing_grant_and_blocks_new_work() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    std::fs::create_dir(&root).unwrap();
    let cancelled = Arc::new(AtomicBool::new(false));
    let signal = cancelled.clone();
    let sink: EventSink = Arc::new(move |_| {
        signal.store(true, Ordering::Release);
        Ok(())
    });
    let source = r#"(async () => {
        const request = { workspacePath: ROOT, runId: 'cancel-test', executionMode: 'autoedit',
            accessScope: 'project', readOnly: false, computer: false };
        const grant = await invoke('begin_run_access', {request});
        __codeghostEmitEvent(JSON.stringify({type:'interrupt'}));
        await invoke('revoke_run_access', {grant});
        await invoke('revoke_run_access', {grant});
        const errors = [];
        for (const [command, args] of [
            ['revoke_run_access', {grant:'invalid'}],
            ['begin_run_access', {request}],
            ['exec_command', {}],
            ['write_file', {path:'blocked.txt',content:'blocked'}]
        ]) {
            try { await invoke(command, args); errors.push('accepted'); }
            catch (error) { errors.push(error.message); }
        }
        return JSON.stringify(errors);
    })()"#.replace("ROOT", &json!(root).to_string());
    let result = tauri::async_runtime::block_on(evaluate_with_graceful_cli_key(
        &source, &dir.path().join("data"), Some(&root), true, false, cancelled,
        Duration::from_secs(10), Some(sink), None,
    )).unwrap();
    assert_eq!(result[0], "任务访问授权格式无效");
    for index in 1..4 {
        assert_eq!(result[index], "运行已停止，拒绝新命令");
    }
    assert!(!root.join("blocked.txt").exists());
}

#[test]
fn graceful_cleanup_only_accepts_typed_discard_requests() {
    let discard = json!({"request":{"operation":"finish_isolation","id":"fixture","commit":false}}).to_string();
    assert!(is_isolation_discard("refactor_operation", &discard));
    assert!(!is_isolation_discard("other", &discard));
    for request in [json!({"operation":"finish_isolation","id":"fixture","commit":true}),
        json!({"operation":"finish_isolation","id":"fixture","commit":"false"}),
        json!({"operation":"finish_isolation","id":"fixture","commit":false,"extra":true}),
        json!({"operation":"begin_isolation","task_id":"fixture","paths":["a.ts"]})] {
        assert!(!is_isolation_discard("refactor_operation", &json!({"request":request}).to_string()));
    }
}

fn branch_fixture_git(root: &std::path::Path, args: &[&str]) {
    let output = crate::process_command::background_command("git").args(args).current_dir(root).output().unwrap();
    assert!(output.status.success(), "{:?}: {}", args, String::from_utf8_lossy(&output.stderr));
}

fn create_branch_fixture(root: &std::path::Path) {
    std::fs::create_dir_all(root).unwrap();
    branch_fixture_git(root, &["init", "--quiet", "--initial-branch=main"]);
    std::fs::write(root.join("original.txt"), "original").unwrap();
    branch_fixture_git(root, &["add", "original.txt"]);
    branch_fixture_git(root, &["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
        "-c", "commit.gpgsign=false", "-c", "core.hooksPath=", "commit", "--quiet", "-m", "fixture"]);
}

#[test]
fn native_git_branches_preserve_local_remote_and_detached_read_only_state() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    create_branch_fixture(&root);
    branch_fixture_git(&root, &["branch", "功能/中文"]);
    branch_fixture_git(&root, &["remote", "add", "origin", "https://example.invalid/not-fetched.git"]);
    branch_fixture_git(&root, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    branch_fixture_git(&root, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    branch_fixture_git(&root, &["branch", "--set-upstream-to=origin/main", "main"]);
    branch_fixture_git(&root, &["remote", "add", "team/origin", "https://example.invalid/nested.git"]);
    branch_fixture_git(&root, &["update-ref", "refs/remotes/team/origin/topic", "HEAD"]);
    let empty = root.join("empty");
    std::fs::create_dir(&empty).unwrap();
    branch_fixture_git(&empty, &["init", "--quiet"]);
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let config = std::fs::read(root.join(".git/config")).unwrap();
    let source = r#"(async()=>{
        const all=await invoke('git_list_branches',{repoPath:'.'});
        const empty=await invoke('git_list_branches',{repoPath:'empty'});
        const escape=await invoke('git_list_branches',{repoPath:'../outside'});
        const rejected=[];
        for(const args of [{repoPath:42},{repoPath:'.',workspacePath:42}]){
            try{await invoke('git_list_branches',args);rejected.push(false);}catch{rejected.push(true);}
        }
        return JSON.stringify({all,empty,escape,rejected});
    })()"#;
    let data = fixture.path().join("data");
    let result = tauri::async_runtime::block_on(evaluate_scoped(source, &data, Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["all"]["success"], true, "{result}");
    assert_eq!(result["all"]["data"], json!([
        {"name":"main","current":true,"remote":false,"upstream":"origin/main","localName":"main"},
        {"name":"功能/中文","current":false,"remote":false,"upstream":"","localName":"功能/中文"},
        {"name":"origin/main","current":false,"remote":true,"upstream":"","localName":"main"},
        {"name":"team/origin/topic","current":false,"remote":true,"upstream":"","localName":"topic"}
    ]));
    assert_eq!(result["empty"]["data"], json!([]));
    assert_eq!(result["escape"]["success"], false);
    assert_eq!(result["rejected"], json!([true,true]));
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert_eq!(config, std::fs::read(root.join(".git/config")).unwrap());
    assert!(!root.join(".git/FETCH_HEAD").exists());
    branch_fixture_git(&root, &["checkout", "--quiet", "--detach"]);
    let detached_head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let detached = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_branches',{repoPath:'.'})))()"#,
        &data, Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(detached["success"], true);
    assert!(detached["data"].as_array().unwrap().iter().all(|branch| branch["current"] == false));
    assert_eq!(detached_head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert_eq!(std::fs::read_to_string(root.join("original.txt")).unwrap(), "original");
    let denied = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>{try{await invoke('git_list_branches',{repoPath:'.'});return JSON.stringify({denied:false});}catch{return JSON.stringify({denied:true});}})()"#,
        &data, None, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(denied["denied"], true);
}

#[test]
fn native_git_branches_reject_external_metadata() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    create_branch_fixture(&outside);
    branch_fixture_git(&outside, &["branch", "private-external-branch"]);
    let head = std::fs::read(outside.join(".git/HEAD")).unwrap();
    std::fs::write(root.join(".git"), format!("gitdir: {}\n", outside.join(".git").to_string_lossy().replace('\\', "/"))).unwrap();
    let result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_branches',{repoPath:'.'})))()"#,
        &fixture.path().join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(result["success"], false, "{result}");
    assert!(!result.to_string().contains("private-external-branch"));
    assert_eq!(head, std::fs::read(outside.join(".git/HEAD")).unwrap());
}

#[test]
fn native_git_branches_ignore_inherited_environment() {
    const FIXTURE: &str = "CODEGHOST_GIT_BRANCH_ENV_FIXTURE";
    if let Some(base) = std::env::var_os(FIXTURE) {
        let base = std::path::PathBuf::from(base);
        let root = base.join("workspace");
        let result = tauri::async_runtime::block_on(evaluate_scoped(
            r#"(async()=>JSON.stringify(await invoke('git_list_branches',{repoPath:'.'})))()"#,
            &base.join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"], true, "{result}");
        assert!(result["data"].as_array().unwrap().iter().any(|branch| branch["name"] == "local-only"));
        assert!(!result.to_string().contains("private-external-branch"));
        return;
    }
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    create_branch_fixture(&root);
    create_branch_fixture(&outside);
    branch_fixture_git(&root, &["branch", "local-only"]);
    branch_fixture_git(&outside, &["branch", "private-external-branch"]);
    let index = std::fs::read(outside.join(".git/index")).unwrap();
    let output = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::session_tests::native_git_branches_ignore_inherited_environment", "--nocapture"])
        .env(FIXTURE, fixture.path()).env("GIT_DIR", outside.join(".git")).env("GIT_WORK_TREE", &outside)
        .env("GIT_COMMON_DIR", outside.join(".git")).env("GIT_INDEX_FILE", outside.join(".git/index"))
        .env("GIT_CONFIG_COUNT", "1").env("GIT_CONFIG_KEY_0", "core.bare").env("GIT_CONFIG_VALUE_0", "true")
        .output().unwrap();
    assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    assert_eq!(index, std::fs::read(outside.join(".git/index")).unwrap());
}

#[test]
fn native_agent_returns_branch_list_and_cache_boundary_to_model() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    create_branch_fixture(&root);
    branch_fixture_git(&root, &["branch", "功能/中文"]);
    branch_fixture_git(&root, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1",
        r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"查询本地与远程缓存分支并说明省略","workspace":root.to_string_lossy(),
        "allowWrite":false,"outputFormat":"json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        let requests=0,schema=false,readOnly=false,received='';
        globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const body=JSON.parse(init.body);
            if(requests===1){{
                schema=(body.tools||[]).some(tool=>tool.function?.name==='git_list_branches'&&tool.function.parameters.properties.limit.type==='integer');
                readOnly=!(body.tools||[]).some(tool=>['git_init','git_stage_file','write_file','exec_command'].includes(tool.function?.name));
            }}
            if(requests===2)received=body.messages.filter(message=>message.role==='tool'&&message.tool_call_id==='branches')
                .map(message=>String(message.content)).join('\n');
            const delta=requests===1?{{tool_calls:[{{index:0,id:'branches',type:'function',function:{{
                name:'git_list_branches',arguments:JSON.stringify({{repo_path:'.',limit:2}})}}}}]}}:{{content:'已读取本地分支与远程缓存，清单有省略'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',
                {{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,schema,readOnly,received,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_scoped(&source, &data, Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["requests"], 2, "{result}");
    for key in ["schema", "readOnly"] { assert_eq!(result[key], true, "{result}"); }
    let received = result["received"].as_str().unwrap();
    for fragment in ["\"total_count\":3", "\"returned_count\":2", "\"omitted_count\":1", "\"truncated\":true",
        "功能/中文", "\"current\":true", "不执行 fetch", "不代表远端服务器最新分支"] {
        assert!(received.contains(fragment), "missing {fragment}: {received}");
    }
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert!(!root.join(".git/FETCH_HEAD").exists());
}

#[test]
fn task_p_read_cache_unsupported_probe_falls_back_in_quickjs() {
    let fixture = tempfile::tempdir().unwrap().keep();
    let root = fixture.join("workspace"); std::fs::create_dir(&root).unwrap();
    let text = "真实QuickJS文件正文 ".repeat(500);
    std::fs::write(root.join("source.txt"), &text).unwrap();
    let data = fixture.join("data");
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", r#"{"projectRulesEnabled":false,"hooksEnabled":false,"skillsEnabled":false}"#).unwrap();
    let request = json!({"prompt":"读取同文件两次","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":4}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;let reads=0,probes=0,requests=0,received=[];
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('fixture');
            if(command==='capture_task_snapshot'){{probes++;return Promise.reject(new Error('明确注入旧宿主未支持指纹'));}}
            if(command==='read_file')reads++;
            return original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;const body=JSON.parse(init.body);
            if(requests===3)received=body.messages.filter(m=>m.role==='tool').map(m=>m.content);
            const delta=requests<=2?{{tool_calls:[{{index:0,id:'read-'+requests,type:'function',function:{{name:'read_file',arguments:JSON.stringify({{path:'source.txt'}})}}}}]}}:{{content:'实际读取完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{result,reads,probes,requests,received}});
    }})()"#,request=json!(request));
    let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(15))).unwrap();
    assert_eq!(result["result"]["exitCode"],0,"{result}");
    assert_eq!(result["reads"],2); assert_eq!(result["probes"],2); assert_eq!(result["requests"],3);
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["hits"],0);
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["entries"],0);
    assert!(result["received"].as_array().unwrap().iter().all(|item|item.as_str().unwrap().contains("真实QuickJS文件正文")));
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),text);
    println!("EVIDENCE taskP real QuickJS unsupported fingerprint host:2 actual reads,0 hits,no stale reuse; source unchanged; retained {}",fixture.display());
}

fn task_p_native_cache_journey(mode: &str) -> Value {
    let fixture = tempfile::tempdir().unwrap().keep();
    let root = fixture.join("workspace"); std::fs::create_dir(&root).unwrap();
    let original_text = "原生缓存原文 ".repeat(700);
    let changed_text = "外部改动新文 ".repeat(700);
    let file = root.join("source.txt"); std::fs::write(&file, &original_text).unwrap();
    let before = std::fs::metadata(&file).unwrap();
    let data = fixture.join("data");
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", &json!({"projectRulesEnabled":false,"hooksEnabled":false,"skillsEnabled":false,
        "fileReadCacheEnabled":mode!="settings-off"}).to_string()).unwrap();
    let request = json!({"prompt":"三次读取同文件再总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":5}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke,mode={mode};let reads=0,probes=0,requests=0,round=0,outputs=[];
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('fixture');
            if(command==='capture_task_snapshot'){{probes++;if(mode==='baseline')return Promise.reject(new Error('明确注入对照禁用指纹'));}}
            if(command==='read_file')reads++;
            return original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;round++;const body=JSON.parse(init.body);
            if(mode==='external'&&requests===2)__codeghostEmitEvent(JSON.stringify({{type:'fixture_external_change'}}));
            if(mode==='settings-toggle'&&requests===2)localStorage.setItem('codeghost.agent-settings.v1',JSON.stringify({{projectRulesEnabled:false,hooksEnabled:false,skillsEnabled:false,fileReadCacheEnabled:false}}));
            if(round===4)outputs=body.messages.filter(m=>m.role==='tool').map(m=>String(m.content));
            const delta=round<=3?{{tool_calls:[{{index:0,id:'read-'+requests,type:'function',function:{{name:'read_file',arguments:JSON.stringify({{path:'source.txt'}})}}}}]}}:{{content:'实际读取完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const observed=[];
        const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:event=>{{if(event.type==='tool')observed.push(event);}}}});
        const first={{result,reads,probes,requests,outputs,observed,bodyChars:outputs.reduce((n,s)=>n+s.length,0)}};
        // A new top-level request, even in the same embedded runtime, has a fresh cache.
        round=0;const fresh=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{...first,next:{{exitCode:fresh.exitCode,readDelta:reads-first.reads,probeDelta:probes-first.probes,
            stats:fresh.payload.toolCacheStats}}}});
    }})()"#,mode=json!(mode),request=json!(request));
    let external_file = file.clone();
    let external_text = changed_text.clone();
    let modified = before.modified().unwrap();
    let sink: EventSink = Arc::new(move |raw| {
        let event: Value = serde_json::from_str(raw).map_err(|_|"夹具事件无效")?;
        if event["type"] == "fixture_external_change" {
            std::fs::write(&external_file,&external_text).map_err(|error|error.to_string())?;
            std::fs::OpenOptions::new().write(true).open(&external_file).map_err(|error|error.to_string())?
                .set_times(std::fs::FileTimes::new().set_modified(modified)).map_err(|error|error.to_string())?;
        }
        Ok(())
    });
    let result=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,
        Arc::new(AtomicBool::new(false)),Duration::from_secs(15),Some(sink))).unwrap();
    assert_eq!(result["result"]["exitCode"],0,"{result}");assert_eq!(result["requests"],4,"{result}");
    assert_eq!(result["next"]["exitCode"],0,"{result}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(),if mode=="external"{changed_text}else{original_text});
    assert_eq!(std::fs::metadata(&file).unwrap().len(),before.len());
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(),modified);
    println!("EVIDENCE taskP native cache mode={mode}; reads={} probes={} requests={} bodyChars={}; next fresh readDelta={}; source bytes/mtime checked; retained {}",
        result["reads"],result["probes"],result["requests"],result["bodyChars"],result["next"]["readDelta"],fixture.display());
    result
}
#[test]
fn task_p_read_cache_native_quickjs_hits_and_context_references() {
    let baseline=task_p_native_cache_journey("baseline");let cached=task_p_native_cache_journey("cache");
    assert_eq!(baseline["reads"],3);assert_eq!(cached["reads"],1);assert_eq!(cached["probes"],4);
    assert_eq!(cached["result"]["payload"]["toolCacheStats"]["hits"],2);
    assert_eq!(cached["result"]["payload"]["toolCacheStats"]["references"],2);
    assert_eq!(cached["observed"][1]["cache"]["hit"],true);
    assert_eq!(cached["outputs"].as_array().unwrap().iter().filter(|item|item.as_str().unwrap().contains("cache_reference")).count(),2);
    assert!(cached["bodyChars"].as_u64().unwrap()<baseline["bodyChars"].as_u64().unwrap()/2);
    assert_eq!(cached["next"]["readDelta"],1);assert_eq!(cached["next"]["stats"]["hits"],2);
    println!("EVIDENCE native QuickJS read cache: model tool body {} -> {} chars;4 requests both; actual content fingerprints; SSE usage fixture, not provider cost proof",
        baseline["bodyChars"],cached["bodyChars"]);
}
#[test]
fn task_p_read_cache_native_external_same_size_mtime_invalidates() {
    let result=task_p_native_cache_journey("external");
    assert_eq!(result["reads"],2);assert_eq!(result["probes"],5);
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["hits"],1);
    assert_eq!(result["observed"][0]["cache"]["hit"],false);assert_eq!(result["observed"][1]["cache"]["hit"],false);
    assert_eq!(result["observed"][2]["cache"]["hit"],true);
    assert_ne!(result["observed"][0]["cache"]["reference"],result["observed"][1]["cache"]["reference"]);
    assert!(result["outputs"][1].as_str().unwrap().contains("外部改动新文"));
    assert!(result["outputs"][2].as_str().unwrap().contains("cache_reference"));
}
#[test]
fn task_p_read_cache_native_settings_off_bypasses_probe_and_reuse() {
    let result=task_p_native_cache_journey("settings-off");
    assert_eq!(result["reads"],3);assert_eq!(result["probes"],0);assert_eq!(result["requests"],4);
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["hits"],0);
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["misses"],0);
    assert_eq!(result["next"]["readDelta"],3);assert_eq!(result["next"]["probeDelta"],0);
    assert!(result["observed"].as_array().unwrap().iter().all(|event|event.get("cache").is_none()));
}
#[test]
fn task_p_read_cache_native_setting_change_only_affects_next_loop() {
    let result=task_p_native_cache_journey("settings-toggle");
    assert_eq!(result["reads"],1);assert_eq!(result["probes"],4);
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["hits"],2);
    assert_eq!(result["next"]["readDelta"],3);assert_eq!(result["next"]["probeDelta"],0);
    assert_eq!(result["next"]["stats"]["hits"],0);assert_eq!(result["next"]["stats"]["misses"],0);
}
fn task_p_fresh_query_journey(tool: &str, mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap().keep();let root=fixture.join("workspace");
    create_branch_fixture(&root);
    for index in 0..30 { std::fs::write(root.join(format!("actual-{index}.txt")),"real").unwrap(); }
    let data=fixture.join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1",&json!({"projectRulesEnabled":false,"hooksEnabled":false,"skillsEnabled":false,"fileReadCacheEnabled":false,"directoryReadCacheEnabled":false,"readOnlyOutputReuseEnabled":mode!="off"}).to_string()).unwrap();
    let request=json!({"prompt":"三次查询只读状态","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":5}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,tool={tool},mode={mode};let queries=0,probes=0,requests=0,outputs=[],events=[];
        globalThis.invoke=(command,args)=>{{if(command==='get_api_key')return Promise.resolve('fixture');if(command===tool)queries++;if(command==='capture_task_snapshot')probes++;return original(command,args);}};
        globalThis.fetch=async(url,init)=>{{requests++;const body=JSON.parse(init.body);
            if(mode==='change'&&requests===2)__codeghostEmitEvent(JSON.stringify({{type:'fresh_fixture_change'}}));
            if(requests===4)outputs=body.messages.filter(m=>m.role==='tool').map(m=>String(m.content));
            const delta=requests<=3?{{tool_calls:[{{index:0,id:'fresh-'+requests,type:'function',function:{{name:tool,arguments:JSON.stringify(tool==='list_dir'?{{path:'.'}}:{{repo_path:'.'}})}}}}]}}:{{content:'已观察实时查询'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='tool')events.push(e);}}}});
        return JSON.stringify({{result,queries,probes,requests,outputs,events,bodyChars:outputs.reduce((n,s)=>n+s.length,0)}});
    }})()"#,tool=json!(tool),mode=json!(mode),request=json!(request));
    let changed_root=root.clone();
    let sink:EventSink=Arc::new(move |raw|{let event:Value=serde_json::from_str(raw).map_err(|e|e.to_string())?;
        if event["type"]=="fresh_fixture_change" {std::fs::write(changed_root.join("outside-created.txt"),"external").map_err(|e|e.to_string())?;}
        Ok(())});
    let result=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(20),Some(sink))).unwrap();
    assert_eq!(result["result"]["exitCode"],0,"{result}");assert_eq!(result["queries"],3,"{result}");assert_eq!(result["probes"],0);assert_eq!(result["requests"],4);
    println!("EVIDENCE fresh native tool={tool} mode={mode}; queries={} probes={} requests={} bodyChars={}; retained {}",result["queries"],result["probes"],result["requests"],result["bodyChars"],fixture.display());
    result
}
#[test]
fn task_p_fresh_native_query_matches_without_skipping_host() {
    for tool in ["git_status","list_dir"] {
        let off=task_p_fresh_query_journey(tool,"off");let on=task_p_fresh_query_journey(tool,"on");
        assert_eq!(off["result"]["payload"]["toolCacheStats"]["freshChecks"],0);
        assert_eq!(on["result"]["payload"]["toolCacheStats"]["freshChecks"],3);assert_eq!(on["result"]["payload"]["toolCacheStats"]["freshMatches"],2);
        assert_eq!(on["result"]["payload"]["toolCacheStats"]["hits"],0);
        assert!(on["bodyChars"].as_u64().unwrap()<off["bodyChars"].as_u64().unwrap()/2);
        assert_eq!(on["events"][1]["cache"]["mode"],"fresh_query");
    }
}
#[test]
fn task_p_fresh_native_external_changes_get_new_observation() {
    for tool in ["git_status","list_dir"] {
        let result=task_p_fresh_query_journey(tool,"change");
        assert_eq!(result["result"]["payload"]["toolCacheStats"]["freshMatches"],1);
        assert_ne!(result["events"][0]["cache"]["reference"],result["events"][1]["cache"]["reference"]);
        assert!(result["outputs"][1].as_str().unwrap().contains("outside-created.txt"));
        assert!(result["outputs"][2].as_str().unwrap().contains("fresh_query"));
    }
}
fn task_p_economy_journey(enabled: bool, explicit: bool, declared: bool) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"actual Rust file for read-only economy route").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-primary"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["fixture-primary","fixture-cheap"],
        "modelCapabilities":if declared {json!({"fixture-cheap":{"tools":true,"contextTokens":200000}})}else{json!({})}}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":false,"providerOrder":[],"modelOrder":{},
        "readOnlyEconomyEnabled":enabled,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let mut request=json!({"prompt":"读取source.txt","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":3});
    if explicit {request.as_object_mut().unwrap().insert("model".into(),json!("fixture-primary"));}
    let source=format!(r#"(async()=>{{
        const original=invoke;let reads=0,requests=[],notices=[];
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'explicit-economy-native-key';if(command==='read_file')reads++;return original(command,args);}};
        globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push({{model:body.model,tools:body.tools.map(t=>t.function.name),messages:body.messages}});
            const delta=requests.length===1?{{tool_calls:[{{index:0,id:'native-read',type:'function',function:{{name:'read_file',arguments:'{{"path":"source.txt"}}'}}}}]}}:{{content:'真实原生读取已观察'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='notice')notices.push(e.message);}}}});
        return JSON.stringify({{result,reads,requests,notices}});
    }})()"#,request=json!(request.to_string()));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["result"]["exitCode"],0,"{value}");assert_eq!(value["reads"],1);assert_eq!(value["requests"].as_array().unwrap().len(),2);
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"actual Rust file for read-only economy route");
    assert!(value["requests"][1]["messages"].as_array().unwrap().iter().any(|m|m["content"].as_str().unwrap_or("").contains("actual Rust file")));
    value
}
#[test]
fn task_p_economy_native_opt_in_and_disabled_preserve_tool_authority() {
    let on=task_p_economy_journey(true,false,true);let off=task_p_economy_journey(false,false,true);
    assert!(on["requests"].as_array().unwrap().iter().all(|r|r["model"]=="fixture-cheap"));
    assert!(off["requests"].as_array().unwrap().iter().all(|r|r["model"]=="fixture-primary"));
    assert_eq!(on["requests"][0]["tools"],off["requests"][0]["tools"]);
    assert!(!on["requests"][0]["tools"].as_array().unwrap().iter().any(|t|t=="write_file"));
    assert!(on["notices"].as_array().unwrap().iter().any(|v|v.as_str().unwrap().contains("只读经济模型")));
    println!("EVIDENCE economy native:opt-in economy/disabled primary,each1 actual Rust read and2 SSE-fixture model requests,identical readonly tools,no mutation");
}
#[test]
fn task_p_economy_native_explicit_model_and_unknown_capability_do_not_route() {
    for (explicit,declared) in [(true,true),(false,false)] {
        let result=task_p_economy_journey(true,explicit,declared);
        assert!(result["requests"].as_array().unwrap().iter().all(|r|r["model"]=="fixture-primary"));
        assert!(result["notices"].as_array().unwrap().iter().any(|v|v.as_str().unwrap().contains("沿用原模型")));
    }
}
fn task_p_economy_upgrade_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"actual Rust file retained before upgrade").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-primary"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["fixture-primary","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-primary":{"tools":true,"contextTokens":200000}}}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":false,"providerOrder":[],"modelOrder":{},
        "readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":mode!="off","cheapModel":{"providerId":"qwen","model":"fixture-cheap"}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":3}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,mode={mode};let reads=0,requests=[],notices=[];
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'explicit-upgrade-native-key';if(command==='read_file')reads++;return original(command,args);}};
        globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push({{model:body.model,tools:body.tools.map(t=>t.function.name),messages:body.messages}});
            if(body.model==='fixture-cheap'&&requests.length>1){{
                if(mode==='partial')return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'partial native fixture'}}}}]}})+'\n\ndata: '+JSON.stringify({{error:{{message:'API_404 model_not_found'}}}})+'\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
                return new Response(mode==='network'?'gateway unavailable':'model_not_found',{{status:mode==='network'?503:404}});
            }}
            const delta=requests.length===1?{{tool_calls:[{{index:0,id:'native-read',type:'function',function:{{name:'read_file',arguments:'{{"path":"source.txt"}}'}}}}]}}:{{content:'原模型保留工具观察后完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='notice')notices.push(e.message);}}}});
        return JSON.stringify({{result,reads,requests,notices}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],1,"{value}");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"actual Rust file retained before upgrade");
    value
}
#[test]
fn task_p_economy_upgrade_native_preserves_observed_tools() {
    let result=task_p_economy_upgrade_journey("on");assert_eq!(result["result"]["exitCode"],0,"{result}");
    assert_eq!(result["requests"].as_array().unwrap().iter().map(|r|r["model"].as_str().unwrap()).collect::<Vec<_>>(),vec!["fixture-cheap","fixture-cheap","fixture-primary"]);
    assert_eq!(result["requests"][1]["messages"],result["requests"][2]["messages"]);assert_eq!(result["requests"][1]["tools"],result["requests"][2]["tools"]);
    assert!(result["requests"][2]["messages"].as_array().unwrap().iter().any(|m|m["content"].as_str().unwrap_or("").contains("actual Rust file retained")));
    assert!(result["notices"].as_array().unwrap().iter().any(|v|v.as_str().unwrap().contains("同站升级")));
    println!("EVIDENCE economy upgrade native:1 actual Rust read,3 SSE-fixture requests cheap-read/cheap404/primary-success,identical retry history/toolset,no tool replay,no mutation");
}
#[test]
fn task_p_economy_upgrade_native_off_network_and_partial_do_not_upgrade() {
    for mode in ["off","network","partial"] {
        let result=task_p_economy_upgrade_journey(mode);assert_ne!(result["result"]["exitCode"],0,"{result}");
        assert!(result["requests"].as_array().unwrap().iter().all(|r|r["model"]=="fixture-cheap"),"{result}");
        assert_eq!(result["requests"].as_array().unwrap().len(),2,"{result}");
    }
}
fn task_p_candidate_locale_journey(profile: &str, limit: u64) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-primary"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["fixture-primary","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":limit},"fixture-primary":{"tools":true,"contextTokens":200000}}}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":false,"providerOrder":[],"modelOrder":{},
        "readOnlyEconomyEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"}}).to_string()).unwrap();
    store.set("codeghost.locale-enhancement.v1",&json!({"profile":profile,"autoByProvider":false,"glossaryOverrides":{},"stacks":[]}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"candidate locale budget","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke;let requests=[],notices=[];
        globalThis.invoke=async(command,args)=>command==='get_api_key'?'explicit-locale-native-key':original(command,args);
        globalThis.fetch=async(url,init)=>{{requests.push(JSON.parse(init.body));return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'明确原生候选预算夹具'}}}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});}};
        const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='notice')notices.push(e.message);}}}});
        return JSON.stringify({{result,requests,notices}});
    }})()"#,request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["result"]["exitCode"],0,"{value}");assert_eq!(value["requests"].as_array().unwrap().len(),1);value
}
#[test]
fn task_p_candidate_locale_native_selection_measures_enhanced_request() {
    let raw=task_p_candidate_locale_journey("off",200000);let enhanced=task_p_candidate_locale_journey("strict",200000);
    let estimate=|body:&Value|->u64 {
        let messages=body["messages"].as_array().unwrap().iter().map(|m|{let len=m["content"].as_str().unwrap().encode_utf16().count() as u64;((len+3)/4).max(1)+4}).sum::<u64>();
        let tools=body["tools"].as_array().unwrap().iter().map(|t|json!({"name":t["function"]["name"],"description":t["function"]["description"],"inputSchema":t["function"]["parameters"]})).collect::<Vec<_>>();
        messages+(serde_json::to_string(&tools).unwrap().encode_utf16().count() as u64+3)/4
    };
    let raw_cost=estimate(&raw["requests"][0]);let enhanced_cost=estimate(&enhanced["requests"][0]);assert!(enhanced_cost>raw_cost);
    let rejected=task_p_candidate_locale_journey("strict",enhanced_cost-1);let accepted=task_p_candidate_locale_journey("strict",enhanced_cost);
    assert_eq!(rejected["requests"][0]["model"],"fixture-primary");assert_eq!(accepted["requests"][0]["model"],"fixture-cheap");
    assert_eq!(enhanced["requests"][0]["messages"],rejected["requests"][0]["messages"]);assert_eq!(enhanced["requests"][0]["messages"],accepted["requests"][0]["messages"]);
    assert!(rejected["notices"].as_array().unwrap().iter().any(|v|v.as_str().unwrap().contains("上下文")));
    println!("EVIDENCE candidate-locale native:raw={raw_cost},enhanced={enhanced_cost},limit-minus1 selects original,exact-limit selects economic,1SSE-fixture request each,identical enhanced projection");
}
fn task_p_stream_abort_data_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"must not execute incomplete tool").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["first"]},"deepseek":{"enabled":true,"models":["second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["first"],"deepseek":["second"]},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"read source.txt","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke,mode={mode};let requests=[],reads=0;
      globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-stream-native-key';if(c==='read_file')reads++;return original(c,a);}};
      globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
        if(requests.length>1)return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'fixture retry success'}}}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        const fragment=mode==='budget-line'?'data: '+'x'.repeat(1048577):mode==='budget-event'?('data: '+'x'.repeat(600000)+'\n').repeat(2):mode==='budget-empty'?'':mode.startsWith('none')?'':mode==='heartbeat'?': heartbeat\n\n':mode==='fragment'?'data: {{"choices":[':'data: '+JSON.stringify({{choices:[{{delta:{{tool_calls:[{{index:0,id:'partial-tool',type:'function',function:{{name:'read_file',arguments:'{{"path":"'}}}}]}}}}]}})+'\n\n';
        const toolEvent=(index,args)=>'data: '+JSON.stringify({{choices:[{{delta:{{tool_calls:[{{index,id:'tool-'+index,type:'function',function:{{name:'read_file',arguments:args}}}}]}}}}]}})+'\n\n';
        const textEvent=(kind,text)=>'data: '+JSON.stringify({{choices:[{{delta:{{[kind]:text}}}}]}})+'\n\n';
        const actualFragment=mode==='tool-count'?Array.from({{length:65}},(_,i)=>toolEvent(i,'{{}}')).join(''):mode==='tool-args'?toolEvent(0,'x'.repeat(140000))+toolEvent(0,'x'.repeat(140000)):fragment;
        let textChunks=0;
        let sent=false;return new Response(new ReadableStream({{pull(s){{if(mode==='text-budget'||mode==='thinking-budget'){{s.enqueue(new TextEncoder().encode(textEvent(mode==='text-budget'?'content':'reasoning_content',textChunks++<16?'x'.repeat(262144):'x')));return;}}if(mode==='budget-empty'){{s.enqueue(new Uint8Array());return;}}if(!sent&&actualFragment){{sent=true;s.enqueue(new TextEncoder().encode(actualFragment));return;}}const e=mode==='none-type'||mode==='type-tool'?new TypeError('fetch failed socket reset'):new Error('explicit native transport aborted');if(mode!=='none-type'&&mode!=='type-tool')e.name='AbortError';s.error(e);}}}}),{{headers:{{'Content-Type':'text/event-stream'}}}});
      }};
      const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],0);assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute incomplete tool");value
}
#[test]
fn task_p_stream_abort_data_native_partial_tool_and_bytes_do_not_replay() {
    for mode in ["tool","fragment","heartbeat"] {
        let result=task_p_stream_abort_data_journey(mode);assert_ne!(result["result"]["exitCode"],0,"{result}");
        assert_eq!(result["requests"],json!(["first"]),"{result}");
    }
    println!("EVIDENCE stream-abort native:partial tool/incomplete JSON/heartbeat bytes,transport AbortError,1 request each,0 tool executions,no failover replay");
}
#[test]
fn task_p_stream_abort_data_native_no_bytes_retains_authorized_recovery() {
    let result=task_p_stream_abort_data_journey("none");assert_eq!(result["result"]["exitCode"],0,"{result}");
    assert_eq!(result["requests"],json!(["first","second"]));
    println!("EVIDENCE stream-abort native:no response bytes,transport AbortError,2 requests to authorized candidates,0 tools,successful original network recovery retained");
}
#[test]
fn task_p_zero_byte_typeerror_native_recovers_but_partial_typeerror_does_not() {
    let raw=task_p_stream_abort_data_journey("none-type");assert_eq!(raw["result"]["exitCode"],0,"{raw}");assert_eq!(raw["requests"],json!(["first","second"]));
    let partial=task_p_stream_abort_data_journey("type-tool");assert_ne!(partial["result"]["exitCode"],0,"{partial}");assert_eq!(partial["requests"],json!(["first"]));
    assert!(partial["result"].to_string().contains("STREAM_INTERRUPTED"),"{partial}");
    println!("EVIDENCE zero-byte native:TypeError before bytes 2 authorized requests success;partial tool then same TypeError 1 request fails;0 tools both");
}
#[test]
fn task_p_sse_buffer_budget_native_limits_stop_without_replay() {
    for (mode,reason) in [("budget-line","STREAM_LINE_TOO_LONG"),("budget-event","STREAM_EVENT_TOO_LARGE"),("budget-empty","STREAM_NO_PROGRESS")] {
        let result=task_p_stream_abort_data_journey(mode);assert_ne!(result["result"]["exitCode"],0,"{result}");
        assert_eq!(result["requests"],json!(["first"]),"{result}");assert!(result["result"].to_string().contains(reason),"{result}");
    }
    println!("EVIDENCE sse-budget native:oversized line/event and32 empty chunks,1 request each,0 tools,no authorized replay");
}
#[test]
fn task_p_tool_call_budget_native_excess_never_executes_or_replays() {
    for mode in ["tool-count","tool-args"] {
        let result=task_p_stream_abort_data_journey(mode);assert_ne!(result["result"]["exitCode"],0,"{result}");
        assert_eq!(result["requests"],json!(["first"]),"{result}");assert!(result["result"].to_string().contains("STREAM_TOOL_CALL_TOO_LARGE"),"{result}");
    }
    println!("EVIDENCE tool-budget native:65 calls/cross-event280000 argument units,1 request each,0 actual reads,no replay,original file retained");
}
fn task_p_openai_invalid_tool_calls_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"must not execute invalid tool call").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["first"]},"deepseek":{"enabled":true,"models":["second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["first"],"deepseek":["second"]},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"read source.txt","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke,mode={mode};let requests=[],reads=0,writes=0;
      globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-invalid-tool-native-key';if(c==='read_file')reads++;if(c==='write_file')writes++;return original(c,a);}};
      const frame=delta=>'data: '+JSON.stringify({{choices:[{{delta}}]}})+'\n\n';
      globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
        const readCall={{index:0,id:'native-read',type:'function',function:{{name:'read_file',arguments:JSON.stringify({{path:'source.txt'}})}}}};
        let payload;
        if(mode==='container-object')payload=frame({{tool_calls:{{bad:true}}}});
        else if(mode==='entry-null')payload=frame({{tool_calls:[null]}});
        else if(mode==='entry-primitive')payload=frame({{tool_calls:[42]}});
        else if(mode==='entry-array')payload=frame({{tool_calls:[[]]}});
        else if(mode==='mixed-valid-null')payload=frame({{tool_calls:[readCall,null]}});
        else payload=frame({{content:'valid empty tool list正文'}})+frame({{tool_calls:[]}});
        return new Response(payload+'data: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
      }};
      const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],0,"{mode}: {value}");assert_eq!(value["writes"],0,"{mode}: {value}");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute invalid tool call");
    value
}
#[test]
fn task_p_openai_invalid_tool_calls_native_rejects_without_executing_or_replaying() {
    for mode in ["container-object","entry-null","entry-primitive","entry-array","mixed-valid-null"] {
        let result=task_p_openai_invalid_tool_calls_journey(mode);
        assert_ne!(result["result"]["exitCode"],0,"{mode}: {result}");
        assert!(result["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{mode}: {result}");
        assert_eq!(result["requests"],json!(["first"]),"{mode}: {result}");
        assert_eq!(result["reads"],0,"{mode}: {result}");assert_eq!(result["writes"],0,"{mode}: {result}");
    }
    println!("EVIDENCE invalid-tool-calls native:container-object/entry-null/primitive/array/mixed-valid-null,STREAM_INVALID_TOOL_CALL,1 request each,0 actual read_file/write_file,no replay,original file retained");
}
#[test]
fn task_p_openai_empty_tool_calls_native_keeps_text_without_executing() {
    let result=task_p_openai_invalid_tool_calls_journey("valid-empty");
    assert_eq!(result["result"]["exitCode"],0,"{result}");
    assert_eq!(result["requests"],json!(["first"]),"{result}");
    assert!(result["result"].to_string().contains("valid empty tool list正文"),"{result}");
    assert!(!result["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{result}");
    assert_eq!(result["reads"],0,"{result}");assert_eq!(result["writes"],0,"{result}");
    println!("EVIDENCE empty-tool-list native:delta.tool_calls=[],text retained,exit0,1 request,0 actual reads,no writes");
}
fn task_p_openai_stream_error_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"must not execute tool before native stream error").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-primary"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["fixture-primary","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-primary":{"tools":true,"contextTokens":200000}}},"deepseek":{"enabled":true,"models":["fixture-second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["fixture-primary","fixture-cheap"],"deepseek":["fixture-second"]},
        "readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,mode={mode};let requests=[],reads=0,writes=0;
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'explicit-openai-stream-error-native-key';if(command==='read_file')reads++;if(command==='write_file')writes++;return original(command,args);}};
        const frame=delta=>'data: '+JSON.stringify({{choices:[{{delta}}]}})+'\n\n';
        globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
            const prefix=mode==='tool'?frame({{tool_calls:[{{index:0,id:'native-read',type:'function',function:{{name:'read_file',arguments:'{{"path":"source.txt"}}'}}}}]}}):frame({{content:'前置原生正文'}});
            const errorFrame='data: '+JSON.stringify({{type:'error',message:'explicit native openai stream failure',code:'native_stream_error_code'}})+'\n\n';
            return new Response(prefix+errorFrame,{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],0,"{mode}: {value}");assert_eq!(value["writes"],0,"{mode}: {value}");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute tool before native stream error");
    value
}
#[test]
fn task_p_openai_stream_error_native_fails_without_executing_replaying_or_upgrading() {
    for mode in ["text","tool"] {
        let result=task_p_openai_stream_error_journey(mode);
        assert_ne!(result["result"]["exitCode"],0,"{mode}: {result}");
        let rendered=result["result"].to_string();
        assert!(rendered.contains("STREAM_PROVIDER_ERROR"),"{mode}: {result}");
        assert!(rendered.contains("explicit native openai stream failure")||rendered.contains("native_stream_error_code"),"{mode}: {result}");
        assert_eq!(result["requests"].as_array().unwrap().len(),1,"{mode}: {result}");
        assert_eq!(result["requests"][0],"fixture-cheap","{mode}: {result}");
        assert!(!result["requests"].as_array().unwrap().iter().any(|m|m.as_str()==Some("fixture-second")),"{mode}: {result}");
        assert_eq!(result["reads"],0,"{mode}: {result}");assert_eq!(result["writes"],0,"{mode}: {result}");
    }
    println!("EVIDENCE openai-stream-error native:body/tool fragment then type:error message+code,STREAM_PROVIDER_ERROR,1 economy request,0 actual read/write,no replay,no upgrade");
}
fn task_p_stream_invalid_event_journey(protocol: &str, kind: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
    let base=if protocol=="openai"{"https://invalid-event-openai-fixture.invalid/v1"}else if protocol=="anthropic"{"https://invalid-event-anthropic-fixture.invalid/v1"}else{"https://invalid-event-responses-fixture.invalid/v1"};
    let provider=if protocol=="openai"{json!({"enabled":true,"models":["first"]})}else{json!({"enabled":true,"protocol":protocol,"baseUrl":base,"models":["first"]})};
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":provider,"deepseek":{"enabled":true,"models":["second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["first"],"deepseek":["second"]},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"native invalid event fixture","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let payload=match kind {"null"=>"null","array"=>"[]","primitive"=>"42",_=>"null"};
    let source=format!(r#"(async()=>{{
        const original=invoke;let requests=[];globalThis.invoke=async(c,a)=>c==='get_api_key'?'explicit-invalid-event-native-key':original(c,a);
        globalThis.fetch=async(url,init)=>{{requests.push(JSON.parse(init.body).model);return new Response('data: '+{payload}+'\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});}};
        const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests}});
    }})()"#,payload=json!(payload),request=json!(request));
    tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap()
}
#[test]
fn task_p_stream_invalid_event_native_rejects_non_object_payloads_without_replay() {
    for kind in ["null","array","primitive"] {
        let result=task_p_stream_invalid_event_journey("openai",kind);
        assert_ne!(result["result"]["exitCode"],0,"{kind}: {result}");
        assert!(result["result"].to_string().contains("STREAM_INVALID_EVENT"),"{kind}: {result}");
        assert_eq!(result["requests"],json!(["first"]),"{kind}: {result}");
    }
    println!("EVIDENCE stream-invalid-event native:openai null/array/primitive payloads,STREAM_INVALID_EVENT,1 request each,no replay");
}
#[test]
fn task_p_stream_invalid_event_native_null_payload_rejected_across_protocols() {
    for protocol in ["openai","anthropic","responses"] {
        let result=task_p_stream_invalid_event_journey(protocol,"null");
        assert_ne!(result["result"]["exitCode"],0,"{protocol}: {result}");
        assert!(result["result"].to_string().contains("STREAM_INVALID_EVENT"),"{protocol}: {result}");
        assert_eq!(result["requests"],json!(["first"]),"{protocol}: {result}");
    }
    println!("EVIDENCE stream-invalid-event native:openai/anthropic/responses null payload,STREAM_INVALID_EVENT,1 request each,no replay");
}
#[test]
fn task_p_text_thinking_budget_native_excess_stops_without_tools_or_replay() {
    for mode in ["text-budget", "thinking-budget"] {
        let result=task_p_stream_abort_data_journey(mode);
        assert_ne!(result["result"]["exitCode"],0,"{result}");
        assert_eq!(result["requests"],json!(["first"]),"{result}");
        assert!(result["result"].to_string().contains("STREAM_TEXT_TOO_LARGE"),"{result}");
    }
    println!("EVIDENCE text-budget native:body/thinking4194305 UTF16 units,1 request each,0 actual reads,no replay,original file retained");
}

#[test]
fn task_p_responses_failed_native_partial_output_never_succeeds_or_executes() {
    for mode in ["text", "thinking", "tool"] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("source.txt"),"must not execute failed response").unwrap();
        let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
        store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://responses-native-fixture.invalid/v1","models":["first"]},"deepseek":{"enabled":true,"models":["second"]}}}).to_string()).unwrap();
        store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["first"],"deepseek":["second"]},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
        store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
        let request=json!({"prompt":"read source.txt","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
        let source=format!(r#"(async()=>{{
          const original=invoke,mode={mode};let requests=[],reads=0,cancels=0;
          globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-responses-native-key';if(c==='read_file')reads++;return original(c,a);}};
          const event=o=>'data: '+JSON.stringify(o)+'\n\n';
          globalThis.fetch=async(url,init)=>{{requests.push(JSON.parse(init.body).model);
            const frames=mode==='tool'?[{{type:'response.output_item.added',item:{{type:'function_call',id:'tool-0',call_id:'call-0',name:'read_file'}}}},{{type:'response.function_call_arguments.delta',item_id:'tool-0',delta:JSON.stringify({{path:'source.txt'}})}}]:[{{type:mode==='text'?'response.output_text.delta':'response.reasoning_summary_text.delta',delta:'partial native fixture'}}];
            frames.push({{type:'response.failed',response:{{status:'failed',error:{{message:'explicit failed native fixture'}}}}}});let index=0;
            return new Response(new ReadableStream({{pull(s){{if(index<frames.length)s.enqueue(new TextEncoder().encode(event(frames[index++])));else s.close();}},cancel(){{cancels++;}}}}),{{headers:{{'Content-Type':'text/event-stream'}}}});
          }};
          const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,cancels}});
        }})()"#,mode=json!(mode),request=json!(request));
        let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
        assert_ne!(value["result"]["exitCode"],0,"{mode}: {value}");assert_eq!(value["requests"],json!(["first"]),"{value}");assert_eq!(value["reads"],0);
        assert!(value["result"].to_string().contains("STREAM_PROVIDER_ERROR: explicit failed native fixture"),"{value}");
        assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute failed response");
    }
    println!("EVIDENCE responses-failed native:text/thinking/tool terminal failure,1 request each,0 actual reads,no replay,original file retained");
}

#[test]
fn task_p_openai_usage_tail_native_retains_reported_tokens() {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["first"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"native usage tail fixture","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke;let requests=0;globalThis.invoke=async(c,a)=>c==='get_api_key'?'explicit-usage-native-key':original(c,a);
      globalThis.fetch=async()=>{{requests++;const frames=[{{choices:[{{delta:{{content:'native usage tail success'}}}}]}},{{choices:[{{delta:{{}},finish_reason:'stop'}}]}},{{choices:[],usage:{{prompt_tokens:1234,completion_tokens:56}}}}];let i=0;
        return new Response(new ReadableStream({{pull(s){{if(i<frames.length)s.enqueue(new TextEncoder().encode('data: '+JSON.stringify(frames[i++])+'\n\n'));else if(i++===frames.length)s.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));else s.close();}}}}),{{headers:{{'Content-Type':'text/event-stream'}}}});
      }};
      const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests}});
    }})()"#,request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["requests"],1);assert_eq!(value["result"]["exitCode"],0,"{value}");
    assert_eq!(value["result"]["payload"]["usage"]["inputTokens"],1234,"{value}");assert_eq!(value["result"]["payload"]["usage"]["outputTokens"],56,"{value}");
    assert_eq!(value["result"]["payload"]["usage"]["estimated"],false,"{value}");
    println!("EVIDENCE usage-tail native:separate finish/usage/DONE,reported1234/56 tokens,not estimated,1 request");
}

#[test]
fn task_p_anthropic_initial_text_native_retains_body_and_events() {
    for mode in ["initial-only", "initial-delta"] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
        let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
        store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"anthropic","baseUrl":"https://initial-native-fixture.invalid/v1","models":["first"]}}}).to_string()).unwrap();
        store.set("codeghost.model-routing.v1",r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
        store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
        let request=json!({"prompt":"native initial text fixture","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
        let source=format!(r#"(async()=>{{
          const original=invoke,mode={mode};let requests=0,events=[];
          globalThis.invoke=async(c,a)=>c==='get_api_key'?'explicit-initial-native-key':original(c,a);
          globalThis.fetch=async()=>{{requests++;const frames=[{{type:'content_block_start',index:0,content_block:{{type:'text',text:'native initial正文'}}}}];
            if(mode==='initial-delta')frames.push({{type:'content_block_delta',index:0,delta:{{type:'text_delta',text:' + delta'}}}});
            frames.push({{type:'message_stop'}});
            return new Response(frames.map(o=>'data: '+JSON.stringify(o)+'\n\n').join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
          }};
          const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='text')events.push(e);}}}});return JSON.stringify({{result,requests,events}});
        }})()"#,mode=json!(mode),request=json!(request));
        let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
        assert_eq!(value["requests"],1,"{value}");assert_eq!(value["result"]["exitCode"],0,"{value}");
        let expected=if mode=="initial-only" { "native initial正文" } else { "native initial正文 + delta" };
        assert!(value["result"].to_string().contains(expected),"{value}");
        assert!(value["events"].to_string().contains("native initial正文"),"{value}");
        assert!(!value["result"].to_string().contains("STREAM_EMPTY_RESPONSE"),"{value}");
    }
    println!("EVIDENCE initial-text native:initial-only/initial-delta,complete body and text events,one request each,exit0");
}

fn task_p_anthropic_after_finish_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"must not execute tool after native anthropic finish").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-primary"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"anthropic","baseUrl":"https://after-finish-native-fixture.invalid/v1","models":["fixture-primary","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-primary":{"tools":true,"contextTokens":200000}}},"deepseek":{"enabled":true,"models":["fixture-second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["fixture-primary","fixture-cheap"],"deepseek":["fixture-second"]},
        "readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,mode={mode};let requests=[],reads=0,writes=0;
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'explicit-anthropic-after-finish-native-key';if(command==='read_file')reads++;if(command==='write_file')writes++;return original(command,args);}};
        const event=o=>'data: '+JSON.stringify(o)+'\n\n';
        globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
            const frames=[{{type:'message_start',message:{{usage:{{input_tokens:321}}}}}},{{type:'content_block_start',index:0,content_block:{{type:'text',text:'前置原生正文'}}}},{{type:'content_block_stop',index:0}},{{type:'message_delta',delta:{{stop_reason:'end_turn'}},usage:{{output_tokens:42}}}}];
            const after={{'text-start':{{type:'content_block_start',index:1,content_block:{{type:'text',text:'finish后正文'}}}},'thinking-start':{{type:'content_block_start',index:1,content_block:{{type:'thinking',thinking:'finish后思考'}}}},'tool-start':{{type:'content_block_start',index:1,content_block:{{type:'tool_use',id:'late-read',name:'read_file',input:{{path:'source.txt'}}}}}},'text-delta':{{type:'content_block_delta',index:0,delta:{{type:'text_delta',text:'finish后增量'}}}},'thinking-delta':{{type:'content_block_delta',index:0,delta:{{type:'thinking_delta',thinking:'finish后思考增量'}}}},'input-json-delta':{{type:'content_block_delta',index:0,delta:{{type:'input_json_delta',partial_json:'{{"path":"source.txt"}}'}}}}}}[mode];
            if(after)frames.push(after);
            if(mode==='positive-usage')frames.push({{type:'ping'}},{{type:'content_block_stop',index:1}},{{type:'message_delta',usage:{{output_tokens:42}}}},{{type:'message_stop'}});
            else frames.push({{type:'message_stop'}});
            return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],0,"{mode}: {value}");assert_eq!(value["writes"],0,"{mode}: {value}");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute tool after native anthropic finish");
    value
}
#[test]
fn task_p_anthropic_after_finish_native_rejects_late_output_without_executing_or_replaying() {
    for mode in ["text-start","thinking-start","tool-start","text-delta","thinking-delta","input-json-delta"] {
        let result=task_p_anthropic_after_finish_journey(mode);
        assert_ne!(result["result"]["exitCode"],0,"{mode}: {result}");
        assert!(result["result"].to_string().contains("STREAM_OUTPUT_AFTER_FINISH"),"{mode}: {result}");
        assert_eq!(result["requests"].as_array().unwrap().len(),1,"{mode}: {result}");
        assert_eq!(result["requests"][0],"fixture-cheap","{mode}: {result}");
        assert!(!result["requests"].as_array().unwrap().iter().any(|m|m.as_str()==Some("fixture-second")),"{mode}: {result}");
        assert_eq!(result["reads"],0,"{mode}: {result}");assert_eq!(result["writes"],0,"{mode}: {result}");
    }
    println!("EVIDENCE anthropic-after-finish native:content_block_start text/thinking/tool + content_block_delta text/thinking/input_json after stop_reason,STREAM_OUTPUT_AFTER_FINISH,1 economy request,0 actual read/write,no replay,no upgrade");
}
#[test]
fn task_p_anthropic_after_finish_native_keeps_terminal_usage_tail_success() {
    let result=task_p_anthropic_after_finish_journey("positive-usage");
    assert_eq!(result["result"]["exitCode"],0,"{result}");
    assert_eq!(result["requests"].as_array().unwrap().len(),1,"{result}");
    assert_eq!(result["result"]["payload"]["usage"]["inputTokens"],321,"{result}");
    assert_eq!(result["result"]["payload"]["usage"]["outputTokens"],42,"{result}");
    assert!(result["result"].to_string().contains("前置原生正文"),"{result}");
    assert!(!result["result"].to_string().contains("STREAM_OUTPUT_AFTER_FINISH"),"{result}");
    assert_eq!(result["reads"],0,"{result}");assert_eq!(result["writes"],0,"{result}");
    println!("EVIDENCE anthropic-after-finish native:ping/content_block_stop/usage/message_stop tail after stop_reason retained,exit0,1 request,reported321/42 tokens");
}

fn task_p_anthropic_tool_initial_input_invalid_journey(input_literal: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"must not execute non-object anthropic tool input").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-strong"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"anthropic","baseUrl":"https://tool-initial-input-native-fixture.invalid/v1","models":["fixture-strong","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-strong":{"tools":true,"contextTokens":200000}}},"deepseek":{"enabled":true,"models":["fixture-second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["fixture-strong","fixture-cheap"],"deepseek":["fixture-second"]},
        "readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,input_literal={input_literal};let requests=[],reads=0,writes=0;
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'explicit-anthropic-tool-input-native-key';if(command==='read_file')reads++;if(command==='write_file')writes++;return original(command,args);}};
        const event=o=>'data: '+JSON.stringify(o)+'\n\n';
        globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
            const frames=[{{type:'message_start',message:{{usage:{{input_tokens:111}}}}}},{{type:'content_block_start',index:0,content_block:{{type:'text',text:'前置原生正文'}}}},{{type:'content_block_stop',index:0}},{{type:'content_block_start',index:1,content_block:{{type:'tool_use',id:'native-read',name:'read_file',input:input_literal}}}},{{type:'content_block_delta',index:1,delta:{{type:'input_json_delta',partial_json:'{{"path":"source.txt"}}'}}}},{{type:'message_stop'}}];
            return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
    }})()"#,input_literal=input_literal,request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],0,"{input_literal}: {value}");assert_eq!(value["writes"],0,"{input_literal}: {value}");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute non-object anthropic tool input");
    value
}
#[test]
fn task_p_anthropic_tool_initial_input_native_rejects_non_object_without_executing_or_replaying() {
    for input_literal in ["false","true","0","42","''","'{}'","[]","[{path:'source.txt'}]"] {
        let result=task_p_anthropic_tool_initial_input_invalid_journey(input_literal);
        assert_ne!(result["result"]["exitCode"],0,"{input_literal}: {result}");
        assert!(result["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{input_literal}: {result}");
        assert_eq!(result["requests"],json!(["fixture-cheap"]),"{input_literal}: {result}");
        assert!(!result["requests"].as_array().unwrap().iter().any(|m|m.as_str()==Some("fixture-strong")||m.as_str()==Some("fixture-second")),"{input_literal}: {result}");
        assert_eq!(result["reads"],0,"{input_literal}: {result}");assert_eq!(result["writes"],0,"{input_literal}: {result}");
    }
    println!("EVIDENCE anthropic-tool-initial-input native:boolean/number/empty string/stringified object/array/array-of-object initial input,STREAM_INVALID_TOOL_CALL,1 economy request,0 actual read_file/write_file,no upgrade or replay,original file retained");
}

fn task_p_anthropic_tool_initial_input_valid_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"native anthropic tool initial object fixture").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-strong"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"anthropic","baseUrl":"https://tool-initial-object-native-fixture.invalid/v1","models":["fixture-strong","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-strong":{"tools":true,"contextTokens":200000}}},"deepseek":{"enabled":true,"models":["fixture-second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["fixture-strong","fixture-cheap"],"deepseek":["fixture-second"]},
        "readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,mode={mode};let requests=[],reads=[],writes=0;
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'explicit-anthropic-tool-object-native-key';if(command==='read_file')reads.push(args);if(command==='write_file')writes++;return original(command,args);}};
        const event=o=>'data: '+JSON.stringify(o)+'\n\n';
        globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
            if(requests.length>1)return new Response([{{type:'message_start',message:{{usage:{{input_tokens:11}}}}}},{{type:'content_block_start',index:0,content_block:{{type:'text',text:'第二轮正文完成'}}}},{{type:'content_block_stop',index:0}},{{type:'message_delta',delta:{{stop_reason:'end_turn'}},usage:{{output_tokens:9}}}},{{type:'message_stop'}}].map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
            const start={{type:'content_block_start',index:1,content_block:{{type:'tool_use',id:'native-read',name:'read_file',input:mode==='object'?{{path:'source.txt'}}:mode==='empty-fragments'?{{}}:null}}}};
            const fragments=[{{type:'content_block_delta',index:1,delta:{{type:'input_json_delta',partial_json:'{{"path":'}}}},{{type:'content_block_delta',index:1,delta:{{type:'input_json_delta',partial_json:'"source.txt"}}'}}}}];
            const frames=[{{type:'message_start',message:{{usage:{{input_tokens:111}}}}}},{{type:'content_block_start',index:0,content_block:{{type:'text',text:'前置原生正文'}}}},{{type:'content_block_stop',index:0}},start];
            if(mode!=='object')frames.push(...fragments);
            frames.push({{type:'content_block_stop',index:1}},{{type:'message_delta',delta:{{stop_reason:'tool_use'}},usage:{{output_tokens:7}}}},{{type:'message_stop'}});
            return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"native anthropic tool initial object fixture");
    value
}
#[test]
fn task_p_anthropic_tool_initial_input_native_executes_object_and_fragments() {
    for mode in ["object","empty-fragments","compat-null-fragments"] {
        let result=task_p_anthropic_tool_initial_input_valid_journey(mode);
        assert_eq!(result["result"]["exitCode"],0,"{mode}: {result}");
        assert_eq!(result["requests"].as_array().unwrap().len(),2,"{mode}: {result}");
        assert!(result["requests"].as_array().unwrap().iter().all(|m|m.as_str()==Some("fixture-cheap")),"{mode}: {result}");
        assert!(!result["requests"].as_array().unwrap().iter().any(|m|m.as_str()==Some("fixture-second")),"{mode}: {result}");
        assert_eq!(result["reads"].as_array().unwrap().len(),1,"{mode}: {result}");
        assert!(result["reads"][0].to_string().contains("source.txt"),"{mode}: {result}");
        assert_eq!(result["writes"],0,"{mode}: {result}");
        assert!(result["result"].to_string().contains("第二轮正文完成"),"{mode}: {result}");
        assert!(!result["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{mode}: {result}");
    }
    println!("EVIDENCE anthropic-tool-initial-input native:object initial args/empty object plus input_json_delta fragments/null plus fragments,one actual read_file with source.txt,two cheap rounds,exit0,no writes,no invalid-tool error");
}

#[test]
fn task_p_stream_observer_native_local_error_does_not_penalize_model() {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["first"]},"deepseek":{"enabled":true,"models":["second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["first"],"deepseek":["second"]},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"native observer fixture","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke;let requests=0;globalThis.invoke=async(c,a)=>c==='get_api_key'?'explicit-observer-native-key':original(c,a);
      globalThis.fetch=async()=>{{requests++;return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'native observer fixture'}}}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});}};
      const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='text')throw new Error('explicit native local view failure');}}}});
      const health=await invoke('persistent_kv_get',{{key:'codeghost.endpoint-health.v1'}});return JSON.stringify({{result,requests,health}});
    }})()"#,request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["requests"],1);assert_eq!(value["result"]["exitCode"],6,"{value}");
    assert!(value["result"].to_string().contains("explicit native local view failure"),"{value}");assert!(!value["result"].to_string().contains("STREAM_INTERRUPTED"),"{value}");
    let health: Value=serde_json::from_str(value["health"].as_str().unwrap_or("{}")).unwrap();
    for entry in health.as_object().unwrap().values() { assert_eq!(entry["consecutiveFailures"].as_u64().unwrap_or(0),0,"{value}"); }
    println!("EVIDENCE observer native:local text callback failure,exit6,1 request,no provider interruption or model penalty");
}

#[test]
fn task_p_responses_tool_completion_native_executes_exact_arguments() {
    for mode in ["terminal", "done", "item-done"] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("source.txt"),"native complete arguments proof").unwrap();
        let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
        store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://completion-native-fixture.invalid/v1","models":["first"]}}}).to_string()).unwrap();
        store.set("codeghost.model-routing.v1",r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
        store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
        let request=json!({"prompt":"read source.txt","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
        let source=format!(r#"(async()=>{{
          const original=invoke,mode={mode};let requests=0,reads=[];
          globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-completion-native-key';if(c==='read_file')reads.push(a);return original(c,a);}};
          const event=o=>'data: '+JSON.stringify(o)+'\n\n';
          globalThis.fetch=async()=>{{requests++;let frames;
            if(requests===1){{const item={{type:'function_call',id:'fc_1',call_id:'call_1',name:'read_file'}},args=JSON.stringify({{path:'source.txt'}});
              frames=[{{type:'response.output_item.added',item}}];
              if(mode==='done')frames.push({{type:'response.function_call_arguments.done',item_id:'fc_1',arguments:args}});
              if(mode==='item-done')frames.push({{type:'response.output_item.done',item:{{...item,arguments:args}}}});
              frames.push({{type:'response.completed',response:{{status:'completed',output:mode==='terminal'?[{{...item,arguments:args}}]:[]}}}});
            }}else frames=[{{type:'response.output_text.delta',delta:'native completed tool success'}},{{type:'response.completed',response:{{status:'completed'}}}}];
            return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
          }};
          const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads}});
        }})()"#,mode=json!(mode),request=json!(request));
        let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
        assert_eq!(value["result"]["exitCode"],0,"{mode}: {value}");assert_eq!(value["requests"],2,"{value}");
        assert_eq!(value["reads"].as_array().unwrap().len(),1,"{value}");
        assert!(value["reads"][0].to_string().contains("source.txt"),"{value}");
        assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"native complete arguments proof");
    }
    println!("EVIDENCE completion native:terminal/done/item-done,exact source.txt arguments,one actual read each,two rounds,no writes");
}

fn task_p_responses_tool_alias_write_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://tool-alias-write-native-fixture.invalid/v1","models":["first"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"写入 out.txt","workspace":root.to_string_lossy(),"allowWrite":true,"outputFormat":"json","maxRounds":2}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke,mode={mode};let requests=0,writes=0,writePaths=[],verificationRequested=false;
      globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-alias-write-native-key';if(c==='write_file'){{writes++;writePaths.push(a.path);}}return original(c,a);}};
      const event=o=>'data: '+JSON.stringify(o)+'\n\n';
      const args=JSON.stringify({{path:'out.txt',content:'native alias 内容'}});
      const added=(id,call_id,index)=>({{type:'response.output_item.added',item:{{type:'function_call',id:id,call_id:call_id,name:'write_file'}},output_index:index}});
      const doneArgs=(id,index)=>({{type:'response.function_call_arguments.done',item_id:id,output_index:index,arguments:args}});
      globalThis.fetch=async(_url,init)=>{{requests++;let frames;
        if(requests===3)verificationRequested=init.body.includes('<verification_required>');
        if(requests===1){{
          if(mode==='streamed-id-terminal-call-id')frames=[added('fc_1','call_1',0),{{type:'response.completed',response:{{status:'completed',output:[{{type:'function_call',call_id:'call_1',arguments:args}}]}}}}];
          else if(mode==='index-only-then-id')frames=[{{type:'response.output_item.added',item:{{type:'function_call',name:'write_file'}},output_index:0}},{{type:'response.output_item.done',item:{{type:'function_call',id:'fc_1',call_id:'call_1',name:'write_file',arguments:args}},output_index:0}},{{type:'response.completed',response:{{status:'completed'}}}}];
          else frames=[added('fc_1','call_1',0),doneArgs('fc_1',0),added('fc_2','call_2',1),doneArgs('fc_2',1),{{type:'response.completed',response:{{status:'completed'}}}}];
        }}else frames=[{{type:'response.output_text.delta',delta:'native alias 完成'}},{{type:'response.completed',response:{{status:'completed'}}}}];
        return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
      }};
      const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,writes,writePaths,verificationRequested}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_authorized(&source,&data,Some(&root),true,Arc::new(AtomicBool::new(false)),Duration::from_secs(25))).unwrap();
    assert_eq!(std::fs::read_to_string(root.join("out.txt")).unwrap(),"native alias 内容","{mode}: {value}");
    value
}
#[test]
fn task_p_responses_tool_alias_native_executes_exact_write_identities() {
    for (mode,expected) in [("streamed-id-terminal-call-id",1),("index-only-then-id",1),("two-independent-same-args",2)] {
        let value=task_p_responses_tool_alias_write_journey(mode);
        // Real writes without a successful verification command must remain incomplete.
        // Identity correctness is the exact side-effect count, not bypassing completion policy.
        assert_eq!(value["result"]["exitCode"],1,"{mode}: {value}");
        assert_eq!(value["result"]["payload"]["completion"]["incomplete"],true,"{mode}: {value}");
        assert!(value["result"].to_string().contains("改动尚未验证"),"{mode}: {value}");
        assert_eq!(value["requests"],3,"{mode}: {value}");
        assert_eq!(value["verificationRequested"],true,"{mode}: {value}");
        assert_eq!(value["writes"],expected,"{mode}: {value}");
        assert_eq!(value["writePaths"].as_array().unwrap().len(),expected,"{mode}: {value}");
        assert!(value["writePaths"].as_array().unwrap().iter().all(|p|p.as_str()==Some("out.txt")),"{mode}: {value}");
        assert!(value["result"].to_string().contains("native alias 完成"),"{mode}: {value}");
        assert!(!value["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{mode}: {value}");
    }
    println!("EVIDENCE responses-tool-alias native:streamed-id+terminal-call-id/index-only+supplement-id/two-independent-same-args,exact out.txt content,1/1/2 actual write_file,three rounds including verification prompt,unverified writes remain incomplete exit1");
}

fn task_p_responses_tool_alias_conflict_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("source.txt"),"must not execute conflicting responses tool identity").unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-strong"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://tool-alias-conflict-native-fixture.invalid/v1","models":["fixture-strong","fixture-cheap"],
        "modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-strong":{"tools":true,"contextTokens":200000}}},"deepseek":{"enabled":true,"models":["fixture-second"]}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen","deepseek"],"modelOrder":{"qwen":["fixture-strong","fixture-cheap"],"deepseek":["fixture-second"]},
        "readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
    let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke,mode={mode};let requests=[],reads=0,writes=0;
      globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-alias-conflict-native-key';if(c==='read_file')reads++;if(c==='write_file')writes++;return original(c,a);}};
      const event=o=>'data: '+JSON.stringify(o)+'\n\n';
      const added=(id,call_id,index)=>({{type:'response.output_item.added',item:{{type:'function_call',id:id,call_id:call_id,name:'read_file'}},output_index:index}});
      globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);let frames;
        if(mode==='conflict-index')frames=[added('fc_1','call_1',0),added('fc_1','call_1',1)];
        else if(mode==='conflict-call-id')frames=[added('fc_1','call_1',0),added('fc_1','call_2',0)];
        else frames=[added('fc_1','call_1',0),added('fc_2','call_2',1),added('fc_1','call_2',1)];
        frames.push({{type:'response.completed',response:{{status:'completed'}}}});
        return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
      }};
      const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
    }})()"#,mode=json!(mode),request=json!(request));
    let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
    assert_eq!(value["reads"],0,"{mode}: {value}");assert_eq!(value["writes"],0,"{mode}: {value}");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"must not execute conflicting responses tool identity","{mode}: {value}");
    value
}
#[test]
fn task_p_responses_tool_alias_conflict_native_rejects_without_executing_or_replaying() {
    for mode in ["conflict-index","conflict-call-id","frame-links-two-existing-tools"] {
        let value=task_p_responses_tool_alias_conflict_journey(mode);
        assert_ne!(value["result"]["exitCode"],0,"{mode}: {value}");
        assert!(value["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{mode}: {value}");
        assert_eq!(value["requests"],json!(["fixture-cheap"]),"{mode}: {value}");
        assert!(!value["requests"].as_array().unwrap().iter().any(|m|m.as_str()==Some("fixture-strong")||m.as_str()==Some("fixture-second")),"{mode}: {value}");
        assert_eq!(value["reads"],0,"{mode}: {value}");assert_eq!(value["writes"],0,"{mode}: {value}");
    }
    println!("EVIDENCE responses-tool-alias-conflict native:conflicting index/conflicting call_id/one frame linking two existing tools,STREAM_INVALID_TOOL_CALL,1 economy request,0 actual read_file/write_file,no retry or upgrade,original file retained");
}

#[test]
fn task_p_responses_argument_shape_native_rejects_without_execution_or_replay() {
    for mode in ["added", "item-done", "delta", "arguments-done", "terminal"] {
        for bad in [json!(42), json!({"text":"{}"}), json!(["{}"])] {
            let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join("source.txt"),"original shape proof").unwrap();
            let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
            store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-strong"}"#).unwrap();
            store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://arguments-shape-native.invalid/v1","models":["fixture-strong","fixture-cheap"],"modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-strong":{"tools":true,"contextTokens":200000}}}}}).to_string()).unwrap();
            store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen"],"modelOrder":{"qwen":["fixture-strong","fixture-cheap"]},"readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
            store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
            let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
            let source=format!(r#"(async()=>{{
              const original=invoke,mode={mode},bad={bad};let requests=[],reads=0,writes=0;
              globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-shape-native-key';if(c==='read_file')reads++;if(c==='write_file')writes++;return original(c,a);}};
              const event=o=>'data: '+JSON.stringify(o)+'\n\n';
              globalThis.fetch=async(url,init)=>{{requests.push(JSON.parse(init.body).model);
                const item={{type:'function_call',id:'fc_1',call_id:'call_1',name:'read_file',arguments:'{{"path":"source.txt"}}'}};
                const frames=[{{type:'response.output_item.added',output_index:0,item:{{...item,arguments:mode==='added'?bad:item.arguments}}}}];
                if(mode==='item-done')frames.push({{type:'response.output_item.done',output_index:0,item:{{...item,arguments:bad}}}});
                if(mode==='delta')frames.push({{type:'response.function_call_arguments.delta',item_id:'fc_1',delta:bad}});
                if(mode==='arguments-done')frames.push({{type:'response.function_call_arguments.done',item_id:'fc_1',arguments:bad}});
                frames.push({{type:'response.completed',response:{{status:'completed',output:mode==='terminal'?[{{...item,arguments:bad}}]:[]}}}});
                return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
              }};
              const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes}});
            }})()"#,mode=json!(mode),bad=bad,request=json!(request));
            let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
            assert_ne!(value["result"]["exitCode"],0,"{mode}/{bad}: {value}");
            assert!(value["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{mode}/{bad}: {value}");
            assert_eq!(value["requests"],json!(["fixture-cheap"]),"{mode}/{bad}: {value}");
            assert_eq!(value["reads"],0,"{value}");assert_eq!(value["writes"],0,"{value}");
            assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"original shape proof");
        }
    }
    println!("EVIDENCE responses-argument-shape native:5 paths x 3 malformed types,one economy request,zero read/write,no retry or upgrade");
}

#[test]
fn task_p_anthropic_delta_shape_native_rejects_without_execution_or_replay() {
    for mode in ["empty", "seeded", "partial", "valid"] {
        for bad in [json!(42), json!({"text":"{}"}), json!(["{}"])] {
            let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join("source.txt"),"original shape proof").unwrap();
            let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
            store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-strong"}"#).unwrap();
            store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"anthropic","baseUrl":"https://anthropic-delta-native.invalid/v1","models":["fixture-strong","fixture-cheap"],"modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-strong":{"tools":true,"contextTokens":200000}}}}}).to_string()).unwrap();
            store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen"],"modelOrder":{"qwen":["fixture-strong","fixture-cheap"]},"readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
            store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
            let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
            let source=format!(r#"(async()=>{{
              const original=invoke,mode={mode},bad={bad};let requests=[],reads=0,writes=0,readResults=[],toolResults=[];
              globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-shape-native-key';if(c==='read_file'){{reads++;const result=await original(c,a);readResults.push(result);return result;}}if(c==='write_file')writes++;return original(c,a);}};
              const event=o=>'data: '+JSON.stringify(o)+'\n\n';
              globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);if(requests.length>1)for(const m of body.messages)if(Array.isArray(m.content))for(const part of m.content)if(part.type==='tool_result')toolResults.push(part);
                if(mode==='valid'&&requests.length>1)return new Response(event({{type:'content_block_start',index:0,content_block:{{type:'text',text:'verified read'}}}})+event({{type:'message_delta',delta:{{stop_reason:'end_turn'}}}})+event({{type:'message_stop'}}));
                const frames=[{{type:'content_block_start',index:0,content_block:{{type:'tool_use',id:'call_1',name:'read_file',input:mode==='seeded'?{{path:'source.txt'}}:{{}}}}}}];
                if(mode==='partial')frames.push({{type:'content_block_delta',index:0,delta:{{type:'input_json_delta',partial_json:'{{"path":'}}}});
                frames.push({{type:'content_block_delta',index:0,delta:{{type:'input_json_delta',partial_json:mode==='valid'?'{{"path":"source.txt"}}':bad}}}});
                frames.push({{type:'message_delta',delta:{{stop_reason:'tool_use'}}}},{{type:'message_stop'}});
                return new Response(frames.map(event).join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
              }};
              const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes,readResults,toolResults}});
            }})()"#,mode=json!(mode),bad=bad,request=json!(request));
            let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
            if mode == "valid" {
                assert_eq!(value["result"]["exitCode"],0,"{mode}/{bad}: {value}");
                assert_eq!(value["requests"],json!(["fixture-cheap","fixture-cheap"]),"{value}");
                assert_eq!(value["reads"],1,"{value}");
                assert_eq!(value["readResults"].as_array().unwrap().len(),1,"{value}");
                assert_eq!(value["readResults"][0]["success"],true,"{value}");
                assert_eq!(value["readResults"][0]["data"],"original shape proof","{value}");
                assert_eq!(value["toolResults"].as_array().unwrap().len(),1,"{value}");
                assert_eq!(value["toolResults"][0]["tool_use_id"],"call_1","{value}");
                assert_ne!(value["toolResults"][0]["is_error"],true,"{value}");
                assert!(value["toolResults"][0]["content"].to_string().contains("original shape proof"),"{value}");
            } else {
                assert_ne!(value["result"]["exitCode"],0,"{mode}/{bad}: {value}");
                assert!(value["result"].to_string().contains("STREAM_INVALID_TOOL_CALL"),"{mode}/{bad}: {value}");
                assert_eq!(value["requests"],json!(["fixture-cheap"]),"{mode}/{bad}: {value}");
                assert_eq!(value["reads"],0,"{value}");
            }
            assert_eq!(value["writes"],0,"{value}");
            assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"original shape proof");
        }
    }
    println!("EVIDENCE anthropic-delta-shape native:3 paths x 3 malformed types,one economy request,zero read/write,no retry or upgrade;valid JSON control executes one read in two requests");
}

#[test]
fn task_p_openai_choice_shape_native_rejects_without_execution_or_replay() {
    for mode in ["choices-object", "choices-number", "choice-null", "choice-number", "choice-array", "delta-number", "delta-string", "delta-bool", "delta-array", "mixed-choice-number", "valid"] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("source.txt"),"original shape proof").unwrap();
        let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"fixture-strong"}"#).unwrap();
        store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"openai","baseUrl":"https://openai-choice-shape-native.invalid/v1","models":["fixture-strong","fixture-cheap"],"modelCapabilities":{"fixture-cheap":{"tools":true,"contextTokens":200000},"fixture-strong":{"tools":true,"contextTokens":200000}}}}}).to_string()).unwrap();
        store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":true,"providerOrder":["qwen"],"modelOrder":{"qwen":["fixture-strong","fixture-cheap"]},"readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"fixture-cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
        store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":false}"#).unwrap();
        let request=json!({"prompt":"读取source.txt后总结","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":2}).to_string();
        let source=format!(r#"(async()=>{{
          const original=invoke,mode={mode};let requests=[],reads=0,writes=0,readResults=[],toolResults=[],toolCalls=[];
          globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-shape-native-key';if(c==='read_file'){{reads++;const result=await original(c,a);readResults.push(result);return result;}}if(c==='write_file')writes++;return original(c,a);}};
          const event=o=>'data: '+JSON.stringify(o)+'\n\n';
          const readChoice=(index,id)=>({{delta:{{tool_calls:[{{index,id,type:'function',function:{{name:'read_file',arguments:JSON.stringify({{path:'source.txt'}})}}}}]}}}});
          globalThis.fetch=async(url,init)=>{{const body=JSON.parse(init.body);requests.push(body.model);
            if(requests.length>1){{
              for(const m of body.messages){{if(m.role==='tool')toolResults.push(m);if(m.role==='assistant'&&Array.isArray(m.tool_calls))toolCalls.push(...m.tool_calls);}}
              return new Response(event({{choices:[{{delta:{{content:'verified read'}},finish_reason:'stop'}}]}})+'data: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
            }}
            const malformed={{
              'choices-object':{{choices:{{}}}},'choices-number':{{choices:42}},
              'choice-null':{{choices:[null]}},'choice-number':{{choices:[42]}},'choice-array':{{choices:[[]]}},
              'delta-number':{{choices:[{{delta:42}}]}},'delta-string':{{choices:[{{delta:'bad'}}]}},
              'delta-bool':{{choices:[{{delta:false}}]}},'delta-array':{{choices:[{{delta:[]}}]}},
              'mixed-choice-number':{{choices:[readChoice(1,'call_2'),42]}}
            }};
            const frames=[{{choices:[readChoice(0,'call_1')]}}];
            if(mode!=='valid')frames.push(malformed[mode]);
            frames.push({{choices:[{{delta:{{}},finish_reason:'tool_calls'}}]}});
            return new Response(frames.map(event).join('')+'data: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
          }};
          const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,writes,readResults,toolResults,toolCalls}});
        }})()"#,mode=json!(mode),request=json!(request));
        let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
        if mode == "valid" {
            assert_eq!(value["result"]["exitCode"],0,"{mode}: {value}");
            assert!(value["result"].to_string().contains("verified read"),"{value}");
            assert_eq!(value["requests"],json!(["fixture-cheap","fixture-cheap"]),"{value}");
            assert_eq!(value["reads"],1,"{value}");
            assert_eq!(value["readResults"].as_array().unwrap().len(),1,"{value}");
            assert_eq!(value["readResults"][0]["success"],true,"{value}");
            assert_eq!(value["readResults"][0]["data"],"original shape proof","{value}");
            assert_eq!(value["toolCalls"].as_array().unwrap().len(),1,"{value}");
            assert_eq!(value["toolCalls"][0]["id"],"call_1","{value}");
            assert_eq!(value["toolCalls"][0]["function"]["name"],"read_file","{value}");
            assert_eq!(serde_json::from_str::<Value>(value["toolCalls"][0]["function"]["arguments"].as_str().unwrap()).unwrap(),json!({"path":"source.txt"}),"{value}");
            assert_eq!(value["toolResults"].as_array().unwrap().len(),1,"{value}");
            assert_eq!(value["toolResults"][0]["tool_call_id"],value["toolCalls"][0]["id"],"{value}");
            let content=value["toolResults"][0]["content"].as_str().unwrap();
            assert!(content.contains("Tool 1 succeeded (read_file):"),"{value}");
            assert!(content.contains(&value["readResults"][0]["data"].to_string()),"{value}");
            assert!(content.contains("失败0项"),"{value}");
        } else {
            assert_ne!(value["result"]["exitCode"],0,"{mode}: {value}");
            assert!(value["result"].to_string().contains("STREAM_INVALID_EVENT"),"{mode}: {value}");
            assert_eq!(value["requests"],json!(["fixture-cheap"]),"{mode}: {value}");
            assert_eq!(value["reads"],0,"{mode}: {value}");
            assert_eq!(value["readResults"],json!([]),"{mode}: {value}");
            assert_eq!(value["toolResults"],json!([]),"{mode}: {value}");
            assert_eq!(value["toolCalls"],json!([]),"{mode}: {value}");
        }
        assert_eq!(value["writes"],0,"{mode}: {value}");
        assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"original shape proof");
    }
    println!("EVIDENCE openai-choice-shape native:10 malformed choices/choice/delta containers after a complete read call,STREAM_INVALID_EVENT,one economy request,zero read/write,no retry or upgrade;valid control reads once with matching tool content/id,two economy requests,exit0");
}

#[test]
fn task_p_responses_terminal_text_native_retains_output_and_events() {
    for mode in ["terminal-only", "streamed", "malformed-content", "malformed-only", "malformed-output", "streamed-malformed-output", "failed", "incomplete", "incomplete-tool-terminal", "completed-status-incomplete-tool", "incomplete-tool-streamed"] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
        let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
        store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://terminal-text-native-fixture.invalid/v1","models":["first"]}}}).to_string()).unwrap();
        store.set("codeghost.model-routing.v1",r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
        store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
        let request=json!({"prompt":"terminal text native fixture","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
        let source=format!(r#"(async()=>{{
          const original=invoke,mode={mode};let requests=0,events=[],reads=0,writes=0;
          globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-terminal-text-native-key';if(c==='read_file')reads++;if(c==='write_file')writes++;return original(c,a);}};
          globalThis.fetch=async()=>{{requests++;let output=[{{type:'message',role:'assistant',content:[{{type:'output_text',text:'native terminal正文'}},{{type:'output_text',text:' + second'}}]}}];
            const malformed={{type:'message',role:'assistant',content:{{type:'output_text',text:'must not be exposed'}}}};
            if(mode==='malformed-content')output.unshift(malformed);
            if(mode==='malformed-only')output=[malformed];
            if(mode==='malformed-output'||mode==='streamed-malformed-output')output={{invalid:true}};
            if(mode==='incomplete-tool-terminal')output=[{{type:'function_call',id:'tool-0',call_id:'call-0',arguments:'{{"path":"source.txt"}}'}}];
            if(mode==='completed-status-incomplete-tool')output=[{{type:'function_call',id:'tool-0',call_id:'call-0',name:'read_file',arguments:'{{"path":'}}];
            if(mode==='incomplete-tool-streamed')output=[];
            const incomplete=mode==='incomplete'||mode==='incomplete-tool-terminal'||mode==='incomplete-tool-streamed'||mode==='completed-status-incomplete-tool';
            const terminalType=mode==='failed'?'response.failed':(mode==='incomplete'||mode==='incomplete-tool-terminal'||mode==='incomplete-tool-streamed')?'response.incomplete':'response.completed';
            const frames=mode==='streamed'||mode==='streamed-malformed-output'?[{{type:'response.output_text.delta',delta:'native streamed正文'}}]:[];
            if(mode==='incomplete-tool-streamed')frames.push({{type:'response.output_item.added',item:{{type:'function_call',id:'tool-0',call_id:'call-0',name:'read_file'}}}},{{type:'response.function_call_arguments.delta',item_id:'tool-0',delta:'{{"path":"source'}});
            frames.push({{type:terminalType,response:{{status:mode==='failed'?'failed':incomplete?'incomplete':'completed',output,usage:{{input_tokens:17,output_tokens:9}},...(mode==='failed'?{{error:{{message:'explicit terminal failure'}}}}:{{}})}}}});
            return new Response(frames.map(o=>'data: '+JSON.stringify(o)+'\n\n').join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
          }};
          const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='text')events.push(e);}}}});return JSON.stringify({{result,requests,events,reads,writes}});
        }})()"#,mode=json!(mode),request=json!(request));
        let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
        assert_eq!(value["requests"],1,"{mode}: {value}");
        if ["failed", "incomplete", "malformed-only", "malformed-output", "incomplete-tool-terminal", "completed-status-incomplete-tool", "incomplete-tool-streamed"].contains(&mode) {
            assert_ne!(value["result"]["exitCode"],0,"{value}");
            assert!(!value["events"].to_string().contains("native terminal正文"),"{value}");
            if ["incomplete-tool-terminal", "completed-status-incomplete-tool", "incomplete-tool-streamed"].contains(&mode) {
                assert!(value["result"].to_string().contains("STREAM_OUTPUT_INCOMPLETE"),"{value}");
                assert_eq!(value["reads"],0,"{value}");assert_eq!(value["writes"],0,"{value}");
            }
            if mode.starts_with("malformed-") {assert!(value["result"].to_string().contains("STREAM_EMPTY_RESPONSE"),"{value}");}
        } else {
            assert_eq!(value["result"]["exitCode"],0,"{value}");
            let expected=if mode.starts_with("streamed") { "native streamed正文" } else { "native terminal正文 + second" };
            assert!(value["result"].to_string().contains(expected),"{value}");
            assert!(value["events"].to_string().contains(expected),"{value}");
            assert_eq!(value["result"]["payload"]["usage"]["inputTokens"],17,"{value}");
            if mode=="streamed" {assert!(!value["events"].to_string().contains("native terminal正文"),"{value}");}
        }
    }
    println!("EVIDENCE terminal-text native:terminal-only/multiple parts/streamed-no-duplicate/failed/incomplete/incomplete-tool-terminal/completed-status-incomplete-tool/incomplete-tool-streamed,1 request each,0 actual read_file/write_file,real QuickJS headless and text events; HTTP fixture");
}

#[test]
fn task_p_responses_terminal_thinking_native_retains_output_and_events() {
    for mode in ["terminal-only", "reasoning-only", "streamed-body", "streamed-thinking", "failed", "incomplete"] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
        let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"first"}"#).unwrap();
        store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"protocol":"responses","baseUrl":"https://terminal-thinking-native-fixture.invalid/v1","models":["first"]}}}).to_string()).unwrap();
        store.set("codeghost.model-routing.v1",r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
        store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
        let request=json!({"prompt":"terminal thinking native fixture","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
        let source=format!(r#"(async()=>{{
          const original=invoke,mode={mode};let requests=0,thoughts=[],events=[],reads=0;
          globalThis.invoke=async(c,a)=>{{if(c==='get_api_key')return 'explicit-terminal-thinking-native-key';if(c==='read_file')reads++;return original(c,a);}};
          globalThis.fetch=async()=>{{requests++;
            const reasoning={{type:'reasoning',summary:[{{type:'summary_text',text:'native terminal思考🙂'}}],content:[{{type:'reasoning_text',text:' + details'}}]}};
            const message={{type:'message',role:'assistant',content:[{{type:'output_text',text:'native terminal正文'}}]}};
            const output=mode==='reasoning-only'?[reasoning]:[reasoning,message],frames=[];
            if(mode==='streamed-body')frames.push({{type:'response.output_text.delta',delta:'native streamed正文'}});
            if(mode==='streamed-thinking')frames.push({{type:'response.reasoning_summary_text.delta',delta:'native streamed思考'}});
            frames.push({{type:mode==='failed'?'response.failed':mode==='incomplete'?'response.incomplete':'response.completed',response:{{status:mode==='failed'?'failed':mode==='incomplete'?'incomplete':'completed',output,usage:{{input_tokens:17,output_tokens:9}},...(mode==='failed'?{{error:{{message:'explicit terminal thinking failure'}}}}:{{}})}}}});
            return new Response(frames.map(o=>'data: '+JSON.stringify(o)+'\n\n').join(''),{{headers:{{'Content-Type':'text/event-stream'}}}});
          }};
          const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='thinking')thoughts.push(e);if(e.type==='text')events.push(e);}}}});return JSON.stringify({{result,requests,thoughts,events,reads}});
        }})()"#,mode=json!(mode),request=json!(request));
        let value=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap();
        assert_eq!(value["requests"],1,"{mode}: {value}");
        assert_eq!(value["reads"],0,"{value}");
        if mode=="failed" || mode=="incomplete" {
            assert_ne!(value["result"]["exitCode"],0,"{value}");
            assert!(value["thoughts"].as_array().unwrap().is_empty(),"{value}");
            assert!(!value["events"].to_string().contains("native terminal正文"),"{value}");
        } else {
            assert_eq!(value["result"]["exitCode"],0,"{value}");
            // CLI does not expose thinking events. A reasoning-only response must
            // still pass the parser's nonempty-response guard in real QuickJS.
            let events=value["events"].as_array().unwrap();
            if mode=="reasoning-only" {
                assert!(events.is_empty(),"{value}");
            } else if mode=="streamed-body" {
                assert_eq!(events.last().unwrap()["text"].as_str(),Some("native streamed正文"),"{value}");
                assert!(!value["events"].to_string().contains("native terminal正文"),"{value}");
            } else {
                assert_eq!(events.last().unwrap()["text"].as_str(),Some("native terminal正文"),"{value}");
            }
        }
    }
    println!("EVIDENCE terminal-thinking native:terminal-only/reasoning-only/streamed-body/streamed-thinking/failed/incomplete,1 request each,0 actual reads,real QuickJS nonempty reasoning success and body events; exact thinking callbacks covered by parser tests");
}

fn task_p_error_response_body_journey(mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap();let root=fixture.path().join("workspace");std::fs::create_dir_all(&root).unwrap();
    let data=fixture.path().join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"primary"}"#).unwrap();
    store.set("codeghost.provider-config.v1",&json!({"providers":{"qwen":{"enabled":true,"models":["primary","cheap"],"modelCapabilities":{"cheap":{"tools":true,"contextTokens":200000},"primary":{"tools":true,"contextTokens":200000}}}}}).to_string()).unwrap();
    store.set("codeghost.model-routing.v1",&json!({"strategy":"standard","failoverEnabled":false,"providerOrder":[],"modelOrder":{},"readOnlyEconomyEnabled":true,"readOnlyEconomyUpgradeEnabled":true,"cheapModel":{"providerId":"qwen","model":"cheap"},"advanced":{"attemptsPerProvider":1}}).to_string()).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request=json!({"prompt":"native bounded error body","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
    let source=format!(r#"(async()=>{{
      const original=invoke,mode={mode};let requests=[],reads=0,cancels=0;
      globalThis.invoke=async(c,a)=>c==='get_api_key'?'explicit-body-native-key':original(c,a);
      globalThis.fetch=async(url,init)=>{{requests.push(JSON.parse(init.body).model);
        if(requests.length>1)return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'fixture complete error recovery'}}}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        let sent=false;return new Response(new ReadableStream({{pull(s){{reads++;
          if(mode==='empty'){{s.enqueue(new Uint8Array());return;}}
          if(mode==='transport'){{const e=new Error('explicit error body abort');e.name='AbortError';s.error(e);return;}}
          if(sent&&mode==='exact'){{s.close();return;}}sent=true;
          s.enqueue(new TextEncoder().encode('model_not_found'+' '.repeat((mode==='exact'?8192:8193)-15)));
        }},cancel(){{cancels++;}}}}),{{status:404}});
      }};
      const result=await CodeGhostCore.runNativeHeadless({request});return JSON.stringify({{result,requests,reads,cancels}});
    }})()"#,mode=json!(mode),request=json!(request));
    tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),None)).unwrap()
}
#[test]
fn task_p_error_response_body_native_limit_empty_and_transport_no_upgrade() {
    for mode in ["oversize","empty","transport"] {
        let value=task_p_error_response_body_journey(mode);assert_ne!(value["result"]["exitCode"],0,"{value}");
        assert_eq!(value["requests"],json!(["cheap"]),"{value}");
        if mode=="oversize" {assert!(value["reads"].as_u64().unwrap()<=2,"{value}");}
        else if mode=="empty" {assert!((32..=33).contains(&value["reads"].as_u64().unwrap()),"{value}");assert!(value["result"].to_string().contains("空分片"),"{value}");}
        else {assert_eq!(value["reads"],1,"{value}");}
        if mode!="transport" {assert_eq!(value["cancels"],1,"{value}");}
    }
    println!("EVIDENCE error-body native:8193-byte/32-empty-chunks/transport-abort,1 economic request each,no upgrade,bounded reads");
}
#[test]
fn task_p_error_response_body_native_exact_complete_retains_upgrade() {
    let value=task_p_error_response_body_journey("exact");assert_eq!(value["result"]["exitCode"],0,"{value}");
    assert_eq!(value["requests"],json!(["cheap","primary"]));assert_eq!(value["reads"],2);
    println!("EVIDENCE error-body native:8192-byte complete404,2 requests cheap/primary,authorized single same-provider upgrade retained");
}
fn task_p_index_output_journey(tool: &str, mode: &str) -> Value {
    let fixture=tempfile::tempdir().unwrap().keep();let root=fixture.join("workspace");std::fs::create_dir_all(root.join("src")).unwrap();
    let mut source_text="export function baseAlpha(){ return 1; }\n".to_owned();
    for index in 0..25 {source_text.push_str(&format!("export function alpha{index}(){{ return baseAlpha(); }}\n"));}
    std::fs::write(root.join("src/main.ts"),&source_text).unwrap();
    let dependencies:serde_json::Map<String,Value>=(0..22).map(|i|(format!("dependency-{i}"),json!(format!("1.0.{i}")))).collect();
    std::fs::write(root.join("package.json"),json!({"name":"index-fixture","main":"src/main.ts","dependencies":dependencies}).to_string()).unwrap();
    crate::code_intelligence::execute(&crate::indexer::IndexState::default(),&root,crate::code_intelligence::CodeRequest::Refresh).unwrap();
    let data=fixture.join("data");let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1",&json!({"projectRulesEnabled":false,"hooksEnabled":false,"skillsEnabled":false,"fileReadCacheEnabled":false,"readOnlyOutputReuseEnabled":mode!="off"}).to_string()).unwrap();
    let arguments=match tool {"search_symbols"=>json!({"query":"alpha","max_results":20}),"search_code"=>json!({"query":"baseAlpha","limit":10,"path_prefix":"src"}),
        "project_overview"=>json!({"max_depth":2}),"call_hierarchy"=>json!({"symbol":"baseAlpha","direction":"incoming","max_depth":1,"limit":20}),_=>panic!("unknown test tool")};
    let request=json!({"prompt":"三次真实索引查询","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":if mode=="context"{8}else{5}}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke,tool={tool},mode={mode},arguments_={arguments};let queries=0,probes=0,requests=0,outputs=[],events=[],observed=[];
        globalThis.invoke=async(command,args)=>{{if(command==='get_api_key')return 'fixture';if(command==='capture_task_snapshot')probes++;
            if(command==='code_intelligence'){{queries++;const result=await original(command,args);observed.push(result);return result;}}return original(command,args);}};
        globalThis.fetch=async(url,init)=>{{requests++;const body=JSON.parse(init.body);
            if((mode==='change'||mode==='budget-change')&&requests===2)__codeghostEmitEvent(JSON.stringify({{type:'index_fixture_change'}}));
            const budgetMode=mode.startsWith('budget');
            if(requests===(mode==='context'?7:budgetMode?3:4))outputs=body.messages.filter(m=>m.role==='tool').map(m=>String(m.content));
            let delta;
            if(budgetMode&&requests<=2){{const count=requests===1?1:12;delta={{tool_calls:Array.from({{length:count}},(_,index)=>({{index,id:'budget-'+requests+'-'+index,type:'function',function:{{name:tool,arguments:JSON.stringify(arguments_)}}}}))}};}}
            else delta=!budgetMode&&requests<=(mode==='context'?6:3)?{{tool_calls:[{{index:0,id:'index-'+requests,type:'function',function:{{name:tool,arguments:JSON.stringify(arguments_)}}}}]}}:{{content:'已观察真实索引及完整边界'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        let result;
        if(mode==='context'){{await CodeGhostCore.initializeNativeCore();result=await CodeGhostCore.executeHeadless(JSON.parse({request}),{{maxContextTokens:12000,resolveModel:()=>({{providerId:'qwen',model:'qwen-plus',apiKey:'explicit-fixture'}}),onEvent:e=>{{if(e.type==='tool')events.push(e);}}}});}}
        else result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:e=>{{if(e.type==='tool')events.push(e);}}}});
        return JSON.stringify({{result,queries,probes,requests,outputs,events,observed,bodyChars:outputs.reduce((n,s)=>n+s.length,0)}});
    }})()"#,tool=json!(tool),mode=json!(mode),arguments=arguments,request=json!(request));
    let changed_root=root.clone();
    let sink:EventSink=Arc::new(move |raw|{let event:Value=serde_json::from_str(raw).map_err(|e|e.to_string())?;
        if event["type"]=="index_fixture_change" {std::fs::write(changed_root.join("src/changed.ts"),"export function alphaExternal(){ return baseAlpha(); }\n").map_err(|e|e.to_string())?;}
        Ok(())});
    let result=tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(25),Some(sink))).unwrap();
    assert_eq!(result["result"]["exitCode"],0,"{result}");
    assert_eq!(result["queries"],if mode=="context"{6}else if mode.starts_with("budget"){13}else{3},"{result}");
    assert_eq!(result["probes"],0);assert_eq!(result["requests"],if mode=="context"{7}else if mode.starts_with("budget"){3}else{4});
    assert_eq!(std::fs::read_to_string(root.join("src/main.ts")).unwrap(),source_text);
    println!("EVIDENCE index native tool={tool} mode={mode}; queries={} requests={} bodyChars={} matches={}; complete metadata retained; fixture {}",result["queries"],result["requests"],result["bodyChars"],result["result"]["payload"]["toolCacheStats"]["freshMatches"],fixture.display());
    result
}
#[test]
fn task_p_index_output_native_complete_metadata_controls_reuse() {
    for tool in ["search_symbols","search_code","project_overview","call_hierarchy"] {
        let off=task_p_index_output_journey(tool,"off");let on=task_p_index_output_journey(tool,"on");
        assert_eq!(off["result"]["payload"]["toolCacheStats"]["freshChecks"],0);
        assert_eq!(on["result"]["payload"]["toolCacheStats"]["freshChecks"],3);assert_eq!(on["result"]["payload"]["toolCacheStats"]["hits"],0);
        let observed=on["observed"].as_array().unwrap();let mut matches=0;
        let stable=|value:&Value|{let mut copy=value.clone();if let Some(object)=copy.as_object_mut(){object.remove("index");}copy};
        for index in 1..3 {let same=stable(&observed[index])==stable(&observed[index-1]);matches+=u64::from(same);assert_eq!(on["events"][index]["cache"]["hit"],same);}
        assert_eq!(on["result"]["payload"]["toolCacheStats"]["freshMatches"],matches);
        if tool!="project_overview" {
            let mut bodies=std::collections::HashMap::<String,Value>::new();
            for (index,output) in on["outputs"].as_array().unwrap().iter().enumerate() {
                let wire:Value=serde_json::from_str(output.as_str().unwrap()).unwrap();
                assert_eq!(wire["protocol"],"codeghost_index_output_v1");
                let mut body=if let Some(id)=wire["body_id"].as_str(){bodies.insert(id.into(),wire["stable_body"].clone());wire["stable_body"].clone()}
                    else {bodies.get(wire["body_reference"].as_str().unwrap()).unwrap().clone()};
                body.as_object_mut().unwrap().insert("index".into(),wire["latest_index"].clone());
                assert_eq!(body,observed[index],"latest metadata + body must reconstruct complete host observation");
                assert_eq!(wire["latest_index"]["last_updated_ms"],observed[index]["index"]["last_updated_ms"]);
            }
            assert_eq!(matches,2);
        }
        if tool=="project_overview" {assert_eq!(matches,2);assert!(on["bodyChars"].as_u64().unwrap()<off["bodyChars"].as_u64().unwrap()/2);assert!(observed[0].as_str().unwrap().contains("推断"));}
        else {assert!(observed.iter().all(|row|row["index"]["last_updated_ms"].is_number()));}
        if tool=="call_hierarchy" {assert_eq!(observed[0]["confidence"],"syntactic");assert!(observed[0]["omitted_edges"].as_u64().unwrap()>0);}
        if tool=="search_symbols" {assert!(observed[0]["items"].as_array().unwrap().iter().all(|item|item["precision"].is_string()));}
    }
}
#[test]
fn task_p_index_output_native_external_source_changes_result() {
    for tool in ["search_symbols","search_code","project_overview","call_hierarchy"] {
        let result=task_p_index_output_journey(tool,"change");
        assert_eq!(result["events"][1]["cache"]["hit"],false);assert_ne!(result["events"][0]["cache"]["reference"],result["events"][1]["cache"]["reference"]);
        assert_ne!(result["observed"][0],result["observed"][1]);
        if tool!="project_overview" {assert_eq!(result["observed"][1]["index"]["files"].as_u64().unwrap(),result["observed"][0]["index"]["files"].as_u64().unwrap()+1);}
    }
}
#[test]
fn task_p_index_budget_native_reference_fits_smaller_tool_window() {
    let result=task_p_index_output_journey("search_symbols","budget-on");
    let outputs=result["outputs"].as_array().unwrap();assert_eq!(outputs.len(),13);
    let source:Value=serde_json::from_str(outputs[0].as_str().unwrap()).unwrap();
    assert!(outputs[0].as_str().unwrap().encode_utf16().count()>2666);
    let mut total=0;
    for index in 1..13 {
        let content=outputs[index].as_str().unwrap();let wire:Value=serde_json::from_str(content).unwrap();
        assert_eq!(wire["body_reference"],source["body_id"]);
        assert!(content.encode_utf16().count()<=2666);
        let mut reconstructed=source["stable_body"].clone();reconstructed.as_object_mut().unwrap().insert("index".into(),wire["latest_index"].clone());
        assert_eq!(reconstructed,result["observed"][index],"full current metadata and reused body must match host");
        total+=content.encode_utf16().count();
    }
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["references"],12);
    println!("EVIDENCE native budget:13 host queries/3 model requests; first source chars={},12 complete references chars={},per-tool budget2666; source intact,current metadata reconstructed",
        outputs[0].as_str().unwrap().encode_utf16().count(),total);
}
#[test]
fn task_p_index_budget_native_changed_body_does_not_use_old_source() {
    let result=task_p_index_output_journey("search_symbols","budget-change");
    assert_ne!(result["events"][0]["cache"]["reference"],result["events"][1]["cache"]["reference"]);
    let outputs=result["outputs"].as_array().unwrap();assert_eq!(outputs.len(),13);
    assert!(outputs.iter().skip(1).all(|content|content.as_str().unwrap().contains("输出已截断")&&!content.as_str().unwrap().contains("body_reference")));
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["references"],0);
}
#[test]
fn task_p_reference_budget_native_retains_source_and_six_complete_observations() {
    let result=task_p_index_output_journey("search_symbols","context");
    let outputs=result["outputs"].as_array().unwrap();assert_eq!(outputs.len(),6);
    let source:Value=serde_json::from_str(outputs[0].as_str().unwrap()).unwrap();assert!(source["stable_body"].is_object());
    for index in 1..6 {
        let wire:Value=serde_json::from_str(outputs[index].as_str().unwrap()).unwrap();assert_eq!(wire["body_reference"],source["body_id"]);
        let mut raw=source["stable_body"].clone();raw.as_object_mut().unwrap().insert("index".into(),wire["latest_index"].clone());
        assert_eq!(raw,result["observed"][index]);
    }
    assert_eq!(result["result"]["payload"]["toolCacheStats"]["references"],5);
    println!("EVIDENCE native reference-budget:context12000,6 actual index queries/7 model requests,6 observations retained with earlier complete source,5 metadata-complete references");
}
#[test]
fn task_p_read_cache_native_probe_requires_authority_and_strict_bounded_request() {
    let fixture=tempfile::tempdir().unwrap().keep();let root=fixture.join("root");let outside=fixture.join("outside");
    std::fs::create_dir(&root).unwrap();std::fs::create_dir(&outside).unwrap();
    std::fs::write(root.join("source.txt"),"before").unwrap();std::fs::write(outside.join("private.txt"),"private").unwrap();
    let state=WorkspaceState::new(root.clone());let store=PersistentKvStore::from_app_data(&fixture.join("data")).unwrap();
    let leases=leases::Leases::new(&fixture.join("data"));
    let args=json!({"workspacePath":root.to_string_lossy(),"paths":["source.txt"]});
    let valid=dispatch(&store,Some(&state),&leases,false,None,&crate::system_resources::ResourceState::default(),"capture_task_snapshot",&args.to_string()).unwrap();
    assert!(valid["workspaceIdentity"].as_str().unwrap().contains('|'));
    assert!(valid["files"][0]["fingerprint"].as_str().unwrap().starts_with("sha256:"));
    assert!(dispatch(&store,None,&leases,false,None,&crate::system_resources::ResourceState::default(),"capture_task_snapshot",&args.to_string()).is_err());
    for invalid in [json!({"paths":["source.txt"]}),json!({"workspacePath":null,"paths":[]}),
        json!({"workspacePath":root.to_string_lossy(),"paths":["source.txt"],"allowWrite":true}),
        json!({"workspacePath":root.to_string_lossy(),"paths":"source.txt"}),
        json!({"workspacePath":outside.to_string_lossy(),"paths":["private.txt"]}),
        json!({"workspacePath":root.to_string_lossy(),"paths":["../outside/private.txt"]}),
        json!({"workspacePath":root.to_string_lossy(),"paths":vec!["source.txt";101]}),
        json!({"workspacePath":root.to_string_lossy(),"paths":["source.txt","source.txt"]})] {
        assert!(dispatch(&store,Some(&state),&leases,false,None,&crate::system_resources::ResourceState::default(),"capture_task_snapshot",&invalid.to_string()).is_err(),"{invalid}");
    }
    let snapshot=valid.clone();let normalized_root=state.root().unwrap();state.revoke_root(&normalized_root).unwrap();
    assert!(dispatch(&store,Some(&state),&leases,false,None,&crate::system_resources::ResourceState::default(),"capture_task_snapshot",&args.to_string()).is_err());
    assert!(snapshot["files"][0]["fingerprint"].is_string(),"old snapshot does not restore authority");
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"before");
    assert_eq!(std::fs::read_to_string(outside.join("private.txt")).unwrap(),"private");
}
#[test]
fn task_p_read_cache_native_probe_real_quickjs_metadata_and_pre_cancel() {
    let fixture=tempfile::tempdir().unwrap().keep();let root=fixture.join("root");std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("source.txt"),"readonly").unwrap();let data=fixture.join("data");
    let source=format!(r#"(async()=>{{const snapshot=await invoke('capture_task_snapshot',{{workspacePath:{root},paths:['source.txt','missing.txt']}});return JSON.stringify(snapshot);}})()"#,root=json!(root.to_string_lossy()));
    let snapshot=tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert_eq!(snapshot["files"][1]["fingerprint"],"missing");
    assert_eq!(snapshot["files"][0]["path"],"source.txt");assert!(snapshot["workspaceIdentity"].is_string());
    assert!(tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&root),Arc::new(AtomicBool::new(true)),Duration::from_secs(5))).is_err());
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(),"readonly");
}

#[test]
fn native_git_file_list_preserves_names_counts_and_read_only_boundary() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    assert!(crate::process_command::background_command("git").args(["init", "--quiet"])
        .current_dir(&root).status().unwrap().success());
    for (name, content) in [(" leading.txt", "leading"), ("a..txt", "tracked"), ("中文 空格.txt", "中文"),
        (".gitignore", "ignored.txt\n"), ("ignored.txt", "ignored")] {
        std::fs::write(root.join(name), content).unwrap();
    }
    std::fs::create_dir(root.join(".codeghost")).unwrap();
    std::fs::write(root.join(".codeghost/state.json"), "internal").unwrap();
    assert!(crate::process_command::background_command("git").args(["add", "a..txt"])
        .current_dir(&root).status().unwrap().success());
    let blob = crate::process_command::background_command("git").args(["rev-parse", ":a..txt"])
        .current_dir(&root).output().unwrap();
    assert!(blob.status.success());
    let blob = String::from_utf8(blob.stdout).unwrap().trim().to_owned();
    // 未合并索引同一文件有多个 stage，文件清单应按路径去重。
    use std::io::Write;
    let mut update = crate::process_command::background_command("git").args(["update-index", "--index-info"])
        .current_dir(&root).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped()).spawn().unwrap();
    update.stdin.take().unwrap().write_all(format!("0 {}\ta..txt\n100644 {blob} 1\ta..txt\n100644 {blob} 2\ta..txt\n", "0".repeat(40)).as_bytes()).unwrap();
    let output = update.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let source = r#"(async()=>{
        const all=await invoke('git_list_files',{repoPath:'.'});
        const capped=await invoke('git_list_files',{repoPath:'.',limit:2});
        const escape=await invoke('git_list_files',{repoPath:'../outside'});
        const rejected=[];
        for(const limit of [0,-1,1.5,20001,'2',true]){
            try{const result=await invoke('git_list_files',{repoPath:'.',limit});rejected.push(!result.success);}
            catch{rejected.push(true);}
        }
        return JSON.stringify({all,capped,escape,rejected});
    })()"#;
    let data = fixture.path().join("data");
    let result = tauri::async_runtime::block_on(evaluate_scoped(source, &data, Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["all"]["success"], true, "{result}");
    let mut names: Vec<&str> = result["all"]["data"].as_array().unwrap().iter().map(|file| file.as_str().unwrap()).collect();
    names.sort();
    assert_eq!(names, vec![" leading.txt", ".gitignore", "a..txt", "中文 空格.txt"]);
    assert_eq!(result["all"]["file_list_summary"], json!({"limit":2000,"total_count":4,"returned_count":4,
        "omitted_count":0,"excluded_count":1,"truncated":false}));
    assert_eq!(result["capped"]["file_list_summary"], json!({"limit":2,"total_count":4,"returned_count":2,
        "omitted_count":2,"excluded_count":1,"truncated":true}));
    assert_eq!(result["escape"]["success"], false, "{result}");
    assert!(result["rejected"].as_array().unwrap().iter().all(|value| *value == json!(true)));
    let unscoped = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>{let denied=false;try{await invoke('git_list_files',{repoPath:'.'});}catch{denied=true;}return JSON.stringify({denied});})()"#,
        &data, None, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(unscoped["denied"], true);
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert_eq!(std::fs::read_to_string(root.join("a..txt")).unwrap(), "tracked");
}

#[test]
fn native_git_file_list_preserves_control_and_quoted_index_names() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    assert!(crate::process_command::background_command("git").args(["init", "--quiet"])
        .current_dir(root).status().unwrap().success());
    std::fs::write(root.join("seed.txt"), "original").unwrap();
    assert!(crate::process_command::background_command("git").args(["add", "seed.txt"])
        .current_dir(root).status().unwrap().success());
    let output = crate::process_command::background_command("git").args(["rev-parse", ":seed.txt"])
        .current_dir(root).output().unwrap();
    assert!(output.status.success());
    let blob = String::from_utf8(output.stdout).unwrap().trim().to_owned();
    // Git 索引可持有本机文件系统不能创建的路径；读取不得把它们转义、trim 或拆行。
    let special = " leading\ttab\nquote\"..txt ";
    let output = crate::process_command::background_command("git")
        .args(["-c", "core.protectNTFS=false", "update-index", "--add", "--cacheinfo", "100644", &blob, special])
        .current_dir(root).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_files',{repoPath:'.'})))()"#,
        &fixture.path().join("data"), Some(root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(result["success"], true, "{result}");
    assert!(result["data"].as_array().unwrap().contains(&json!(special)), "{result}");
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
}

#[test]
fn native_git_file_list_rejects_external_metadata() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    assert!(crate::process_command::background_command("git").args(["init", "--quiet"])
        .current_dir(&outside).status().unwrap().success());
    std::fs::write(outside.join("secret-path.txt"), "external").unwrap();
    assert!(crate::process_command::background_command("git").args(["add", "secret-path.txt"])
        .current_dir(&outside).status().unwrap().success());
    let index = std::fs::read(outside.join(".git/index")).unwrap();
    std::fs::write(root.join(".git"), format!("gitdir: {}\n", outside.join(".git").to_string_lossy().replace('\\', "/"))).unwrap();
    let result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_files',{repoPath:'.'})))()"#,
        &fixture.path().join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(result["success"], false, "{result}");
    assert!(!result.to_string().contains("secret-path.txt"));
    assert_eq!(index, std::fs::read(outside.join(".git/index")).unwrap());
}

#[test]
fn native_git_file_list_ignores_inherited_repository_environment() {
    const FIXTURE: &str = "CODEGHOST_GIT_LIST_ENV_FIXTURE";
    if let Some(base) = std::env::var_os(FIXTURE) {
        let base = std::path::PathBuf::from(base);
        let root = base.join("workspace");
        let result = tauri::async_runtime::block_on(evaluate_scoped(
            r#"(async()=>JSON.stringify(await invoke('git_list_files',{repoPath:'.'})))()"#,
            &base.join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"], true, "{result}");
        assert_eq!(result["data"], json!(["local.txt"]), "{result}");
        return;
    }
    let fixture = tempfile::tempdir().unwrap();
    for (dir, file) in [("workspace", "local.txt"), ("outside", "external.txt")] {
        let root = fixture.path().join(dir);
        std::fs::create_dir(&root).unwrap();
        assert!(crate::process_command::background_command("git").args(["init", "--quiet"])
            .current_dir(&root).status().unwrap().success());
        std::fs::write(root.join(file), "original").unwrap();
        assert!(crate::process_command::background_command("git").args(["add", file])
            .current_dir(&root).status().unwrap().success());
    }
    let outside = fixture.path().join("outside");
    let index = std::fs::read(outside.join(".git/index")).unwrap();
    let output = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::session_tests::native_git_file_list_ignores_inherited_repository_environment", "--nocapture"])
        .env(FIXTURE, fixture.path())
        .env("GIT_DIR", outside.join(".git"))
        .env("GIT_WORK_TREE", &outside)
        .env("GIT_INDEX_FILE", outside.join(".git/index"))
        .output().unwrap();
    assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    assert_eq!(index, std::fs::read(outside.join(".git/index")).unwrap());
}

#[test]
fn native_agent_returns_git_file_names_and_omission_summary_to_model() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    assert!(crate::process_command::background_command("git").args(["init", "--quiet"])
        .current_dir(&root).status().unwrap().success());
    for name in ["a..txt", "中文 空格.txt", " leading.txt"] { std::fs::write(root.join(name), "original").unwrap(); }
    assert!(crate::process_command::background_command("git").args(["add", "a..txt"])
        .current_dir(&root).status().unwrap().success());
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1",
        r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"列出当前仓库文件，并说明是否省略","workspace":root.to_string_lossy(),
        "allowWrite":false,"outputFormat":"json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        let requests=0,schema=false,readOnly=false,received='';
        globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const body=JSON.parse(init.body);
            if(requests===1){{
                schema=(body.tools||[]).some(tool=>tool.function?.name==='git_list_files'&&tool.function.parameters.properties.limit.type==='integer');
                readOnly=!(body.tools||[]).some(tool=>['git_init','git_stage_file','write_file','exec_command'].includes(tool.function?.name));
            }}
            if(requests===2)received=body.messages.filter(message=>message.role==='tool'&&message.tool_call_id==='file-list')
                .map(message=>String(message.content)).join('\n');
            const delta=requests===1?{{tool_calls:[{{index:0,id:'file-list',type:'function',function:{{
                name:'git_list_files',arguments:JSON.stringify({{repo_path:'.',limit:2}})}}}}]}}:{{content:'文件清单有省略，尚未读取全部文件'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',
                {{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,schema,readOnly,received,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_scoped(&source, &data, Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["requests"], 2, "{result}");
    for key in ["schema", "readOnly"] { assert_eq!(result[key], true, "{result}"); }
    let received = result["received"].as_str().unwrap();
    for fragment in ["\"total_count\":3", "\"returned_count\":2", "\"omitted_count\":1", "\"truncated\":true",
        "中文 空格.txt", " leading.txt", "不代表磁盘全部文件"] {
        assert!(received.contains(fragment), "{fragment}: {result}");
    }
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    for name in ["a..txt", "中文 空格.txt", " leading.txt"] { assert_eq!(std::fs::read_to_string(root.join(name)).unwrap(), "original"); }
}

#[test]
fn native_git_init_requires_host_authority_and_checks_arguments_and_workspace() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let child = root.join("child");
    let outside = fixture.path().join("outside");
    std::fs::create_dir_all(&child).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(root.join("sample.txt"), "keep original\n").unwrap();
    std::fs::write(child.join(".git"), "gitdir: unchanged\n").unwrap();
    let data = fixture.path().join("data");
    let denied_source = r#"(async()=>{
        let denied='';
        try{await invoke('git_init',{repoPath:'.',allowWrite:true});}catch(error){denied=String(error);}
        return JSON.stringify({denied});
    })()"#;
    let denied = tauri::async_runtime::block_on(evaluate_authorized(denied_source, &data, Some(&root), false,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert!(denied["denied"].as_str().unwrap().contains("未授权创建 Git 仓库"), "{denied}");
    assert!(!root.join(".git").exists());
    let unscoped = tauri::async_runtime::block_on(evaluate_authorized(denied_source, &data, None, true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert!(unscoped["denied"].as_str().unwrap().contains("未授权任务工作区"), "{unscoped}");
    let source = format!(r#"(async()=>{{
        let invalidRepo=false,invalidRoot=false;
        try{{await invoke('git_init',{{repoPath:42}});}}catch{{invalidRepo=true;}}
        try{{await invoke('git_init',{{repoPath:'.',workspacePath:42}});}}catch{{invalidRoot=true;}}
        const escape=await invoke('git_init',{{repoPath:'../outside'}});
        const unauthorized=await invoke('git_init',{{repoPath:'.',workspacePath:{outside}}});
        const missing=await invoke('git_init',{{repoPath:'missing'}});
        const file=await invoke('git_init',{{repoPath:'sample.txt'}});
        const worktree=await invoke('git_init',{{repoPath:'child'}});
        const created=await invoke('git_init',{{repoPath:'.'}});
        const duplicate=await invoke('git_init',{{repoPath:'.'}});
        return JSON.stringify({{invalidRepo,invalidRoot,escape,unauthorized,missing,file,worktree,created,duplicate}});
    }})()"#, outside=json!(outside.to_string_lossy()));
    let result = tauri::async_runtime::block_on(evaluate_authorized(&source, &data, Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    for key in ["invalidRepo", "invalidRoot"] { assert_eq!(result[key], true, "{result}"); }
    for key in ["escape", "unauthorized", "missing", "file", "worktree", "duplicate"] {
        assert_eq!(result[key]["success"], false, "{key}: {result}");
    }
    assert_eq!(result["created"]["success"], true, "{result}");
    assert!(root.join(".git/HEAD").is_file());
    assert!(!root.join(".git/index").exists());
    assert!(!outside.join(".git").exists());
    assert!(!root.join("missing").exists());
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "keep original\n");
    assert_eq!(std::fs::read_to_string(child.join(".git")).unwrap(), "gitdir: unchanged\n");
}

#[test]
fn native_git_init_rejects_link_escape_and_linked_metadata() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    for link in [root.join("escape"), root.join(".git")] {
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        {
            let output = crate::process_command::background_command("cmd")
                .args(["/C", "mklink", "/J"]).arg(&link).arg(&outside).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        }
        assert_eq!(link.canonicalize().unwrap(), outside.canonicalize().unwrap());
    }
    let source = r#"(async()=>{
        const escape=await invoke('git_init',{repoPath:'escape'});
        const metadata=await invoke('git_init',{repoPath:'.'});
        return JSON.stringify({escape,metadata});
    })()"#;
    let result = tauri::async_runtime::block_on(evaluate_authorized(source, &fixture.path().join("data"), Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(result["escape"]["success"], false, "{result}");
    assert_eq!(result["metadata"]["success"], false, "{result}");
    assert!(!outside.join("HEAD").exists() && !outside.join(".git").exists());
    #[cfg(windows)]
    for link in [root.join("escape"), root.join(".git")] { std::fs::remove_dir(link).unwrap(); }
    #[cfg(unix)]
    for link in [root.join("escape"), root.join(".git")] { std::fs::remove_file(link).unwrap(); }
}

#[test]
fn native_git_init_ignores_inherited_repository_environment() {
    const FIXTURE: &str = "CODEGHOST_GIT_INIT_ENV_FIXTURE";
    if let Some(base) = std::env::var_os(FIXTURE) {
        let base = std::path::PathBuf::from(base);
        let root = base.join("workspace");
        let outside = base.join("outside");
        std::fs::create_dir(&root).unwrap();
        let source = r#"(async()=>JSON.stringify(await invoke('git_init',{repoPath:'.'})))()"#;
        let result = tauri::async_runtime::block_on(evaluate_authorized(source, &base.join("data"), Some(&root), true,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"], true, "{result}");
        assert!(root.join(".git/HEAD").is_file());
        assert!(!root.join(".git/index").exists());
        assert!(!root.join(".git/hooks").exists());
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        let config = std::fs::read_to_string(root.join(".git/config")).unwrap();
        assert!(!config.contains("worktree"), "{config}");
        return;
    }
    // 独立进程注入环境，避免修改测试进程的全局环境并污染并发回归。
    let fixture = tempfile::tempdir().unwrap();
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    let output = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::session_tests::native_git_init_ignores_inherited_repository_environment", "--nocapture"])
        .env(FIXTURE, fixture.path())
        .env("GIT_DIR", outside.join("metadata"))
        .env("GIT_WORK_TREE", &outside)
        .env("GIT_COMMON_DIR", outside.join("common"))
        .env("GIT_OBJECT_DIRECTORY", outside.join("objects"))
        .env("GIT_INDEX_FILE", outside.join("index"))
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "core.bare")
        .env("GIT_CONFIG_VALUE_0", "true")
        .env("GIT_TEMPLATE_DIR", &outside)
        .output().unwrap();
    assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    assert_eq!(std::fs::read_dir(outside).unwrap().count(), 0);
}

#[test]
fn native_agent_initializes_git_and_returns_result_to_model() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("sample.txt"), "remain untracked\n").unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1",
        r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"初始化当前工作区的 Git 仓库，不暂存或提交文件","workspace":root.to_string_lossy(),
        "allowWrite":true,"outputFormat":"json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        let requests=0,initSchema=false,gitCalls=0,received='';
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('fixture');
            if(command==='git_init')gitCalls++;
            return original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const body=JSON.parse(init.body);
            if(requests===1)initSchema=(body.tools||[]).some(tool=>tool.function?.name==='git_init');
            if(requests===2)received=body.messages.filter(message=>message.role==='tool'&&message.tool_call_id==='init-repo')
                .map(message=>String(message.content)).join('\n');
            const delta=requests===1?{{tool_calls:[{{index:0,id:'init-repo',type:'function',function:{{
                name:'git_init',arguments:JSON.stringify({{repo_path:'.'}})}}}}]}}:{{content:'已初始化仓库'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',
                {{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,initSchema,gitCalls,received,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_authorized(&source, &data, Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["requests"], 2, "{result}");
    assert_eq!(result["gitCalls"], 1, "{result}");
    assert_eq!(result["initSchema"], true, "{result}");
    assert!(result["received"].as_str().unwrap().contains("Repository initialized"), "{result}");
    assert!(root.join(".git/HEAD").is_file());
    assert!(!root.join(".git/index").exists());
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "remain untracked\n");
}

#[test]
fn native_agent_returns_only_staged_git_diff_to_model_without_writes() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    assert!(crate::process_command::background_command("git").args(["init", "--quiet"])
        .current_dir(&root).status().unwrap().success());
    std::fs::write(root.join("sample.txt"), "staged-only\n").unwrap();
    assert!(crate::process_command::background_command("git").args(["add", "sample.txt"])
        .current_dir(&root).status().unwrap().success());
    std::fs::write(root.join("sample.txt"), "unstaged-only\n").unwrap();
    std::fs::write(root.join("new.txt"), "untracked-only\n").unwrap();
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1",
        r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"只检查暂存区差异","workspace":root.to_string_lossy(),
        "allowWrite":false,"outputFormat":"json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        let requests=0,stagedSchema=false,readOnly=false,gitCalls=0,received='';
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('fixture');
            if(command==='git_diff')gitCalls++;
            return original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const body=JSON.parse(init.body);
            if(requests===1){{
                const schema=(body.tools||[]).find(tool=>tool.function?.name==='git_diff');
                stagedSchema=schema?.function?.parameters?.properties?.staged?.type==='boolean';
                readOnly=!(body.tools||[]).some(tool=>['git_stage_file','write_file','exec_command','delete_file'].includes(tool.function?.name));
            }}
            if(requests===2)received=body.messages.filter(message=>message.role==='tool'&&message.tool_call_id==='staged-diff')
                .map(message=>String(message.content)).join('\n');
            const delta=requests===1?{{tool_calls:[{{index:0,id:'staged-diff',type:'function',function:{{
                name:'git_diff',arguments:JSON.stringify({{repo_path:'.',staged:true}})}}}}]}}:{{content:'暂存区检查完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',
                {{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,stagedSchema,readOnly,gitCalls,received,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_authorized(&source, &data, Some(&root), false,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["requests"], 2, "{result}");
    assert_eq!(result["gitCalls"], 1, "{result}");
    for key in ["stagedSchema", "readOnly"] { assert_eq!(result[key], true, "{result}"); }
    let received = result["received"].as_str().unwrap();
    assert!(received.contains("+staged-only"), "{result}");
    assert!(!received.contains("unstaged-only") && !received.contains("untracked-only"), "{result}");
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "unstaged-only\n");
    assert_eq!(std::fs::read_to_string(root.join("new.txt")).unwrap(), "untracked-only\n");
}

#[test]
fn native_agent_dispatches_read_only_child_and_receives_its_result() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace"); std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("sample.txt"), "子任务真实读取内容").unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"分发一个只读任务检查 sample.txt","workspace":root.to_string_lossy(),"allowWrite":true,"outputFormat":"json","maxRounds":6}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
        let requests=0,read=false,returned=false,childReadOnly=false;
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const body=JSON.parse(init.body);
            if(requests===2)childReadOnly=!(body.tools||[]).some(tool=>['write_file','exec_command','delete_file'].includes(tool.function?.name));
            if(requests===3)read=body.messages.some(message=>message.role==='tool'&&String(message.content).includes('子任务真实读取内容'));
            if(requests===4)returned=body.messages.some(message=>message.role==='tool'&&String(message.content).includes('子检查完成'));
            const name=requests===1?'dispatch_subagents':'read_file';
            const args=requests===1?{{tasks:[{{id:'reader',title:'只读检查',instruction:'读取 sample.txt 并汇报'}}]}}:{{path:'sample.txt'}};
            const delta=requests<=2?{{tool_calls:[{{index:0,id:'dispatch-'+requests,type:'function',function:{{name,arguments:JSON.stringify(args)}}}}]}}:{{content:requests===3?'子检查完成':'主任务完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests<=2?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,read,returned,childReadOnly,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_authorized(&source, &data, Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["requests"], 4, "{result}");
    for key in ["read", "returned", "childReadOnly"] { assert_eq!(result[key], true, "{result}"); }
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "子任务真实读取内容");
}

#[test]
fn native_tool_output_pages_are_shared_and_cannot_overwrite() {
    let fixture = tempfile::tempdir().unwrap();
    let source = r#"(async()=>{
        const id=crypto.randomUUID(), content='中'.repeat(12000)+'🚲尾';
        await invoke('persist_tool_output',{id,content});
        const first=await invoke('read_tool_output',{id});
        const last=await invoke('read_tool_output',{id,offset:first.next_offset});
        let duplicate=false,invalid=false,escape=false;
        try{await invoke('persist_tool_output',{id,content:'覆盖'});}catch{duplicate=true;}
        try{await invoke('read_tool_output',{id,offset:-1});}catch{invalid=true;}
        try{await invoke('read_tool_output',{id:'../outside'});}catch{escape=true;}
        return JSON.stringify({id,first,last,duplicate,invalid,escape});
    })()"#;
    let result = tauri::async_runtime::block_on(evaluate_scoped(source, fixture.path(), None,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(result["first"]["next_offset"], 12000);
    assert_eq!(result["last"]["text"], "🚲尾");
    assert_eq!(result["last"]["total_chars"], 12002);
    for key in ["duplicate", "invalid", "escape"] { assert_eq!(result[key], true); }
    let stored = std::fs::read_to_string(fixture.path().join("tool-outputs").join(format!("{}.json", result["id"].as_str().unwrap()))).unwrap();
    assert_eq!(stored, format!("{}🚲尾", "中".repeat(12000)));
}

#[test]
fn native_agent_executes_batch_and_returns_committed_result_to_model() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace"); std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.txt"), "原甲").unwrap();
    std::fs::write(root.join("b.txt"), "原乙").unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"批量修改两个文本文件","workspace":root.to_string_lossy(),"allowWrite":true,"outputFormat":"json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        let requests=0,received=false,changed=false,verificationRequested=false,batchWrites=0;
        globalThis.invoke=(command,args)=>{{
            if(command==='refactor_operation'&&args?.request?.operation==='batch_replace')batchWrites++;
            return command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;
            if(requests===3)verificationRequested=init.body.includes('<verification_required>');
            if(requests===2){{
                const messages=JSON.parse(init.body).messages;
                received=messages.some(message=>message.role==='tool'&&String(message.content).includes('committed'));
                const a=await original('read_file',{{path:'a.txt'}}), b=await original('read_file',{{path:'b.txt'}});
                changed=a.data==='新甲'&&b.data==='新乙';
            }}
            const delta=requests===1?{{tool_calls:[{{index:0,id:'batch-tool',type:'function',function:{{name:'batch_replace',arguments:JSON.stringify({{label:'两文件替换',edits:[
                {{path:'a.txt',old_text:'原甲',new_text:'新甲'}},{{path:'b.txt',old_text:'原乙',new_text:'新乙'}}]}})}}}}]}}:{{content:'批量修改完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,received,changed,verificationRequested,batchWrites,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_authorized(&source, &data, Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["requests"], 3, "{result}");
    assert_eq!(result["verificationRequested"], true, "{result}");
    assert_eq!(result["batchWrites"], 1, "{result}");
    assert_eq!(result["result"]["exitCode"], 1, "{result}");
    assert_eq!(result["result"]["payload"]["completion"]["reason"], "改动尚未验证", "{result}");
    assert_eq!(result["received"], true, "{result}");
    assert_eq!(result["changed"], true, "{result}");
    assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap(), "新甲");
    assert_eq!(std::fs::read_to_string(root.join("b.txt")).unwrap(), "新乙");
}

#[test]
fn native_rename_bridge_requires_syntactic_confirmation() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace"); std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.ts"), "export const original = 1;\n").unwrap();
    let source = format!(r#"(async()=>{{
        let serial=0;
        const call=request=>invoke('refactor_operation',{{workspacePath:{root},operationId:'rename-'+(++serial),request}});
        const request={{old_name:'original',new_name:'renamed',fallback_reason:'未配置 LSP'}};
        const preview=await call({{operation:'rename_preview',request}});
        const targets=await call({{operation:'rename_targets',preview_id:preview.id}});
        let denied=false;
        try{{await call({{operation:'apply_rename',preview_id:preview.id,request}});}}catch{{denied=true;}}
        const before=await invoke('read_file',{{path:'a.ts'}});
        const result=await call({{operation:'apply_rename',preview_id:preview.id,request,allow_syntactic:true}});
        return JSON.stringify({{denied,before,targets,result}});
    }})()"#, root=json!(root.to_string_lossy()));
    let result = tauri::async_runtime::block_on(evaluate_authorized(&source, &fixture.path().join("data"), Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["denied"], true);
    assert_eq!(result["before"]["data"], "export const original = 1;\n");
    assert_eq!(result["targets"], json!(["a.ts"]));
    assert_eq!(result["result"]["status"], "committed");
    assert_eq!(std::fs::read_to_string(root.join("a.ts")).unwrap(), "export const renamed = 1;\n");
}

#[test]
fn native_refactor_bridge_enforces_write_scope_and_shared_transaction() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace"); std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("sample.txt"), "原内容").unwrap();
    let data = fixture.path().join("data");
    let args = json!({"workspacePath":root.to_string_lossy(),"operationId":"batch-fixture","request":{
        "operation":"batch_replace","label":"原生替换","edits":[{"path":"sample.txt","old_text":"原内容","new_text":"更新内容"}]}});
    let source = format!("(async()=>JSON.stringify(await invoke('refactor_operation',{})))()", args);
    let run = |source: &str, allow| tauri::async_runtime::block_on(evaluate_authorized(source, &data, Some(&root), allow,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10)));
    assert!(run(&source, false).is_err());
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "原内容");
    let cancelled = format!(r#"(async()=>{{await invoke('cancel_refactor',{{workspacePath:{root},operationId:'batch-fixture'}});
        try{{await invoke('refactor_operation',{args});return 'false';}}catch{{return 'true';}}}})()"#,root=json!(root.to_string_lossy()));
    assert_eq!(run(&cancelled, true).unwrap(), true);
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "原内容");
    let mut outside = args.clone(); outside["workspacePath"] = json!(fixture.path().to_string_lossy());
    assert!(run(&format!("(async()=>JSON.stringify(await invoke('refactor_operation',{})))()", outside), true).is_err());
    let result = run(&source, true).unwrap();
    assert_eq!(result["status"], "committed", "{result}");
    assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(), "更新内容");
}

#[test]
fn native_web_fetch_preserves_address_guards_and_early_cancellation() {
    let fixture = tempfile::tempdir().unwrap();
    let source = r#"(async()=>{
        const rejected=[];
        for(const [index,url] of ['http://example.com','https://127.0.0.1','https://localhost','https://user:password@example.com'].entries()) {
            try { await invoke('web_fetch',{url,requestId:'denied-'+index}); }
            catch(error) { rejected.push(String(error)); }
        }
        await invoke('cancel_command',{commandId:'early-web'});
        let cancelled='';
        try { await invoke('web_fetch',{url:'https://example.com',requestId:'early-web'}); }
        catch(error) { cancelled=String(error); }
        let invalid=false;
        try { await invoke('web_fetch',{url:'https://example.com',requestId:12}); }
        catch { invalid=true; }
        return JSON.stringify({rejected,cancelled,invalid});
    })()"#;
    let result = tauri::async_runtime::block_on(evaluate_scoped(source, fixture.path(), None,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(result["rejected"].as_array().unwrap().len(), 4);
    assert!(result["rejected"].as_array().unwrap().iter().all(|error| !error.as_str().unwrap().contains("password")));
    assert!(result["cancelled"].as_str().unwrap().contains("cancelled"), "{result}");
    assert_eq!(result["invalid"], true);
}

#[cfg(windows)]
#[test]
fn native_command_probe_finds_system_command_and_rejects_missing() {
    let fixture=tempfile::tempdir().unwrap();
    let source=r#"(async()=>JSON.stringify({
        present:await invoke('command_exists',{cmd:'where.exe'}),
        absent:await invoke('command_exists',{cmd:'codeghost_nonexistent_fixture_76294.exe'})
    }))()"#;
    let result=tauri::async_runtime::block_on(evaluate_scoped(source,fixture.path(),None,Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert_eq!(result["present"],true);
    assert_eq!(result["absent"],false);
}

#[test]
fn native_check_discovery_does_not_execute_project_scripts() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("package.json"),r#"{"scripts":{"test":"node -e \"require('fs').writeFileSync('executed','bad')\""}}"#).unwrap();
    let source=format!(r#"(async()=>{{
        const checks=await invoke('discover_project_checks',{{changedFiles:[]}});
        const report=await invoke('discover_project_check_report',{{changedFiles:[]}});
        let reportDenied=false;try{{await invoke('discover_project_check_report',{{workspacePath:{outside}}});}}catch{{reportDenied=true;}}
        let reportInvalid=false;try{{await invoke('discover_project_check_report',{{changedFiles:[1]}});}}catch{{reportInvalid=true;}}
        const unsafe=await invoke('command_exists',{{cmd:'node & echo unsafe'}});
        let denied=false;try{{await invoke('discover_project_checks',{{workspacePath:{outside}}});}}catch{{denied=true;}}
        let invalid=false;try{{await invoke('discover_project_checks',{{changedFiles:[1]}});}}catch{{invalid=true;}}
        return JSON.stringify({{checks,report,reportDenied,reportInvalid,unsafe,denied,invalid}});
    }})()"#,outside=json!(fixture.path().to_string_lossy()));
    let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&fixture.path().join("data"),Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert!(result["checks"].as_array().unwrap().iter().any(|item|item["cmd"]=="npm"));
    assert_eq!(result["report"]["checks"],result["checks"]);
    assert!(result["report"]["unavailable"].is_array());
    assert_eq!(result["reportDenied"],true);assert_eq!(result["reportInvalid"],true);
    assert_eq!(result["unsafe"],false);
    assert_eq!(result["denied"],true);assert_eq!(result["invalid"],true);
    assert!(!root.join("executed").exists());
}

#[test]
fn native_scoped_rules_defer_write_until_model_receives_them() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/AGENTS.md"),"子目录唯一规则：保持中文说明").unwrap();
    std::fs::write(root.join("src/result.txt"),"原内容").unwrap();
    let data=fixture.path().join("data");
    let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request=json!({"prompt":"修改 src/result.txt","workspace":root.to_string_lossy(),"allowWrite":true,"outputFormat":"json","maxRounds":4}).to_string();
    let source=format!(r#"(async()=>{{
        const original=invoke;let requests=0,deferred=false,rules=false,verificationRequested=false,writes=0;
        globalThis.invoke=(command,args)=>{{
            if(command==='write_file')writes++;
            return command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;
            if(requests===4)verificationRequested=init.body.includes('<verification_required>');
            if(requests===2){{
                const file=await original('read_file',{{path:'src/result.txt'}});
                deferred=file.data==='原内容';
                rules=init.body.includes('子目录唯一规则：保持中文说明');
            }}
            const delta=requests<=2?{{tool_calls:[{{index:0,id:'write-'+requests,type:'function',function:{{name:'write_file',arguments:JSON.stringify({{path:'src/result.txt',content:'更新内容'}})}}}}]}}:{{content:'修改完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests<=2?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{result,requests,deferred,rules,verificationRequested,writes}});
    }})()"#,request=json!(request));
    let result=tauri::async_runtime::block_on(evaluate_authorized(&source,&data,Some(&root),true,Arc::new(AtomicBool::new(false)),Duration::from_secs(10))).unwrap();
    assert_eq!(result["deferred"],true,"{result}");assert_eq!(result["rules"],true,"{result}");
    assert_eq!(result["requests"],4,"{result}");
    assert_eq!(result["verificationRequested"],true,"{result}");
    assert_eq!(result["writes"],1,"{result}");
    assert_eq!(result["result"]["exitCode"],1,"{result}");
    assert_eq!(result["result"]["payload"]["completion"]["reason"],"改动尚未验证","{result}");
    assert_eq!(std::fs::read_to_string(root.join("src/result.txt")).unwrap(),"更新内容");
}

#[test]
fn native_project_rules_toggle_and_read_failure_precede_model() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    let data=fixture.path().join("data");
    let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    for (enabled,bad,expected) in [(false,false,0),(true,false,0),(true,true,6),(false,true,0)] {
        store.set("codeghost.agent-settings.v1",&json!({"projectRulesEnabled":enabled}).to_string()).unwrap();
        std::fs::write(root.join("AGENTS.md"),if bad {vec![255,254,255]}else{"唯一项目规则标记".as_bytes().to_vec()}).unwrap();
        let request=json!({"prompt":"验证规则","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
        let source=format!(r#"(async()=>{{
            const original=invoke;globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
            let requests=0,rules=false;
            globalThis.fetch=async(url,init)=>{{requests++;rules=init.body.includes('唯一项目规则标记');
                return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'已响应'}},finish_reason:'stop'}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});}};
            const result=await CodeGhostCore.runNativeHeadless({request});
            return JSON.stringify({{result,requests,rules}});
        }})()"#,request=json!(request));
        let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(result["result"]["exitCode"],expected,"{result}");
        assert_eq!(result["requests"],if enabled&&bad {0}else{1});
        assert_eq!(result["rules"],enabled&&!bad);
    }
}

#[cfg(windows)]
#[test]
fn native_skills_reject_external_directory_links() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");
    let skills=root.join(".codeghost/skills");
    let external=fixture.path().join("external");
    std::fs::create_dir_all(skills.join("local")).unwrap();
    std::fs::create_dir_all(&external).unwrap();
    std::fs::write(external.join("SKILL.md"),"外部内容不得读取").unwrap();
    std::fs::write(external.join("secret.md"),"外部资源不得读取").unwrap();
    std::fs::write(skills.join("local/SKILL.md"),"本地技能").unwrap();
    // 目录联接不需要符号链接特权；路径经环境变量传入，不拼接 PowerShell 源码。
    for link in [skills.join("escape"),skills.join("local/references")] {
        use std::os::windows::process::CommandExt;
        let output=std::process::Command::new("powershell.exe")
            .args(["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:CODEGHOST_TEST_LINK -Target $env:CODEGHOST_TEST_TARGET | Out-Null"])
            .env("CODEGHOST_TEST_LINK",&link).env("CODEGHOST_TEST_TARGET",&external)
            .creation_flags(0x08000000).output().unwrap();
        assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
    }
    let source=r#"(async()=>{
        const skills=await invoke('list_project_skills',{});
        const denied=[];
        for(const [command,args] of [
            ['read_project_skill',{name:'escape'}],
            ['read_skill_resource',{name:'escape',resource:'secret.md'}],
            ['read_skill_resource',{name:'local',resource:'references/secret.md'}]
        ]){try{await invoke(command,args);denied.push(false);}catch{denied.push(true);}}
        return JSON.stringify({skills,denied});
    })()"#;
    let result=tauri::async_runtime::block_on(evaluate_scoped(source,&fixture.path().join("data"),Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert_eq!(result["skills"].as_array().unwrap().len(),1);
    assert_eq!(result["skills"][0]["name"],"local");
    assert!(result["denied"].as_array().unwrap().iter().all(|value|value==true));
    assert_eq!(std::fs::read_to_string(external.join("secret.md")).unwrap(),"外部资源不得读取");
}

#[test]
fn native_skills_read_shared_files_and_reject_traversal() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");
    let skill=root.join(".codeghost/skills/demo");
    std::fs::create_dir_all(skill.join("references")).unwrap();
    std::fs::write(skill.join("SKILL.md"),"---\ndescription: 演示技能\n---\n技能正文").unwrap();
    std::fs::write(skill.join("references/guide.md"),"参考内容").unwrap();
    let source=format!(r#"(async()=>{{
        const skills=await invoke('list_project_skills',{{}});
        const body=await invoke('read_project_skill',{{name:'demo'}});
        const resource=await invoke('read_skill_resource',{{name:'demo',resource:'references/guide.md'}});
        const denied=[];
        for(const [command,args] of [
            ['read_project_skill',{{name:'../demo'}}],
            ['read_skill_resource',{{name:'demo',resource:'../SKILL.md'}}],
            ['read_skill_resource',{{name:'demo',resource:'..\\SKILL.md'}}],
            ['list_project_skills',{{workspacePath:{outside}}}]
        ]){{try{{await invoke(command,args);denied.push(false);}}catch{{denied.push(true);}}}}
        return JSON.stringify({{skills,body,resource,denied}});
    }})()"#,outside=json!(fixture.path().to_string_lossy()));
    let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&fixture.path().join("data"),Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert_eq!(result["skills"].as_array().unwrap().len(),1);
    assert_eq!(result["skills"][0]["name"],"demo");
    assert!(result["body"].as_str().unwrap().contains("技能正文"));
    assert_eq!(result["resource"],"参考内容");
    assert!(result["denied"].as_array().unwrap().iter().all(|value|value==true));
}

#[test]
fn native_compact_preserves_recent_and_refuses_conflicting_save() {
    let fixture=tempfile::tempdir().unwrap();let data=fixture.path().join("data");
    let workspace=fixture.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
    let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let messages:Vec<Value>=(0..8).map(|index|json!({"t":if index%2==0{"user"}else{"text"},"text":format!("历史{index}")})).collect();
    let initial=json!({"work":[{"id":"fixture-session","workspacePath":workspace.to_string_lossy(),"messages":messages,"files":[],"turnCount":4}],"code":[]});
    for mode in ["success","conflict","empty","cancel"] {
        store.set("codeghost.sessions",&initial.to_string()).unwrap();
        let request=json!({"prompt":"/compact 保留决策","workspace":workspace.to_string_lossy(),"allowWrite":false});
        let source=format!(r#"(async()=>{{
            const original=invoke;globalThis.invoke=(cmd,args)=>cmd==='get_api_key'?Promise.resolve('fixture-only'):original(cmd,args);
            const controller=new AbortController();let requests=0;
            globalThis.fetch=async(url,init)=>{{
                requests++;
                if(!init.body.includes('保留决策')||!init.body.includes('历史0'))throw new Error('摘要缺少来源');
                if({mode}==='conflict'){{
                    const raw=await invoke('persistent_kv_get',{{key:'codeghost.sessions'}});
                    const saved=JSON.parse(raw);saved.work[0].messages.push({{t:'user',text:'并发新内容'}});
                    await invoke('persistent_kv_set',{{key:'codeghost.sessions',value:JSON.stringify(saved)}});
                }}
                if({mode}==='cancel')controller.abort(new DOMException('用户中断','AbortError'));
                return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:{mode}==='empty'?'':'摘要：已确认决策'}},finish_reason:'stop'}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
            }};
            const result=await CodeGhostCore.runNativeHeadless({request},{{sessionId:'fixture-session',slashCommands:true,signal:controller.signal}});
            return JSON.stringify({{result,requests}});
        }})()"#,mode=json!(mode),request=json!(request.to_string()));
        let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(result["requests"],1,"{mode}: {result}");
        let saved:Value=serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
        if mode=="success" {
            assert_eq!(result["result"]["exitCode"],0,"{result}");
            assert_eq!(saved["work"][0]["messages"].as_array().unwrap().len(),5);
            assert_eq!(saved["work"][0]["messages"][1],initial["work"][0]["messages"][4]);
            assert_eq!(saved["work"][0]["turnCount"],4);
        }else if mode=="conflict" {
            assert_ne!(result["result"]["exitCode"],0);
            assert_eq!(saved["work"][0]["messages"].as_array().unwrap().len(),9);
            assert_eq!(saved["work"][0]["messages"][8]["text"],"并发新内容");
        }else {
            assert_ne!(result["result"]["exitCode"],0);
            assert_eq!(saved,initial,"{mode}: 不得覆盖原始历史");
        }
    }
}

#[test]
fn native_delete_preserves_workspace_and_readonly_boundaries() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    let data=fixture.path().join("data");
    std::fs::write(root.join("inside.txt"),"inside").unwrap();
    std::fs::write(fixture.path().join("outside.txt"),"outside").unwrap();
    let run=|path:&str,allow| {
        let source=format!("(async()=>{{try{{const parameters={{path:{},allowWrite:true}};const fileTicket=await invoke('prepare_file_action',{{operation:'delete_file',parameters}});return JSON.stringify(await invoke('delete_file',{{...parameters,fileTicket}}));}}catch(error){{return JSON.stringify({{success:false,error:String(error)}});}}}})()",json!(path));
        tauri::async_runtime::block_on(evaluate_authorized(&source,&data,Some(&root),allow,Arc::new(AtomicBool::new(false)),Duration::from_secs(3))).unwrap()
    };
    assert_eq!(run("inside.txt",false)["success"],false);
    assert!(root.join("inside.txt").exists());
    assert_eq!(run("../outside.txt",true)["success"],false);
    assert!(fixture.path().join("outside.txt").exists());
    assert_eq!(run("inside.txt",true)["success"],true);
    assert!(!root.join("inside.txt").exists());
    assert_eq!(run(".",true)["success"],false);
    assert!(root.exists());
}

#[test]
fn interactive_approval_polling_handles_answers_and_cancel() {
    let fixture=tempfile::tempdir().unwrap();
    for (answer, expected) in [("y","approve"),("n","reject"),("a","approve-all")] {
        let queue=Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from([
            "invalid".to_string(), answer.to_string()
        ])));
        let input:InputPoll=Arc::new(move ||Ok(queue.lock().unwrap().pop_front()));
        let source=r#"(async()=>{
            let prompts=0;
            const decision=await CodeGhostCore.terminalApproval({tool:{name:'exec_command',arguments:{}},summary:'fixture',highRisk:true},
                {poll:__codeghostPollInput,signal:new AbortController().signal,prompt:()=>prompts++});
            return JSON.stringify({decision,prompts});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate_interactive(source,fixture.path(),None,false,false,
            Arc::new(AtomicBool::new(false)),Duration::from_secs(3),None,input)).unwrap();
        assert_eq!(result["decision"],expected);
        assert_eq!(result["prompts"],2);
    }
    let input:InputPoll=Arc::new(||Ok(None));
    let source=r#"(async()=>{
        const controller=new AbortController();let polls=0;
        setTimeout(()=>controller.abort(new DOMException('用户中断','AbortError')),40);
        try {await CodeGhostCore.terminalApproval({}, {poll:()=>{polls++;return __codeghostPollInput();},signal:controller.signal,prompt:()=>{}});}
        catch(error){const before=polls;await new Promise(resolve=>setTimeout(resolve,60));return JSON.stringify({aborted:error.name==='AbortError',stopped:before===polls});}
        return JSON.stringify({aborted:false});
    })()"#;
    let result=tauri::async_runtime::block_on(evaluate_interactive(source,fixture.path(),None,false,false,
        Arc::new(AtomicBool::new(false)),Duration::from_secs(3),None,input)).unwrap();
    assert_eq!(result["aborted"],true);
    assert_eq!(result["stopped"],true);
}

#[test]
fn native_edit_and_mkdir_preserve_shared_guards() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    let data=fixture.path().join("data");
    std::fs::write(root.join("edit.txt"),"中文 中文").unwrap();
    let run=|command:&str,args:Value,allow| {
        let source=format!("(async()=>{{try{{const operation={},parameters={};const fileTicket=await invoke('prepare_file_action',{{operation,parameters}});return JSON.stringify(await invoke(operation,{{...parameters,fileTicket}}));}}catch(error){{return JSON.stringify({{success:false,error:String(error)}});}}}})()",json!(command),args);
        tauri::async_runtime::block_on(evaluate_authorized(&source,&data,Some(&root),allow,Arc::new(AtomicBool::new(false)),Duration::from_secs(3))).unwrap()
    };
    let edit=json!({"path":"edit.txt","oldText":"中文","newText":"更新","allowWrite":true});
    assert_eq!(run("replace_text",edit.clone(),false)["success"],false);
    assert_eq!(run("replace_text",edit.clone(),true)["success"],false);
    assert_eq!(std::fs::read_to_string(root.join("edit.txt")).unwrap(),"中文 中文");
    let mut all=edit.clone();all["replaceAll"]=json!("true");
    assert_eq!(run("replace_text",all.clone(),true)["success"],false);
    all["replaceAll"]=json!(true);
    let result=run("replace_text",all,true);
    assert_eq!(result["success"],true);assert_eq!(result["data"],2);
    assert_eq!(std::fs::read_to_string(root.join("edit.txt")).unwrap(),"更新 更新");
    let mut outside=edit;outside["path"]=json!("../outside.txt");
    std::fs::write(fixture.path().join("outside.txt"),"中文").unwrap();
    assert_eq!(run("replace_text",outside,true)["success"],false);
    assert_eq!(std::fs::read_to_string(fixture.path().join("outside.txt")).unwrap(),"中文");
    assert_eq!(run("create_dir",json!({"path":"nested/deep","allowWrite":true}),false)["success"],false);
    assert!(!root.join("nested").exists());
    assert_eq!(run("create_dir",json!({"path":"../escape"}),true)["success"],false);
    assert!(!fixture.path().join("escape").exists());
    assert_eq!(run("create_dir",json!({"path":"nested/deep"}),true)["success"],true);
    assert!(root.join("nested/deep").is_dir());
}

#[test]
fn native_binary_write_preserves_policy_and_bytes() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    let data=fixture.path().join("data");
    let run=|args:Value,allow| {
        let source=format!("(async()=>{{try{{const parameters={};const fileTicket=await invoke('prepare_file_action',{{operation:'write_binary_file',parameters}});return JSON.stringify(await invoke('write_binary_file',{{...parameters,fileTicket}}));}}catch(error){{return JSON.stringify({{success:false,error:String(error)}});}}}})()",args);
        tauri::async_runtime::block_on(evaluate_authorized(&source,&data,Some(&root),allow,Arc::new(AtomicBool::new(false)),Duration::from_secs(3))).unwrap()
    };
    let args=json!({"path":"nested/asset.bin","contentBase64":"AP8AgA==","createOnly":true,"allowWrite":true});
    assert_eq!(run(args.clone(),false)["success"],false);
    assert!(!root.join("nested").exists());
    let result=run(args.clone(),true);
    assert_eq!(result["success"],true);assert_eq!(result["data"]["bytes"],4);
    assert_eq!(std::fs::read(root.join("nested/asset.bin")).unwrap(),[0,255,0,128]);
    let mut overwrite=args.clone();overwrite["contentBase64"]=json!("AA==");
    assert_eq!(run(overwrite.clone(),true)["success"],false);
    assert_eq!(std::fs::read(root.join("nested/asset.bin")).unwrap(),[0,255,0,128]);
    overwrite["createOnly"]=json!(false);
    assert_eq!(run(overwrite,true)["success"],true);
    assert_eq!(std::fs::read(root.join("nested/asset.bin")).unwrap(),[0]);
    for invalid in [json!({"path":"../outside.bin","contentBase64":"AA=="}),
        json!({"path":"bad.bin","contentBase64":"!!"}),
        json!({"path":"bad.bin","contentBase64":"AA==","createOnly":"true"})] {
        assert_eq!(run(invalid,true)["success"],false);
    }
    assert!(!fixture.path().join("outside.bin").exists());
    assert!(!root.join("bad.bin").exists());
}

#[test]
fn native_code_intelligence_uses_shared_index_and_workspace() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    let data=fixture.path().join("data");
    std::fs::write(root.join("main.rs"),"pub fn pelican_cycle() {}\npub fn ride() { pelican_cycle(); }\n").unwrap();
    let requests=json!([
        {"operation":"search_symbols","query":"pelican_cycle"},
        {"operation":"search_code","query":"pelican_cycle"},
        {"operation":"find_references","symbol":"pelican_cycle"},
        {"operation":"project_overview"},
        {"operation":"call_hierarchy","symbol":"pelican_cycle","direction":"incoming"}
    ]);
    let source=format!(r#"(async()=>{{
        const results=[];
        for(const request of {requests})results.push(await invoke('code_intelligence',{{request}}));
        let denied=false;try{{await invoke('code_intelligence',{{request:{{operation:'project_overview'}},workspacePath:{outside}}});}}catch{{denied=true;}}
        let invalid=false;try{{await invoke('code_intelligence',{{request:{{operation:'delete'}}}});}}catch{{invalid=true;}}
        return JSON.stringify({{results,denied,invalid}});
    }})()"#,outside=json!(fixture.path().to_string_lossy()));
    let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(10))).unwrap();
    for index in 0..3 { assert!(!result["results"][index]["items"].as_array().unwrap().is_empty(),"{result}"); }
    assert_eq!(result["denied"],true);assert_eq!(result["invalid"],true);
    assert_eq!(std::fs::read_to_string(root.join("main.rs")).unwrap(),"pub fn pelican_cycle() {}\npub fn ride() { pelican_cycle(); }\n");
}

#[test]
fn native_file_search_respects_ignores_and_authority() {
    let fixture=tempfile::tempdir().unwrap();
    let root=fixture.path().join("workspace");std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(root.join("generated")).unwrap();
    std::fs::write(root.join(".gitignore"),"generated/\n").unwrap();
    std::fs::write(root.join("visible.ts"),"").unwrap();
    std::fs::write(root.join("generated/hidden.ts"),"").unwrap();
    let source=format!(r#"(async()=>{{
        const args={{workspacePath:{root},query:'.ts',maxResults:10}};
        const items=await invoke('search_files',args);
        const empty=await invoke('search_files',{{...args,maxResults:0}});
        let denied=false;try{{await invoke('search_files',{{...args,workspacePath:{outside}}});}}catch{{denied=true;}}
        let invalid=false;try{{await invoke('search_files',{{...args,maxResults:-1}});}}catch{{invalid=true;}}
        return JSON.stringify({{items,empty,denied,invalid}});
    }})()"#,root=json!(root.to_string_lossy()),outside=json!(fixture.path().to_string_lossy()));
    let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&fixture.path().join("data"),Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert_eq!(result["items"].as_array().unwrap().len(),1);
    assert_eq!(result["items"][0]["file_name"],"visible.ts");
    assert!(result["empty"].as_array().unwrap().is_empty());
    assert_eq!(result["denied"],true);assert_eq!(result["invalid"],true);
}

#[test]
fn native_headless_rejects_pasted_credentials_before_initialization() {
    let fixture=tempfile::tempdir().unwrap();
    let workspace=fixture.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
    let data=fixture.path().join("data");
    let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let sessions=r#"{"work":[]}"#;
    store.set("codeghost.sessions",sessions).unwrap();
    let prompts=[
        "Paste config: Authorization: Bearer token0123456789+/~==",
        "/fixture Proxy-Authorization: Bearer proxyToken0123456789+/~==",
        "/fixture {\"token\":\"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmaXh0dXJlLXVzZXIiLCJleHAiOjE4OTM0NTYwMDB9.c3ludGhldGljLXNpZ25hdHVyZQ\"}",
    ];
    let jwt="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmaXh0dXJlLXVzZXIiLCJleHAiOjE4OTM0NTYwMDB9.c3ludGhldGljLXNpZ25hdHVyZQ";
    let requests=prompts.iter().map(|prompt| json!({"prompt":prompt,"workspace":workspace.to_string_lossy(),"allowWrite":false,"outputFormat":"json"})).collect::<Vec<_>>();
    let source=format!(r#"(async()=>{{
        const original=invoke;const commands=[];let requests=0;const events=[];const results=[];
        globalThis.invoke=(command,args)=>{{commands.push(command);return original(command,args);}};
        globalThis.fetch=async()=>{{requests++;throw new Error('credential guard allowed a model request');}};
        for(const request of {requests})results.push(await CodeGhostCore.runNativeHeadless(JSON.stringify(request),{{sessionId:'fixture-session',slashCommands:true,onEvent:event=>events.push(event)}}));
        return JSON.stringify({{results,commands,requests,events}});
    }})()"#,requests=json!(requests));
    let outcome=tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
    assert_eq!(outcome["results"].as_array().unwrap().len(),3);
    for result in outcome["results"].as_array().unwrap() {
        assert_eq!(result["success"],false,"{outcome}");
        assert_eq!(result["exitCode"],2,"{outcome}");
        assert_eq!(result["text"],"检测到消息中包含疑似凭据，请通过模型配置流程添加密钥；该消息不会发送给模型。");
    }
    assert_eq!(outcome["commands"],json!([]),"guard must run before storage initialization or session lookup");
    assert_eq!(outcome["requests"],0);
    assert_eq!(outcome["events"].as_array().unwrap().len(),3);
    assert!(outcome["events"].as_array().unwrap().iter().all(|event|event["type"]=="result"));
    assert!(!outcome.to_string().contains("token0123456789+/~=="),"result and events must not expose the Authorization credential");
    assert!(!outcome.to_string().contains("proxyToken0123456789+/~=="),"result and events must not expose the Proxy-Authorization credential");
    assert!(!outcome.to_string().contains(jwt),"result and events must not expose the JWT credential");
    assert_eq!(store.get("codeghost.sessions").unwrap().as_deref(),Some(sessions));
}

#[test]
fn native_turn_resumes_desktop_session_across_quickjs_instances() {
    let fixture=tempfile::tempdir().unwrap();
    let workspace=fixture.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
    std::fs::write(workspace.join("AGENTS.md"),"项目规则标记：所有提交说明必须中文").unwrap();
    let data=fixture.path().join("data");
    let store=PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1",r#"{"commandsEnabled":true,"userCommands":[{"id":"fixture","name":"fixture","prompt":"中文模板：$ARGUMENTS","enabled":true}]}"#).unwrap();
    let run=|prompt:&str,session:Value| {
        let request=json!({"prompt":prompt,"workspace":workspace.to_string_lossy(),"allowWrite":false,"outputFormat":"json","maxRounds":1}).to_string();
        let source=format!(r#"(async()=>{{
            const original=invoke;globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
            let requests=0,history=false,expanded=false,rules=false;
            globalThis.fetch=async(url,init)=>{{
                requests++;history=init.body.includes('第一轮内容')&&init.body.includes('fixture reply');expanded=init.body.includes('中文模板：第二轮');
                rules=JSON.parse(init.body).messages.some(message=>message.role==='system'&&String(message.content).includes('项目规则标记：所有提交说明必须中文'));
                return new Response('data: '+JSON.stringify({{choices:[{{delta:{{content:'fixture reply'}},finish_reason:'stop'}}]}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
            }};
            const result=await CodeGhostCore.runNativeHeadless({request},{{sessionId:{session}??undefined,slashCommands:true}});
            return JSON.stringify({{result,requests,history,expanded,rules,commands:await CodeGhostCore.nativeChatCommands()}});
        }})()"#,request=json!(request));
        tauri::async_runtime::block_on(evaluate_scoped(&source,&data,Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap()
    };
    let first=run("第一轮内容",Value::Null);
    assert_eq!(first["result"]["exitCode"],0,"{first}");
    assert_eq!(first["rules"],true);
    let id=first["result"]["payload"]["session"]["id"].clone();
    let second=run("/fixture 第二轮",id.clone());
    assert_eq!(second["result"]["exitCode"],0,"{second}");
    assert_eq!(second["history"],true);
    assert_eq!(second["expanded"],true);
    assert_eq!(second["rules"],true);
    let saved:Value=serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
    assert_eq!(saved["work"].as_array().unwrap().len(),1);
    assert_eq!(saved["work"][0]["id"],id);
    assert_eq!(saved["work"][0]["turnCount"],2);
    assert!(second["commands"].as_array().unwrap().iter().any(|c|c["name"]=="fixture"));
    for (prompt,session) in [("正常提示",json!("missing")),("/unknown-command",id.clone()),("/compact",id.clone())] {
        let result=run(prompt,session);
        assert_eq!(result["result"]["exitCode"],2,"{result}");
        assert_eq!(result["requests"],0);
    }
    let mut archived=saved;
    archived["work"][0]["archivedAt"]=json!("2026-09-22T00:00:00Z");
    store.set("codeghost.sessions",&archived.to_string()).unwrap();
    let rejected=run("不要恢复归档",id);
    assert_eq!(rejected["result"]["exitCode"],2);
    assert_eq!(rejected["requests"],0);
}

// ── git_commit 原生桥测试 ──────────────────────────────────────────────
// 新夹具只配置 user.name / user.email，不传 --no-verify、不关 gpgsign、不清 hooks；
// 需要注入 GIT_* 的场景通过独立子进程完成，避免修改测试进程全局环境并污染并发回归。

fn commit_fixture_git(root: &std::path::Path, args: &[&str]) -> String {
    let output = crate::process_command::background_command("git").args(args).current_dir(root).output().unwrap();
    assert!(output.status.success(), "{:?}: {}", args, String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn create_commit_fixture(root: &std::path::Path) {
    std::fs::create_dir_all(root).unwrap();
    commit_fixture_git(root, &["init", "--quiet", "--initial-branch=main"]);
    commit_fixture_git(root, &["config", "user.name", "codeghost-fixture"]);
    commit_fixture_git(root, &["config", "user.email", "fixture@example.invalid"]);
}

#[test]
fn native_git_commit_requires_authority_and_commits_only_staged_content() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let data = fixture.path().join("data");
    create_commit_fixture(&root);
    std::fs::write(root.join("tracked.txt"), "committed\n").unwrap();
    commit_fixture_git(&root, &["add", "tracked.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "initial"]);
    // 只暂存 staged.txt；tracked.txt 保留未暂存修改；untracked.txt 保持未跟踪。
    std::fs::write(root.join("staged.txt"), "staged-content\n").unwrap();
    commit_fixture_git(&root, &["add", "staged.txt"]);
    std::fs::write(root.join("tracked.txt"), "unstaged-change\n").unwrap();
    std::fs::write(root.join("untracked.txt"), "untracked-content\n").unwrap();
    let head_before = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    let index_before = std::fs::read(root.join(".git/index")).unwrap();

    // 只读运行：模型声明 allowWrite:true 也不能提权，HEAD 与索引保持不变。
    let denied = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>{let denied='';try{await invoke('git_commit',{repoPath:'.',message:'越权提交',allowWrite:true});}catch(error){denied=String(error);}return JSON.stringify({denied});})()"#,
        &data, Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert!(denied["denied"].as_str().unwrap().contains("只读"), "{denied}");
    assert_eq!(head_before, commit_fixture_git(&root, &["rev-parse", "HEAD"]));
    assert_eq!(index_before, std::fs::read(root.join(".git/index")).unwrap());

    // 授权运行：仅提交已暂存内容，保留未暂存与未跟踪内容；空白/NUL/类型/越界逐项拒绝。
    let source = r#"(async()=>{
        const blank=await invoke('git_commit',{repoPath:'.',message:'   '});
        const nul=await invoke('git_commit',{repoPath:'.',message:'bad\0message'});
        const escape=await invoke('git_commit',{repoPath:'../outside',message:'越界'});
        let invalidType=false;try{await invoke('git_commit',{repoPath:'.',message:42});}catch{invalidType=true;}
        const committed=await invoke('git_commit',{repoPath:'.',message:'提交暂存内容'});
        return JSON.stringify({blank,nul,escape,invalidType,committed});
    })()"#;
    let result = tauri::async_runtime::block_on(evaluate_authorized(source, &data, Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    for key in ["blank", "nul", "escape"] { assert_eq!(result[key]["success"], false, "{key}: {result}"); }
    assert_eq!(result["invalidType"], true, "{result}");
    assert_eq!(result["committed"]["success"], true, "{result}");
    assert_ne!(head_before, commit_fixture_git(&root, &["rev-parse", "HEAD"]));
    assert_eq!(commit_fixture_git(&root, &["log", "-1", "--format=%s"]), "提交暂存内容");
    assert_eq!(commit_fixture_git(&root, &["show", "HEAD:staged.txt"]), "staged-content");
    assert_eq!(commit_fixture_git(&root, &["show", "HEAD:tracked.txt"]), "committed");
    assert_eq!(std::fs::read_to_string(root.join("tracked.txt")).unwrap(), "unstaged-change\n");
    assert_eq!(std::fs::read_to_string(root.join("untracked.txt")).unwrap(), "untracked-content\n");
    let status_text = commit_fixture_git(&root, &["status", "--porcelain"]);
    let mut status: Vec<&str> = status_text.lines().map(str::trim_start).collect();
    status.sort();
    assert_eq!(status, vec!["?? untracked.txt", "M tracked.txt"]);
    let head_after = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    let no_staged = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'无暂存提交'})))()"#,
        &data, Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(no_staged["success"], false, "{no_staged}");
    assert!(no_staged["error"].as_str().unwrap().contains("untracked.txt"), "Git stdout 原因应被保留：{no_staged}");
    assert_eq!(head_after, commit_fixture_git(&root, &["rev-parse", "HEAD"]));

    // 无工作区作用域：即使授予写权限也必须拒绝。
    let unscoped = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>{let denied='';try{await invoke('git_commit',{repoPath:'.',message:'无作用域'});}catch(error){denied=String(error);}return JSON.stringify({denied});})()"#,
        &data, None, true, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert!(unscoped["denied"].as_str().unwrap().contains("未授权任务工作区"), "{unscoped}");
}

#[test]
fn native_git_commit_rejects_external_gitdir_and_linked_worktree() {
    // 外部 gitdir：workspace/.git 是指向工作区外仓库的文件。
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    create_commit_fixture(&outside);
    std::fs::write(outside.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&outside, &["add", "seed.txt"]);
    commit_fixture_git(&outside, &["commit", "--quiet", "-m", "external"]);
    std::fs::write(outside.join("secret.txt"), "secret-content\n").unwrap();
    commit_fixture_git(&outside, &["add", "secret.txt"]);
    let outside_head = commit_fixture_git(&outside, &["rev-parse", "HEAD"]);
    let outside_index = std::fs::read(outside.join(".git/index")).unwrap();
    std::fs::write(root.join(".git"), format!("gitdir: {}\n", outside.join(".git").to_string_lossy().replace('\\', "/"))).unwrap();
    let external = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'外部提交'})))()"#,
        &fixture.path().join("data"), Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(external["success"], false, "{external}");
    assert!(external["error"].as_str().unwrap().contains("工作区外"), "{external}");
    assert_eq!(outside_head, commit_fixture_git(&outside, &["rev-parse", "HEAD"]));
    assert_eq!(outside_index, std::fs::read(outside.join(".git/index")).unwrap());
    assert_eq!(std::fs::read_to_string(outside.join("secret.txt")).unwrap(), "secret-content\n");

    // 真实 linked worktree：工作树的 gitdir 位于工作区外的主仓库。
    let main = fixture.path().join("main-repo");
    let worktree = fixture.path().join("linked-worktree");
    create_commit_fixture(&main);
    std::fs::write(main.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&main, &["add", "seed.txt"]);
    commit_fixture_git(&main, &["commit", "--quiet", "-m", "seed"]);
    let worktree_arg = worktree.to_string_lossy().replace('\\', "/");
    commit_fixture_git(&main, &["worktree", "add", "-b", "linked", worktree_arg.as_str()]);
    std::fs::write(worktree.join("staged.txt"), "worktree-staged\n").unwrap();
    commit_fixture_git(&worktree, &["add", "staged.txt"]);
    let main_head = commit_fixture_git(&main, &["rev-parse", "HEAD"]);
    let worktree_head = commit_fixture_git(&worktree, &["rev-parse", "HEAD"]);
    let linked = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'工作树提交'})))()"#,
        &fixture.path().join("data2"), Some(&worktree), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(linked["success"], false, "{linked}");
    assert!(linked["error"].as_str().unwrap().contains("工作区外"), "{linked}");
    assert_eq!(main_head, commit_fixture_git(&main, &["rev-parse", "HEAD"]));
    assert_eq!(worktree_head, commit_fixture_git(&worktree, &["rev-parse", "HEAD"]));
    let status_text = commit_fixture_git(&worktree, &["status", "--porcelain"]);
    let mut status: Vec<&str> = status_text.lines().map(str::trim_start).collect();
    status.sort();
    assert_eq!(status, vec!["A  staged.txt"]);
}

#[test]
fn native_git_commit_ignores_inherited_repository_environment() {
    const FIXTURE: &str = "CODEGHOST_GIT_COMMIT_ENV_FIXTURE";
    if let Some(base) = std::env::var_os(FIXTURE) {
        let base = std::path::PathBuf::from(base);
        let root = base.join("workspace");
        let result = tauri::async_runtime::block_on(evaluate_authorized(
            r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'隔离提交'})))()"#,
            &base.join("data"), Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
        assert_eq!(result["success"], true, "{result}");
        // 提交信息写入本地仓库的 COMMIT_EDITMSG，证明未写入被注入的外部目标。
        assert_eq!(std::fs::read_to_string(root.join(".git/COMMIT_EDITMSG")).unwrap().trim(), "隔离提交");
        return;
    }
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    create_commit_fixture(&root);
    std::fs::write(root.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&root, &["add", "seed.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "seed"]);
    std::fs::write(root.join("local.txt"), "local-only\n").unwrap();
    commit_fixture_git(&root, &["add", "local.txt"]);
    create_commit_fixture(&outside);
    std::fs::write(outside.join("secret.txt"), "secret\n").unwrap();
    commit_fixture_git(&outside, &["add", "secret.txt"]);
    commit_fixture_git(&outside, &["commit", "--quiet", "-m", "external"]);
    let outside_head = commit_fixture_git(&outside, &["rev-parse", "HEAD"]);
    let outside_index = std::fs::read(outside.join(".git/index")).unwrap();
    // 独立进程注入环境，避免修改测试进程的全局环境并污染并发回归。
    let output = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::session_tests::native_git_commit_ignores_inherited_repository_environment", "--nocapture"])
        .env(FIXTURE, fixture.path())
        .env("GIT_DIR", outside.join(".git"))
        .env("GIT_WORK_TREE", &outside)
        .env("GIT_INDEX_FILE", outside.join(".git/index"))
        .env("GIT_OBJECT_DIRECTORY", outside.join(".git/objects"))
        .env("GIT_COMMON_DIR", outside.join(".git"))
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "core.bare")
        .env("GIT_CONFIG_VALUE_0", "true")
        .output().unwrap();
    assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    assert_eq!(commit_fixture_git(&root, &["log", "-1", "--format=%s"]), "隔离提交");
    assert_eq!(std::fs::read_to_string(root.join(".git/COMMIT_EDITMSG")).unwrap().trim(), "隔离提交");
    assert_eq!(outside_head, commit_fixture_git(&outside, &["rev-parse", "HEAD"]));
    assert_eq!(outside_index, std::fs::read(outside.join(".git/index")).unwrap());
}

#[test]
fn native_agent_commits_staged_content_and_declares_commit_tool_only_when_authorized() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    create_commit_fixture(&root);
    std::fs::write(root.join("tracked.txt"), "committed\n").unwrap();
    commit_fixture_git(&root, &["add", "tracked.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "initial"]);
    std::fs::write(root.join("staged.txt"), "staged-content\n").unwrap();
    commit_fixture_git(&root, &["add", "staged.txt"]);
    std::fs::write(root.join("tracked.txt"), "unstaged-change\n").unwrap();
    std::fs::write(root.join("untracked.txt"), "untracked-content\n").unwrap();
    let head_before = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1",
        r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let run = |allow_write: bool| {
        let request = json!({"prompt":"提交已暂存内容","workspace":root.to_string_lossy(),
            "allowWrite":allow_write,"outputFormat":"json","maxRounds":3}).to_string();
        let source = format!(r#"(async()=>{{
            const original=invoke;
            let requests=0,schema=false,received='',toolRan=false;
            globalThis.invoke=(command,args)=>{{
                if(command==='get_api_key')return Promise.resolve('fixture');
                if(command==='git_commit')toolRan=true;
                return original(command,args);
            }};
            globalThis.fetch=async(url,init)=>{{
                requests++;
                const body=JSON.parse(init.body);
                if(requests===1)schema=(body.tools||[]).some(tool=>tool.function?.name==='git_commit');
                if(requests===2)received=body.messages.filter(message=>message.role==='tool'&&message.tool_call_id==='commit-1')
                    .map(message=>String(message.content)).join('\n');
                const delta=requests===1?{{tool_calls:[{{index:0,id:'commit-1',type:'function',function:{{
                    name:'git_commit',arguments:JSON.stringify({{repo_path:'.',message:'模型提交暂存内容'}})}}}}]}}:{{content:'提交完成'}};
                return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',
                    {{headers:{{'Content-Type':'text/event-stream'}}}});
            }};
            const result=await CodeGhostCore.runNativeHeadless({request});
            return JSON.stringify({{requests,schema,received,toolRan,result}});
        }})()"#, request=json!(request));
        tauri::async_runtime::block_on(evaluate_authorized(&source, &data, Some(&root), allow_write,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(15))).unwrap()
    };
    // 写模式：声明工具、真实提交、结果回灌，且真实 HEAD 树只含已暂存内容。
    let allowed = run(true);
    assert_eq!(allowed["requests"], 2, "{allowed}");
    assert_eq!(allowed["schema"], true, "{allowed}");
    assert_eq!(allowed["toolRan"], true, "{allowed}");
    assert!(allowed["received"].as_str().unwrap().contains("模型提交暂存内容"), "{allowed}");
    assert_ne!(head_before, commit_fixture_git(&root, &["rev-parse", "HEAD"]));
    assert_eq!(commit_fixture_git(&root, &["show", "HEAD:staged.txt"]), "staged-content");
    assert_eq!(commit_fixture_git(&root, &["show", "HEAD:tracked.txt"]), "committed");
    assert_eq!(std::fs::read_to_string(root.join("tracked.txt")).unwrap(), "unstaged-change\n");
    assert_eq!(std::fs::read_to_string(root.join("untracked.txt")).unwrap(), "untracked-content\n");

    // 只读模式：不声明 git_commit，也不执行工具。
    let denied = run(false);
    assert_eq!(denied["requests"], 2, "{denied}");
    assert_eq!(denied["schema"], false, "{denied}");
    assert_eq!(denied["toolRan"], false, "{denied}");
}

#[test]
fn native_git_commit_runs_repository_hooks_and_surfaces_failures_without_moving_head() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let data = fixture.path().join("data");
    create_commit_fixture(&root);
    std::fs::write(root.join("tracked.txt"), "one\n").unwrap();
    commit_fixture_git(&root, &["add", "tracked.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "initial"]);
    let hooks = root.join(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();

    // 正常 hook 必须真实执行（不允许 --no-verify 或禁用 hooks）。
    std::fs::write(hooks.join("pre-commit"), "#!/bin/sh\nprintf ran > hook-ran.txt\nexit 0\n").unwrap();
    std::fs::write(root.join("tracked.txt"), "two\n").unwrap();
    commit_fixture_git(&root, &["add", "tracked.txt"]);
    let passed = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'hook 通过'})))()"#,
        &data, Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(passed["success"], true, "{passed}");
    assert!(root.join("hook-ran.txt").is_file(), "pre-commit hook 未执行");
    assert_eq!(commit_fixture_git(&root, &["log", "-1", "--format=%s"]), "hook 通过");
    let head_after_success = commit_fixture_git(&root, &["rev-parse", "HEAD"]);

    // 失败 hook：stderr 原样反馈，HEAD 与暂存区保持不变。
    std::fs::write(hooks.join("pre-commit"), "#!/bin/sh\nprintf 'CODEGHOST-HOOK-DENIED' >&2\nexit 1\n").unwrap();
    std::fs::write(root.join("tracked.txt"), "three\n").unwrap();
    commit_fixture_git(&root, &["add", "tracked.txt"]);
    let failed = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'hook 失败'})))()"#,
        &data, Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(failed["success"], false, "{failed}");
    assert!(failed["error"].as_str().unwrap().contains("CODEGHOST-HOOK-DENIED"), "{failed}");
    assert_eq!(head_after_success, commit_fixture_git(&root, &["rev-parse", "HEAD"]));
    let status_text = commit_fixture_git(&root, &["status", "--porcelain"]);
    let status: Vec<&str> = status_text.lines().map(str::trim_start).collect();
    assert!(status.contains(&"M  tracked.txt"), "{status:?}");
}

#[test]
fn native_git_commit_preserves_signing_failure_instead_of_retrying_unsigned() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    create_commit_fixture(&root);
    std::fs::write(root.join("staged.txt"), "staged\n").unwrap();
    commit_fixture_git(&root, &["add", "staged.txt"]);
    commit_fixture_git(&root, &["config", "commit.gpgsign", "true"]);
    commit_fixture_git(&root, &["config", "gpg.program", "codeghost-missing-signing-program-fixture"]);
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    // Git 在签名失败前可更新 index 的 cache-tree 扩展；核对暂存条目而非承诺索引逐字节不变。
    let staged = commit_fixture_git(&root, &["ls-files", "--stage"]);
    let result = tauri::async_runtime::block_on(evaluate_authorized(
        r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'必须签名'})))()"#,
        &fixture.path().join("data"), Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["success"], false, "{result}");
    assert!(result["error"].as_str().unwrap().contains("codeghost-missing-signing-program-fixture"), "{result}");
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert_eq!(staged, commit_fixture_git(&root, &["ls-files", "--stage"]));
    assert_eq!(commit_fixture_git(&root, &["status", "--porcelain"]), "A  staged.txt");
    assert!(!root.join(".git/refs/heads/main").exists());
}

#[cfg(windows)]
#[test]
fn native_git_commit_rejects_linked_object_and_ref_directory_escape() {
    for linked in ["objects", "refs"] {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("workspace");
        let outside = fixture.path().join("outside");
        create_commit_fixture(&root);
        std::fs::write(root.join("seed.txt"), "seed\n").unwrap();
        commit_fixture_git(&root, &["add", "seed.txt"]);
        commit_fixture_git(&root, &["commit", "--quiet", "-m", "initial"]);
        std::fs::write(root.join("staged.txt"), "staged\n").unwrap();
        commit_fixture_git(&root, &["add", "staged.txt"]);
        std::fs::create_dir_all(&outside).unwrap();
        let head_bytes = std::fs::read(root.join(".git/HEAD")).unwrap();
        let index_bytes = std::fs::read(root.join(".git/index")).unwrap();
        // 用目录联接把 .git/<objects|refs> 逃逸到工作区外；沿用既有 junction 夹具方式。
        let link = root.join(".git").join(linked);
        if link.exists() { std::fs::remove_dir_all(&link).unwrap(); }
        let output = crate::process_command::background_command("cmd")
            .args(["/C", "mklink", "/J"]).arg(&link).arg(&outside).output().unwrap();
        assert!(output.status.success(), "{linked}: {}", String::from_utf8_lossy(&output.stderr));
        assert_eq!(link.canonicalize().unwrap(), outside.canonicalize().unwrap());
        let result = tauri::async_runtime::block_on(evaluate_authorized(
            r#"(async()=>JSON.stringify(await invoke('git_commit',{repoPath:'.',message:'越界提交'})))()"#,
            &fixture.path().join("data"), Some(&root), true, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"], false, "{linked}: {result}");
        // 工作区外目标不得被写入，HEAD 与索引保持不变。
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0, "{linked}");
        assert_eq!(head_bytes, std::fs::read(root.join(".git/HEAD")).unwrap(), "{linked}");
        assert_eq!(index_bytes, std::fs::read(root.join(".git/index")).unwrap(), "{linked}");
        std::fs::remove_dir(&link).unwrap();
    }
}

// ══════════════════════════════════════════════════
// git_list_commits 回归：只读提交历史
// ══════════════════════════════════════════════════

// 复用 create_commit_fixture 的 user.name / user.email 配置，仅按提交覆盖作者名，
// 不禁用 hooks 与签名；特殊字符置于首尾之间，避免被 git 或宿主 trim 掉。
fn commit_fixture_commit_as(root: &std::path::Path, author: &str, message: &str) {
    let user = format!("user.name={author}");
    commit_fixture_git(root, &["-c", user.as_str(), "commit", "--allow-empty", "--quiet", "-m", message]);
}

#[test]
fn native_git_commits_preserve_subject_author_and_read_only_boundary() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let data = fixture.path().join("data");
    create_commit_fixture(&root);
    commit_fixture_commit_as(&root, "种子作者", "种子提交");
    // 中文 / \x1e / \x1f / 制表符同时出现在作者与主题中；工具必须原样返回，不额外 trim 或转义。
    let special_author = "甲\u{1e}名\t乙";
    let special_subject = "主题\u{1e}\u{1f}\t甲";
    commit_fixture_commit_as(&root, special_author, special_subject);
    let special_hash = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    let expected_author = commit_fixture_git(&root, &["show", "-s", "--format=%an", special_hash.as_str()]);
    let expected_subject = commit_fixture_git(&root, &["show", "-s", "--format=%s", special_hash.as_str()]);
    assert_eq!(expected_author, special_author);
    assert_eq!(expected_subject, special_subject);
    commit_fixture_commit_as(&root, "末位作者", "第三个提交");
    let newest_hash = commit_fixture_git(&root, &["rev-parse", "HEAD"]);

    let empty = root.join("empty");
    std::fs::create_dir(&empty).unwrap();
    branch_fixture_git(&empty, &["init", "--quiet"]);
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let config = std::fs::read(root.join(".git/config")).unwrap();

    let source = r#"(async()=>{
        const all=await invoke('git_list_commits',{repoPath:'.',limit:2});
        const empty=await invoke('git_list_commits',{repoPath:'empty'});
        const escape=await invoke('git_list_commits',{repoPath:'../outside'});
        const missing=await invoke('git_list_commits',{repoPath:'missing'});
        const rejected=[];
        for(const limit of [0,-1,1.5,'2',true,2001]){
            try{const result=await invoke('git_list_commits',{repoPath:'.',limit});rejected.push(!result.success);}
            catch{rejected.push(true);}
        }
        return JSON.stringify({all,empty,escape,missing,rejected});
    })()"#;
    let result = tauri::async_runtime::block_on(evaluate_scoped(source, &data, Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["all"]["success"], true, "{result}");
    let commits = result["all"]["data"].as_array().unwrap();
    assert_eq!(commits.len(), 2, "{result}");
    assert_eq!(commits[0]["hash"], json!(newest_hash));
    assert_eq!(commits[0]["subject"], json!("第三个提交"));
    assert_eq!(commits[0]["author"], json!("末位作者"));
    assert_eq!(commits[1]["hash"], json!(special_hash));
    assert_eq!(commits[1]["author"], json!(expected_author));
    assert_eq!(commits[1]["subject"], json!(expected_subject));
    for fragment in ['\t', '\u{1e}'] {
        assert!(commits[1]["author"].as_str().unwrap().contains(fragment), "{result}");
    }
    for fragment in ['\t', '\u{1e}', '\u{1f}'] {
        assert!(commits[1]["subject"].as_str().unwrap().contains(fragment), "{result}");
    }
    // camelCase 字段名，且不暴露 snake_case 别名。
    assert!(commits[0].get("shortHash").is_some(), "{result}");
    assert!(commits[0].get("short_hash").is_none(), "{result}");
    // limit=2 只披露省略下限，不推算全量总数。
    assert_eq!(result["all"]["commit_list_summary"], json!({"limit":2,"returned_count":2,
        "has_more":true,"omitted_count_lower_bound":1,"truncated":true}));
    assert!(result["all"]["commit_list_summary"].get("total_count").is_none(), "{result}");
    // 空仓库返回零统计而非失败或伪造。
    assert_eq!(result["empty"]["success"], true, "{result}");
    assert_eq!(result["empty"]["data"], json!([]));
    assert_eq!(result["empty"]["commit_list_summary"], json!({"limit":200,"returned_count":0,
        "has_more":false,"omitted_count_lower_bound":0,"truncated":false}));
    assert_eq!(result["escape"]["success"], false, "{result}");
    assert_eq!(result["missing"]["success"], false, "{result}");
    assert!(result["rejected"].as_array().unwrap().iter().all(|value| *value == json!(true)), "{result}");
    // 无工作区作用域：即使只读也必须拒绝。
    let unscoped = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>{let denied=false;try{await invoke('git_list_commits',{repoPath:'.'});}catch{denied=true;}return JSON.stringify({denied});})()"#,
        &data, None, Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(unscoped["denied"], true);
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(config, std::fs::read(root.join(".git/config")).unwrap());
    assert!(!root.join(".git/FETCH_HEAD").exists());
}

#[test]
fn native_git_commits_include_detached_head_and_cached_refs_without_fetch() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let data = fixture.path().join("data");
    create_commit_fixture(&root);
    commit_fixture_commit_as(&root, "作者", "基线提交");
    let base_hash = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    commit_fixture_git(&root, &["checkout", "--quiet", "-b", "其他分支"]);
    commit_fixture_commit_as(&root, "作者", "其他分支提交");
    let branch_hash = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    commit_fixture_git(&root, &["checkout", "--quiet", "main"]);
    // 已缓存的远程跟踪引用：无需 fetch 即已存在于 refs/remotes。
    commit_fixture_git(&root, &["update-ref", "refs/remotes/origin/cached", base_hash.as_str()]);
    // 分离 HEAD 上创建孤立提交，仅 HEAD 可达，不属于任何分支。
    commit_fixture_git(&root, &["checkout", "--quiet", "--detach"]);
    commit_fixture_commit_as(&root, "作者", "孤立提交");
    let orphan_hash = commit_fixture_git(&root, &["rev-parse", "HEAD"]);
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let config = std::fs::read(root.join(".git/config")).unwrap();
    let result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.',limit:10})))()"#,
        &data, Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["success"], true, "{result}");
    let hashes: Vec<&str> = result["data"].as_array().unwrap().iter()
        .map(|commit| commit["hash"].as_str().unwrap()).collect();
    for hash in [base_hash.as_str(), branch_hash.as_str(), orphan_hash.as_str()] {
        assert!(hashes.contains(&hash), "缺少 {hash}: {result}");
    }
    let orphan = result["data"].as_array().unwrap().iter()
        .find(|commit| commit["hash"] == json!(orphan_hash)).unwrap();
    assert_eq!(orphan["subject"], json!("孤立提交"));
    assert!(orphan["refs"].as_str().unwrap().contains("HEAD"), "{result}");
    let refs_joined = result["data"].as_array().unwrap().iter()
        .map(|commit| commit["refs"].as_str().unwrap()).collect::<Vec<_>>().join("\n");
    assert!(refs_joined.contains("其他分支"), "{result}");
    assert!(refs_joined.contains("origin/cached"), "{result}");
    assert_eq!(result["commit_list_summary"], json!({"limit":10,"returned_count":3,
        "has_more":false,"omitted_count_lower_bound":0,"truncated":false}));
    assert!(!root.join(".git/FETCH_HEAD").exists());
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(config, std::fs::read(root.join(".git/config")).unwrap());
}

#[test]
fn native_git_commits_reject_external_gitdir_and_linked_worktree() {
    // 外部 gitdir：workspace/.git 是指向工作区外仓库的文件。
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    create_commit_fixture(&outside);
    commit_fixture_commit_as(&outside, "外部", "外部私有提交");
    let outside_head = std::fs::read(outside.join(".git/HEAD")).unwrap();
    let outside_index = std::fs::read(outside.join(".git/index")).unwrap();
    std::fs::write(root.join(".git"), format!("gitdir: {}\n", outside.join(".git").to_string_lossy().replace('\\', "/"))).unwrap();
    let external = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
        &fixture.path().join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(external["success"], false, "{external}");
    assert!(!external.to_string().contains("外部私有提交"), "{external}");
    assert_eq!(outside_head, std::fs::read(outside.join(".git/HEAD")).unwrap());
    assert_eq!(outside_index, std::fs::read(outside.join(".git/index")).unwrap());

    // 真实 linked worktree：工作树的 gitdir 位于工作区外的主仓库。
    let main = fixture.path().join("main-repo");
    let worktree = fixture.path().join("linked-worktree");
    create_commit_fixture(&main);
    commit_fixture_commit_as(&main, "主仓库", "主仓库提交");
    let worktree_arg = worktree.to_string_lossy().replace('\\', "/");
    commit_fixture_git(&main, &["worktree", "add", "-b", "linked", worktree_arg.as_str()]);
    commit_fixture_commit_as(&worktree, "工作树", "工作树提交");
    let main_head = std::fs::read(main.join(".git/HEAD")).unwrap();
    let worktree_gitfile = std::fs::read(worktree.join(".git")).unwrap();
    let linked = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
        &fixture.path().join("data2"), Some(&worktree), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(linked["success"], false, "{linked}");
    assert!(!linked.to_string().contains("工作树提交"), "{linked}");
    assert_eq!(main_head, std::fs::read(main.join(".git/HEAD")).unwrap());
    assert_eq!(worktree_gitfile, std::fs::read(worktree.join(".git")).unwrap());
}

#[test]
fn native_git_commits_ignore_inherited_repository_environment() {
    const FIXTURE: &str = "CODEGHOST_GIT_COMMITS_ENV_FIXTURE";
    if let Some(base) = std::env::var_os(FIXTURE) {
        let base = std::path::PathBuf::from(base);
        let root = base.join("workspace");
        let result = tauri::async_runtime::block_on(evaluate_scoped(
            r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.',limit:10})))()"#,
            &base.join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
        assert_eq!(result["success"], true, "{result}");
        assert!(result["data"].as_array().unwrap().iter().any(|commit| commit["subject"] == "本地提交"), "{result}");
        assert!(!result.to_string().contains("外部私有提交"), "{result}");
        return;
    }
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    create_commit_fixture(&root);
    commit_fixture_commit_as(&root, "本地", "本地提交");
    create_commit_fixture(&outside);
    commit_fixture_commit_as(&outside, "外部", "外部私有提交");
    let outside_head = std::fs::read(outside.join(".git/HEAD")).unwrap();
    let outside_index = std::fs::read(outside.join(".git/index")).unwrap();
    // 独立进程注入环境，避免修改测试进程的全局环境并污染并发回归。
    let output = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::session_tests::native_git_commits_ignore_inherited_repository_environment", "--nocapture"])
        .env(FIXTURE, fixture.path())
        .env("GIT_DIR", outside.join(".git"))
        .env("GIT_WORK_TREE", &outside)
        .env("GIT_INDEX_FILE", outside.join(".git/index"))
        .env("GIT_OBJECT_DIRECTORY", outside.join(".git/objects"))
        .env("GIT_COMMON_DIR", outside.join(".git"))
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "core.bare")
        .env("GIT_CONFIG_VALUE_0", "true")
        .output().unwrap();
    assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    assert_eq!(outside_head, std::fs::read(outside.join(".git/HEAD")).unwrap());
    assert_eq!(outside_index, std::fs::read(outside.join(".git/index")).unwrap());
}

// Real embedded QuickJS/shared Agent and persistent KV. Host Git/SSE/flush/event faults are explicit fixtures.
fn native_stop_closeout_fixture(mode: &str) -> Value {
    let fixture = tempfile::tempdir().unwrap().keep();
    let root = fixture.join("workspace"); std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("source.txt"), "unchanged\n").unwrap();
    let data = fixture.join("data");
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", r#"{"projectRulesEnabled":false,"hooksEnabled":false,"skillsEnabled":false}"#).unwrap();
    let request = json!({"prompt":"读取状态后停止","workspace":root.to_string_lossy(),"allowWrite":false,"outputFormat":"stream-json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke,mode={mode},controller=new AbortController();
        let gitCalls=0,reads=0,fetchCalls=0,failFlush=false,first=true,resultCalls=0;
        const events=[];
        const fact={{kind:'git_stop_unconfirmed',operation:'状态',cleanup_timeout_ms:2000,process_exited:false,
            stdout_eof:false,stderr_eof:false,close_received:false,stream_error:false,kill_error:'明确注入返回false'}};
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('fixture-key');
            if(command==='git_status'){{gitCalls++;controller.abort();return Promise.resolve({{success:false,error:'QuickJS原始停止未确认',stop_failure:fact}});}}
            if(command==='read_file'){{reads++;return original(command,args);}}
            if(command==='persistent_kv_set'&&args.key==='codeghost.native-closeout-fixture'&&failFlush)
                return Promise.reject(new Error('明确注入flush写入失败'));
            return original(command,args);
        }};
        globalThis.fetch=async()=>{{
            fetchCalls++;
            const delta=first?{{tool_calls:[
                {{index:0,id:'git',type:'function',function:{{name:'git_status',arguments:JSON.stringify({{repo_path:'.'}})}}}},
                {{index:1,id:'read',type:'function',function:{{name:'read_file',arguments:JSON.stringify({{path:'source.txt'}})}}}}
            ]}}:{{content:'后续正常任务'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})+'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request},{{signal:controller.signal,onEvent:event=>{{
            events.push(structuredClone(event));
            if(event.type==='error'&&event.stopFailure&&mode==='flush-mutate'){{
                failFlush=true;localStorage.setItem('codeghost.native-closeout-fixture','pending');
                event.stopFailure.operation='tampered-error';throw new Error('明确注入error通知失败');
            }}
            if(event.type==='result'){{
                resultCalls++;
                if(mode==='flush-mutate'){{event.payload.stopFailure.operation='tampered-result';event.payload.exitCode=0;
                    event.payload.success=true;event.payload.stopFollowupFailures.length=0;throw new Error('明确注入result通知失败');}}
                __codeghostEmitEvent(JSON.stringify(event));
            }}
        }}}});
        const firstFetchCalls=fetchCalls;
        first=false;failFlush=false;localStorage.setItem('codeghost.native-closeout-fixture','recovered');
        await CodeGhostCore.flushNativeCore();
        const fresh=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{result,events,resultCalls,gitCalls,reads,fetchCalls:firstFetchCalls,fresh:{{success:fresh.success,exitCode:fresh.exitCode,
            hasStop:!!fresh.payload.stopFailure,hasFollowups:!!fresh.payload.stopFollowupFailures}}}});
    }})()"#, mode=json!(mode), request=json!(request));
    let delivered = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let received = delivered.clone();
    let fail_sink = mode == "sink-failure";
    let sink: EventSink = Arc::new(move |raw| {
        received.lock().unwrap().push(serde_json::from_str(raw).unwrap());
        if fail_sink { Err("明确注入宿主输出失败，内部信息不得回显".into()) } else { Ok(()) }
    });
    let mut result = tauri::async_runtime::block_on(evaluate_with_events(&source,&data,Some(&root),false,false,
        Arc::new(AtomicBool::new(false)),Duration::from_secs(15),Some(sink))).unwrap();
    assert_eq!(std::fs::read_to_string(root.join("source.txt")).unwrap(), "unchanged\n");
    result["delivered"] = json!(*delivered.lock().unwrap());
    assert_eq!(result["result"]["exitCode"],6,"{result}");
    assert_eq!(result["result"]["payload"]["failureKind"],"stop_unconfirmed","{result}");
    assert_eq!(result["result"]["payload"]["stopFailure"]["operation"],"状态","{result}");
    assert_eq!(result["result"]["payload"]["stopFailure"]["process_exited"],false);
    assert_eq!(result["result"]["payload"]["stopPrimaryError"],"QuickJS原始停止未确认");
    assert_eq!(result["resultCalls"],1);assert_eq!(result["gitCalls"],1);assert_eq!(result["reads"],0);assert_eq!(result["fetchCalls"],1);
    assert_eq!(result["fresh"]["exitCode"],0,"{result}");assert_eq!(result["fresh"]["hasStop"],false);assert_eq!(result["fresh"]["hasFollowups"],false);
    let stored: Value = serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
    assert_eq!(stored["work"].as_array().unwrap().len(),2);
    println!("EVIDENCE QuickJS native closeout mode={mode}; exit6 retained; one terminal attempt; next task exit0; source unchanged; retained {}",fixture.display());
    result
}

#[test]
fn native_stop_closeout_quickjs_preserves_flush_and_mutating_callbacks() {
    let result=native_stop_closeout_fixture("flush-mutate");
    assert_eq!(result["result"]["payload"]["stopResultEventDelivered"],false);
    let stages: Vec<_>=result["result"]["payload"]["stopFollowupFailures"].as_array().unwrap().iter().map(|item|item["stage"].as_str().unwrap()).collect();
    assert_eq!(stages,vec!["error_event","session_persistence","result_event"]);
    assert!(result["result"]["text"].as_str().unwrap().contains("原生存储收尾刷新失败"));
    assert!(result["delivered"].as_array().unwrap().is_empty());
}
#[test]
fn native_stop_closeout_quickjs_host_event_sink_failure_is_single_attempt() {
    let result=native_stop_closeout_fixture("sink-failure");
    assert_eq!(result["result"]["payload"]["stopResultEventDelivered"],false);
    assert_eq!(result["result"]["payload"]["stopFollowupFailures"][0]["stage"],"result_event");
    assert_eq!(result["result"]["payload"]["stopFollowupFailures"][0]["message"],"运行事件输出失败");
    assert_eq!(result["delivered"].as_array().unwrap().len(),1);
    assert_eq!(result["delivered"][0]["payload"]["stopFailure"],result["result"]["payload"]["stopFailure"]);
}
#[test]
fn native_stop_closeout_quickjs_successful_terminal_carries_full_payload() {
    let result=native_stop_closeout_fixture("delivered");
    assert_eq!(result["result"]["payload"]["stopResultEventDelivered"],true);
    assert!(result["result"]["payload"]["stopFollowupFailures"].as_array().unwrap().is_empty());
    assert_eq!(result["delivered"].as_array().unwrap().len(),1);
    assert_eq!(result["delivered"][0]["exitCode"],6);
    assert_eq!(result["delivered"][0]["payload"]["stopPrimaryError"],"QuickJS原始停止未确认");
}

#[test]
fn native_agent_returns_commit_history_and_scope_to_model() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    create_commit_fixture(&root);
    commit_fixture_commit_as(&root, "作者", "首个提交");
    commit_fixture_commit_as(&root, "作者", "第二个提交");
    commit_fixture_commit_as(&root, "作者", "第三个提交");
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let head = std::fs::read(root.join(".git/HEAD")).unwrap();
    let data = fixture.path().join("data");
    PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.prefs.v1",
        r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    let request = json!({"prompt":"读取提交历史并说明省略范围","workspace":root.to_string_lossy(),
        "allowWrite":false,"outputFormat":"json","maxRounds":3}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;
        let requests=0,schema=false,readOnly=false,received='';
        globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture'):original(command,args);
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const body=JSON.parse(init.body);
            if(requests===1){{
                schema=(body.tools||[]).some(tool=>tool.function?.name==='git_list_commits'&&tool.function.parameters.properties.limit.type==='integer');
                readOnly=!(body.tools||[]).some(tool=>['git_init','git_stage_file','write_file','exec_command'].includes(tool.function?.name));
            }}
            if(requests===2)received=body.messages.filter(message=>message.role==='tool'&&message.tool_call_id==='commits')
                .map(message=>String(message.content)).join('\n');
            const delta=requests===1?{{tool_calls:[{{index:0,id:'commits',type:'function',function:{{
                name:'git_list_commits',arguments:JSON.stringify({{repo_path:'.',limit:2}})}}}}]}}:{{content:'提交历史有省略，不代表远端最新'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta,finish_reason:requests===1?'tool_calls':'stop'}}]}})+'\n\ndata: [DONE]\n\n',
                {{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request});
        return JSON.stringify({{requests,schema,readOnly,received,result}});
    }})()"#, request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_scoped(&source, &data, Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(15))).unwrap();
    assert_eq!(result["requests"], 2, "{result}");
    for key in ["schema", "readOnly"] { assert_eq!(result[key], true, "{result}"); }
    let received = result["received"].as_str().unwrap();
    for fragment in ["\"summary\"", "\"scope\"", "\"commits\"", "\"returned_count\":2",
        "\"has_more\":true", "\"omitted_count_lower_bound\":1", "\"truncated\":true",
        "第三个提交", "第二个提交", "不执行 fetch", "分离 HEAD", "replace"] {
        assert!(received.contains(fragment), "missing {fragment}: {received}");
    }
    assert_eq!(index, std::fs::read(root.join(".git/index")).unwrap());
    assert_eq!(head, std::fs::read(root.join(".git/HEAD")).unwrap());
    assert!(!root.join(".git/FETCH_HEAD").exists());
}

#[test]
fn native_git_commits_reject_missing_or_corrupt_head_and_alternates() {
    // 缺失 HEAD：非空仓库不得被当作空仓库返回零历史。
    let missing = tempfile::tempdir().unwrap();
    let missing_root = missing.path().join("workspace");
    create_commit_fixture(&missing_root);
    commit_fixture_commit_as(&missing_root, "作者", "存在提交");
    let head_bytes = std::fs::read(missing_root.join(".git/HEAD")).unwrap();
    std::fs::remove_file(missing_root.join(".git/HEAD")).unwrap();
    let missing_result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
        &missing.path().join("data"), Some(&missing_root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(missing_result["success"], false, "{missing_result}");
    std::fs::write(missing_root.join(".git/HEAD"), &head_bytes).unwrap();

    // 损坏 HEAD：无效内容不得退化为空历史。
    let corrupt = tempfile::tempdir().unwrap();
    let corrupt_root = corrupt.path().join("workspace");
    create_commit_fixture(&corrupt_root);
    commit_fixture_commit_as(&corrupt_root, "作者", "存在提交");
    std::fs::write(corrupt_root.join(".git/HEAD"), "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n").unwrap();
    let corrupt_result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
        &corrupt.path().join("data"), Some(&corrupt_root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(corrupt_result["success"], false, "{corrupt_result}");
    std::fs::write(corrupt_root.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(corrupt_root.join(".git/refs/heads/main"), "broken\n").unwrap();
    let broken_ref = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
        &corrupt.path().join("data"), Some(&corrupt_root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(broken_ref["success"], false, "{broken_ref}");
    assert!(!broken_ref["error"].as_str().unwrap().is_empty(), "{broken_ref}");

    // alternates：非空对象库别名被拒绝，外部目标不被读取。
    let alternates = tempfile::tempdir().unwrap();
    let alternates_root = alternates.path().join("workspace");
    let external_objects = alternates.path().join("external-objects");
    create_commit_fixture(&alternates_root);
    commit_fixture_commit_as(&alternates_root, "作者", "存在提交");
    std::fs::create_dir_all(&external_objects).unwrap();
    let info = alternates_root.join(".git/objects/info");
    std::fs::create_dir_all(&info).unwrap();
    std::fs::write(info.join("alternates"), format!("{}\n", external_objects.to_string_lossy().replace('\\', "/"))).unwrap();
    let alternates_result = tauri::async_runtime::block_on(evaluate_scoped(
        r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
        &alternates.path().join("data"), Some(&alternates_root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
    assert_eq!(alternates_result["success"], false, "{alternates_result}");
    assert!(!alternates_result.to_string().contains("存在提交"), "{alternates_result}");
    assert_eq!(std::fs::read_dir(&external_objects).unwrap().count(), 0);
}

#[cfg(windows)]
#[test]
fn native_git_commits_reject_linked_object_and_ref_directory_escape() {
    for linked in ["objects", "refs"] {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("workspace");
        let outside = fixture.path().join("outside");
        create_commit_fixture(&root);
        commit_fixture_commit_as(&root, "作者", "初始提交");
        std::fs::create_dir_all(&outside).unwrap();
        let head_bytes = std::fs::read(root.join(".git/HEAD")).unwrap();
        let index_bytes = std::fs::read(root.join(".git/index")).unwrap();
        // 用目录联接把 .git/<objects|refs> 逃逸到工作区外；沿用既有 junction 夹具方式。
        let link = root.join(".git").join(linked);
        if link.exists() { std::fs::remove_dir_all(&link).unwrap(); }
        let output = crate::process_command::background_command("cmd")
            .args(["/C", "mklink", "/J"]).arg(&link).arg(&outside).output().unwrap();
        assert!(output.status.success(), "{linked}: {}", String::from_utf8_lossy(&output.stderr));
        assert_eq!(link.canonicalize().unwrap(), outside.canonicalize().unwrap());
        let result = tauri::async_runtime::block_on(evaluate_scoped(
            r#"(async()=>JSON.stringify(await invoke('git_list_commits',{repoPath:'.'})))()"#,
            &fixture.path().join("data"), Some(&root), Arc::new(AtomicBool::new(false)), Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"], false, "{linked}: {result}");
        // 工作区外目标不得被读取或写入，HEAD 与索引保持不变。
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0, "{linked}");
        assert_eq!(head_bytes, std::fs::read(root.join(".git/HEAD")).unwrap(), "{linked}");
        assert_eq!(index_bytes, std::fs::read(root.join(".git/index")).unwrap(), "{linked}");
        std::fs::remove_dir(&link).unwrap();
    }
}

// ══════════════════════════════════════════════════
// Git 元数据重定向 / split-index / 环境隔离回归
// 夹具沿用 create_commit_fixture（仅配置 user.name / user.email，不禁用 hooks 与签名）；
// 需要注入 GIT_* 的场景通过独立子进程完成，避免修改测试进程全局环境并污染并发回归。
// ══════════════════════════════════════════════════

// 同时记录字节与 mtime，用于证明只读/拒绝路径既不写入也不刷新元数据。
fn file_snapshot(path: &std::path::Path) -> (Vec<u8>, std::time::SystemTime) {
    let meta = std::fs::metadata(path).unwrap();
    (std::fs::read(path).unwrap(), meta.modified().unwrap())
}

// 把 mtime 设为过去，任何读取刷新都会改变它，从而被 file_snapshot 捕获。
fn set_mtime_in_past(path: &std::path::Path) {
    let past = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
    let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    file.set_times(std::fs::FileTimes::new().set_modified(past)).unwrap();
}

// 七个 Git 入口共用同一份调用脚本：任何一条被拒都必须反映为 success=false。
const SEVEN_GIT_TOOLS: &str = r#"(async()=>{
    const results={};
    results.status=await invoke('git_status',{repoPath:'.'});
    results.diff=await invoke('git_diff',{repoPath:'.'});
    results.stage=await invoke('git_stage_file',{repoPath:'.',filePath:'seed.txt'});
    results.commit=await invoke('git_commit',{repoPath:'.',message:'redirection-commit'});
    results.files=await invoke('git_list_files',{repoPath:'.'});
    results.branches=await invoke('git_list_branches',{repoPath:'.'});
    results.commits=await invoke('git_list_commits',{repoPath:'.'});
    return JSON.stringify(results);
})()"#;

const SEVEN_GIT_TOOL_KEYS: [&str; 7] =
    ["status", "diff", "stage", "commit", "files", "branches", "commits"];

#[test]
fn native_git_tools_reject_core_worktree_redirection_inside_and_outside_authorized_root() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    create_commit_fixture(&root);
    std::fs::write(root.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&root, &["add", "seed.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "seed"]);
    // 授权根内部的重定向目标：--show-toplevel 会解析为它，虽在授权内但与选定仓库不一致。
    let inside = root.join("redirected");
    std::fs::create_dir_all(&inside).unwrap();
    std::fs::write(inside.join("secret.txt"), "INSIDE-REDIRECT-SECRET\n").unwrap();
    // 授权根外的重定向目标：--show-toplevel 解析越界，必须 fail closed。
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("secret.txt"), "OUTSIDE-REDIRECT-SECRET\n").unwrap();
    let data = fixture.path().join("data");

    for (worktree, secret) in [(&inside, "INSIDE-REDIRECT-SECRET"), (&outside, "OUTSIDE-REDIRECT-SECRET")] {
        let value = worktree.to_string_lossy().replace('\\', "/");
        commit_fixture_git(&root, &["config", "core.worktree", value.as_str()]);
        let head = file_snapshot(&root.join(".git/HEAD"));
        let index = file_snapshot(&root.join(".git/index"));
        let config = file_snapshot(&root.join(".git/config"));
        let seed = file_snapshot(&root.join("seed.txt"));
        let result = tauri::async_runtime::block_on(evaluate_authorized(SEVEN_GIT_TOOLS, &data, Some(&root), true,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
        for key in SEVEN_GIT_TOOL_KEYS {
            assert_eq!(result[key]["success"], false, "{worktree:?} {key}: {result}");
        }
        // 重定向目标的私有内容不得经任一入口回传。
        assert!(!result.to_string().contains(secret), "{worktree:?}: {result}");
        assert_eq!(head, file_snapshot(&root.join(".git/HEAD")), "{worktree:?}");
        assert_eq!(index, file_snapshot(&root.join(".git/index")), "{worktree:?}");
        assert_eq!(config, file_snapshot(&root.join(".git/config")), "{worktree:?}");
        assert_eq!(seed, file_snapshot(&root.join("seed.txt")), "{worktree:?}");
    }
}

#[test]
fn native_git_tools_reject_active_split_index_without_refresh() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    create_commit_fixture(&root);
    std::fs::write(root.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&root, &["add", "seed.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "seed"]);
    // 真实 split index：生成 .git/sharedindex.<hash>。
    commit_fixture_git(&root, &["update-index", "--split-index"]);
    let git_dir = root.join(".git");
    // 此夹具只保留真实共享索引，避免额外遗留记录掩盖 active split index 检查。
    let mut shared = Vec::new();
    for entry in std::fs::read_dir(&git_dir).unwrap() {
        let path = entry.unwrap().path();
        if path.file_name().unwrap().to_string_lossy().to_ascii_lowercase().starts_with("sharedindex.") {
            shared.push(path);
        }
    }
    assert!(!shared.is_empty(), "缺少真实 split index 夹具：{shared:?}");
    for path in &shared {
        set_mtime_in_past(path);
    }
    let shared_before: Vec<_> = shared.iter().map(|path| file_snapshot(path)).collect();
    let head = file_snapshot(&git_dir.join("HEAD"));
    let index = file_snapshot(&git_dir.join("index"));
    let result = tauri::async_runtime::block_on(evaluate_authorized(SEVEN_GIT_TOOLS, &fixture.path().join("data"), Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    for key in SEVEN_GIT_TOOL_KEYS {
        assert_eq!(result[key]["success"], false, "{key}: {result}");
        assert!(result[key]["error"].as_str().is_some_and(|error| error.contains("sharedindex")), "{key}: {result}");
    }
    // sharedindex.* 未被读取刷新：mtime 仍为设置的过去时间，字节不变。
    for (path, before) in shared.iter().zip(shared_before.iter()) {
        assert_eq!(before, &file_snapshot(path), "{}", path.display());
    }
    assert_eq!(head, file_snapshot(&git_dir.join("HEAD")));
    assert_eq!(index, file_snapshot(&git_dir.join("index")));
}

#[test]
fn native_git_status_diff_stage_ignore_inherited_repository_environment() {
    const FIXTURE: &str = "CODEGHOST_GIT_STATUS_DIFF_STAGE_ENV_FIXTURE";
    if let Some(base) = std::env::var_os(FIXTURE) {
        let base = std::path::PathBuf::from(base);
        let root = base.join("workspace");
        let source = r#"(async()=>{
            const status=await invoke('git_status',{repoPath:'.'});
            const diff=await invoke('git_diff',{repoPath:'.'});
            const staged=await invoke('git_stage_file',{repoPath:'.',filePath:'local.txt'});
            const cached=await invoke('git_diff',{repoPath:'.',filePath:'local.txt',staged:true});
            return JSON.stringify({status,diff,staged,cached});
        })()"#;
        let result = tauri::async_runtime::block_on(evaluate_authorized(source, &base.join("data"), Some(&root), true,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
        assert_eq!(result["status"]["success"], true, "{result}");
        assert_eq!(result["diff"]["success"], true, "{result}");
        assert_eq!(result["staged"]["success"], true, "{result}");
        assert_eq!(result["cached"]["success"], true, "{result}");
        for key in ["diff", "cached"] {
            assert!(result[key]["data"].as_str().unwrap().contains("+local-only"), "{result}");
        }
        // 结果必须来自被授权 root，而非被注入的外部仓库。
        assert!(result["status"].to_string().contains("local.txt"), "{result}");
        assert!(!result.to_string().contains("secret"), "{result}");
        return;
    }
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let outside = fixture.path().join("outside");
    create_commit_fixture(&root);
    std::fs::write(root.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&root, &["add", "seed.txt"]);
    commit_fixture_git(&root, &["commit", "--quiet", "-m", "seed"]);
    std::fs::write(root.join("local.txt"), "local-only\n").unwrap();
    create_commit_fixture(&outside);
    std::fs::write(outside.join("secret.txt"), "secret-content\n").unwrap();
    commit_fixture_git(&outside, &["add", "secret.txt"]);
    commit_fixture_git(&outside, &["commit", "--quiet", "-m", "external"]);
    // 外部仓库再暂存一份修改：若工具继承 GIT_INDEX_FILE 会污染或读取它。
    std::fs::write(outside.join("secret.txt"), "secret-content-v2\n").unwrap();
    commit_fixture_git(&outside, &["add", "secret.txt"]);
    let outside_head = std::fs::read(outside.join(".git/HEAD")).unwrap();
    let outside_index = std::fs::read(outside.join(".git/index")).unwrap();
    let outside_secret = std::fs::read(outside.join("secret.txt")).unwrap();
    // 独立进程注入环境，避免修改测试进程全局环境并污染并发回归。
    let output = crate::process_command::background_command(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::session_tests::native_git_status_diff_stage_ignore_inherited_repository_environment", "--nocapture"])
        .env(FIXTURE, fixture.path())
        .env("GIT_DIR", outside.join(".git"))
        .env("GIT_WORK_TREE", &outside)
        .env("GIT_INDEX_FILE", outside.join(".git/index"))
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "core.bare")
        .env("GIT_CONFIG_VALUE_0", "true")
        .output().unwrap();
    assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    // 内部 stage 按预期：root 的 local.txt 被暂存，未跟踪内容落盘不变。
    assert_eq!(commit_fixture_git(&root, &["status", "--porcelain"]), "A  local.txt");
    assert_eq!(std::fs::read_to_string(root.join("local.txt")).unwrap(), "local-only\n");
    // 外部仓库保持：bytes/index/HEAD 均未被继承环境改写。
    assert_eq!(outside_head, std::fs::read(outside.join(".git/HEAD")).unwrap());
    assert_eq!(outside_index, std::fs::read(outside.join(".git/index")).unwrap());
    assert_eq!(outside_secret, std::fs::read(outside.join("secret.txt")).unwrap());
}

#[test]
fn native_git_tools_allow_registered_linked_worktree_inside_authorized_root() {
    // 授权根内的 linked worktree：gitdir/common-dir 都位于授权根内，--show-toplevel 等于选定仓库，正常放行。
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let main = root.join("main-repo");
    let worktree = root.join("linked");
    std::fs::create_dir_all(&root).unwrap();
    create_commit_fixture(&main);
    std::fs::write(main.join("seed.txt"), "seed\n").unwrap();
    commit_fixture_git(&main, &["add", "seed.txt"]);
    commit_fixture_git(&main, &["commit", "--quiet", "-m", "seed"]);
    let worktree_arg = worktree.to_string_lossy().replace('\\', "/");
    commit_fixture_git(&main, &["worktree", "add", "-b", "linked", worktree_arg.as_str()]);
    let source = r#"(async()=>{
        const status=await invoke('git_status',{repoPath:'linked'});
        const files=await invoke('git_list_files',{repoPath:'linked'});
        const branches=await invoke('git_list_branches',{repoPath:'linked'});
        return JSON.stringify({status,files,branches});
    })()"#;
    let result = tauri::async_runtime::block_on(evaluate_scoped(source, &fixture.path().join("data"), Some(&root),
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["status"]["success"], true, "{result}");
    assert_eq!(result["status"]["data"]["branch"], "linked", "{result}");
    assert_eq!(result["files"]["success"], true, "{result}");
    assert_eq!(result["files"]["data"], json!(["seed.txt"]), "{result}");
    assert_eq!(result["branches"]["success"], true, "{result}");
    assert!(result["branches"]["data"].as_array().unwrap().iter().any(|branch| branch["name"] == "linked" && branch["current"] == true), "{result}");
}
