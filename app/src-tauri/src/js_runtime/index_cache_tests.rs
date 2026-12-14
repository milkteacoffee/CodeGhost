use super::*;

#[cfg(windows)]
#[test]
fn task_p_native_agent_reuses_symbol_execution_across_turns_with_current_identity() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("source.ts"), "export function alpha() {}\nalpha();\n").unwrap();
    let data = fixture.path().join("data");
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", &json!({"projectRulesEnabled":false,"hooksEnabled":false,
        "skillsEnabled":false,"fileReadCacheEnabled":false,"directoryReadCacheEnabled":false,
        "queryExecutionCacheEnabled":true,"readOnlyOutputReuseEnabled":false}).to_string()).unwrap();
    let request = json!({"prompt":"只读查询alpha符号三次后总结","workspace":root,"allowWrite":false,"outputFormat":"json","maxRounds":5}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke,identities=[];let queries=0,probes=0,requests=0;
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('explicit-synthetic-key');
            if(command==='code_intelligence')queries++;if(command==='capture_tool_identity')probes++;
            const result=original(command,args);
            if(command==='capture_tool_identity')return result.then(value=>{{identities.push({{request:requests,...value}});return value;}});
            return result;
        }};
        const identity=()=>invoke('capture_tool_identity',{{request:{{workspacePath:{root},kind:'index'}}}});
        await identity();await identity();const warmed=await identity();
        globalThis.fetch=async(url,init)=>{{
            requests++;
            const delta=requests%4!==0?{{tool_calls:[{{index:0,id:'symbol-'+requests,type:'function',
                function:{{name:'search_symbols',arguments:JSON.stringify({{query:'alpha'}})}}}}]}}:{{content:'alpha只读观察完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})
                +'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const first=await CodeGhostCore.runNativeHeadless({request});
        const before={{queries,probes,requests}};
        const next=await CodeGhostCore.runNativeHeadless({request},{{sessionId:first.payload.session.id}});
        return JSON.stringify({{first,warmed,identities,queries:before.queries,requests:before.requests,
            next:{{exitCode:next.exitCode,queries:queries-before.queries,probes:probes-before.probes,requests:requests-before.requests,
                cache:next.payload.toolCacheStats}}}});
    }})()"#, root=json!(root), request=json!(request));
    let result = tauri::async_runtime::block_on(evaluate_with_command_policy(&source, &data, Some(&root), false, false,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(20))).unwrap();
    assert_eq!(result["warmed"]["mode"], "lease", "{result}");
    assert_eq!(result["first"]["exitCode"], 0, "{result}");
    assert_eq!(result["queries"], 1, "{result}");
    assert_eq!(result["requests"], 4, "{result}");
    assert_eq!(result["next"]["exitCode"], 0, "{result}");
    assert_eq!(result["next"]["queries"], 0, "{result}");
    assert_eq!(result["next"]["requests"], 4, "{result}");
}

#[test]
fn native_index_requests_share_runtime_and_observe_real_writes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("source.ts"), "export function alpha() {}\nalpha();\n").unwrap();
    let source = r#"(async()=>{
        const query=request=>invoke('code_intelligence',{request});
        const first=await query({operation:'find_references',symbol:'alpha'});
        const symbols=await query({operation:'search_symbols',query:'alpha'});
        const second=await query({operation:'find_references',symbol:'alpha'});
        const parameters={path:'source.ts',content:'export function bravo() {}\nbravo();\n'};
        const fileTicket=await invoke('prepare_file_action',{operation:'write_file',parameters});
        await invoke('write_file',{...parameters,fileTicket});
        const stale=await query({operation:'find_references',symbol:'alpha'});
        const updated=await query({operation:'find_references',symbol:'bravo'});
        return JSON.stringify({first,symbols,second,stale,updated});
    })()"#;
    let value = tauri::async_runtime::block_on(evaluate_authorized(source,
        &directory.path().join("data"), Some(&root), true,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
    assert_eq!(value["first"]["total"], 2, "{value}");
    assert_eq!(value["first"]["items"][0]["is_definition"], true, "{value}");
    assert_eq!(value["first"]["items"][1]["is_definition"], false, "{value}");
    assert_eq!(value["first"]["items"], value["second"]["items"], "{value}");
    assert_eq!(value["symbols"]["items"][0]["name"], "alpha", "{value}");
    assert_eq!(value["stale"]["total"], 0, "{value}");
    assert_eq!(value["updated"]["total"], 2, "{value}");
    assert!(value["updated"]["index"]["snapshot_revision"].as_u64().unwrap()
        > value["first"]["index"]["snapshot_revision"].as_u64().unwrap());
    assert_eq!(std::fs::read_to_string(root.join("source.ts")).unwrap(), "export function bravo() {}\nbravo();\n");
}
