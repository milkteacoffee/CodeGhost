use super::*;
use std::fs;

#[test]
fn workspace_code_version_requires_authorized_root_and_reports_identity() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    let data = fixture.path().join("data");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("actual.txt"), "fixture").unwrap();
    let run = |path: &std::path::Path| {
        let source = format!(r#"(async()=>JSON.stringify(await invoke('workspace_code_version',{{workspacePath:{}}})))()"#,json!(path));
        tauri::async_runtime::block_on(evaluate_with_command_policy(&source, &data, Some(&root), false, false,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(10)))
    };
    let result = run(&root).unwrap();
    assert_eq!(result["files"], 1);
    for key in ["runtimeId", "environmentFingerprint", "fingerprint"] {
        assert_eq!(result[key].as_str().unwrap().len(), 64);
    }
    assert!(run(fixture.path()).is_err());
}

#[test]
fn directory_cache_quickjs_probe_is_read_only_and_rejects_unauthorized_hosts() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace"); fs::create_dir(&root).unwrap();
    fs::write(root.join("actual.txt"), "unchanged").unwrap();
    let data = fixture.path().join("data");
    let source = format!(r#"(async()=>{{
        const first=await invoke('capture_directory_snapshot',{{workspacePath:{root},path:'.'}});
        const second=await invoke('capture_directory_snapshot',{{workspacePath:{root},path:'.'}});
        return JSON.stringify({{first,second}});
    }})()"#, root=json!(root));
    let result = tauri::async_runtime::block_on(evaluate_with_command_policy(&source, &data, Some(&root), false, false,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(result["first"], result["second"]); assert_eq!(result["first"]["entries"], 1);
    assert!(tauri::async_runtime::block_on(evaluate(&source, &data)).is_err());
    assert_eq!(fs::read_to_string(root.join("actual.txt")).unwrap(), "unchanged");
}

fn directory_journey(enabled: bool) -> Value {
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().join("workspace");
    fs::create_dir(&root).unwrap();
    for index in 0..30 { fs::write(root.join(format!("actual-{index}.txt")), "actual").unwrap(); }
    let data = fixture.path().join("data"); let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", &json!({"projectRulesEnabled":false,"hooksEnabled":false,
        "skillsEnabled":false,"fileReadCacheEnabled":false,"directoryReadCacheEnabled":enabled,"readOnlyOutputReuseEnabled":false}).to_string()).unwrap();
    let request = json!({"prompt":"查看目录三次后总结，只做只读观察","workspace":root,"allowWrite":false,"outputFormat":"json","maxRounds":5}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke;let queries=0,probes=0,requests=0,outputs=[],events=[];
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('explicit-fixture-key');
            if(command==='list_dir')queries++;if(command==='capture_directory_snapshot')probes++;
            return original(command,args);
        }};
        globalThis.fetch=async(url,init)=>{{
            requests++;const body=JSON.parse(init.body);
            if(requests===4)outputs=body.messages.filter(item=>item.role==='tool').map(item=>String(item.content));
            const delta=requests%4!==0?{{tool_calls:[{{index:0,id:'directory-'+requests,type:'function',
                function:{{name:'list_dir',arguments:JSON.stringify({{path:'.'}})}}}}]}}:{{content:'目录只读观察完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})
                +'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const result=await CodeGhostCore.runNativeHeadless({request},{{onEvent:event=>{{if(event.type==='tool')events.push(event);}}}});
        const before={{queries,probes,requests}};
        const next=await CodeGhostCore.runNativeHeadless({request},{{sessionId:result.payload.session.id}});
        return JSON.stringify({{result,queries:before.queries,probes:before.probes,requests:before.requests,outputs,events,
            next:{{exitCode:next.exitCode,queries:queries-before.queries,probes:probes-before.probes,requests:requests-before.requests}}}});
    }})()"#, request=json!(request));
    tauri::async_runtime::block_on(evaluate_with_command_policy(&source, &data, Some(&root), false, false,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(20))).unwrap()
}

#[test]
fn directory_cache_quickjs_real_agent_uses_probe_and_respects_independent_switch() {
    let off=directory_journey(false); let on=directory_journey(true);
    for result in [&off, &on] {
        assert_eq!(result["result"]["exitCode"], 0, "{result}"); assert_eq!(result["requests"], 4);
    }
    assert_eq!(off["queries"], 3); assert_eq!(off["probes"], 0);
    assert_eq!(on["queries"], 1); assert_eq!(on["probes"], 4);
    assert_eq!(on["events"][1]["cache"]["mode"], "directory");
    assert_eq!(on["result"]["payload"]["toolCacheStats"]["hits"], 2);
    assert!(on["outputs"][1].as_str().unwrap().contains("cache_reference"));
    assert_eq!(off["next"]["exitCode"], 0, "{off}"); assert_eq!(on["next"]["exitCode"], 0, "{on}");
    assert_eq!(off["next"]["queries"], 3); assert_eq!(off["next"]["probes"], 0);
    assert_eq!(on["next"]["queries"], 0); assert_eq!(on["next"]["probes"], 3);
    assert_eq!(on["next"]["requests"], 4);
}
