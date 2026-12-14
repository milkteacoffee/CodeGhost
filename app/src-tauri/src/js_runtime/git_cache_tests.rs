use super::*;

#[cfg(windows)]
#[test]
fn task_p_native_agent_reuses_git_queries_and_invalidates_external_writes() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("source.ts"), "export const alpha = 1;\n").unwrap();
    for args in [vec!["-c", "init.defaultBranch=main", "-c", "init.templateDir=", "init", "--quiet"],
        vec!["add", "source.ts"], vec!["commit", "--quiet", "-m", "fixture initial"]] {
        let output = crate::git_tools::readonly_git_command(&root)
            .args(["-c", "user.name=Fixture", "-c", "user.email=fixture@codeghost.local",
                "-c", "commit.gpgsign=false", "-c", "core.hooksPath=disabled-hooks",
                "-c", "core.attributesfile=disabled-attributes"]).env("GIT_ATTR_NOSYSTEM", "1")
            .args(args).output().unwrap();
        assert!(output.status.success(), "{:?}", output);
    }
    let data = fixture.path().join("data");
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", &json!({"projectRulesEnabled":false,"hooksEnabled":false,
        "skillsEnabled":false,"fileReadCacheEnabled":false,"directoryReadCacheEnabled":false,
        "queryExecutionCacheEnabled":true,"readOnlyOutputReuseEnabled":false}).to_string()).unwrap();
    let request = json!({"prompt":"只读查询Git四种信息，各两次后总结","workspace":root,"allowWrite":false,
        "outputFormat":"json","maxRounds":10}).to_string();
    let source = format!(r#"(async()=>{{
        const original=invoke,counts={{}},statuses=[];let requests=0;
        const tools=['git_status','git_diff','git_list_files','git_list_branches'];
        globalThis.invoke=(command,args)=>{{
            if(command==='get_api_key')return Promise.resolve('explicit-synthetic-key');
            if(tools.includes(command))counts[command]=(counts[command]||0)+1;
            const result=original(command,args);
            return command==='git_status'?result.then(value=>{{statuses.push(value);return value;}}):result;
        }};
        const identity=()=>original('capture_tool_identity',{{request:{{workspacePath:{root},kind:'git',repoPath:'.'}}}});
        await identity();await identity();const warmed=await identity();
        globalThis.fetch=async(url,init)=>{{
            const step=requests++%9;
            const delta=step<8?{{tool_calls:[{{index:0,id:'git-'+requests,type:'function',
                function:{{name:tools[Math.floor(step/2)],arguments:'{{}}'}}}}]}}:{{content:'Git只读观察完成'}};
            return new Response('data: '+JSON.stringify({{choices:[{{delta}}],usage:{{prompt_tokens:1,completion_tokens:1}}}})
                +'\n\ndata: [DONE]\n\n',{{headers:{{'Content-Type':'text/event-stream'}}}});
        }};
        const first=await CodeGhostCore.runNativeHeadless({request});
        const initial={{...counts}};
        const second=await CodeGhostCore.runNativeHeadless({request},{{sessionId:first.payload.session.id}});
        const stable={{...counts}};
        const write=await original('write_file',{{path:'source.ts',content:'export const bravo = 2;\n'}});
        const third=await CodeGhostCore.runNativeHeadless({request},{{sessionId:first.payload.session.id}});
        return JSON.stringify({{warmed,exitCodes:[first.exitCode,second.exitCode,third.exitCode],initial,stable,counts,statuses,requests,write}});
    }})()"#, request=json!(request), root=json!(root));
    let result = tauri::async_runtime::block_on(evaluate_with_command_policy(&source, &data, Some(&root), true, false,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(30))).unwrap();
    assert_eq!(result["exitCodes"], json!([0, 0, 0]), "{result}");
    assert_eq!(result["warmed"]["mode"], "lease", "{result}");
    for tool in ["git_status", "git_diff", "git_list_files", "git_list_branches"] {
        assert_eq!(result["initial"][tool], 1, "{result}");
        assert_eq!(result["stable"][tool], 1, "{result}");
        assert_eq!(result["counts"][tool], 2, "{result}");
    }
    assert_eq!(result["requests"], 27, "{result}");
    assert_eq!(result["write"]["success"], true, "{result}");
    assert_eq!(result["statuses"][0]["data"]["is_clean"], true, "{result}");
    assert_eq!(result["statuses"][1]["data"]["is_clean"], false, "{result}");
}
