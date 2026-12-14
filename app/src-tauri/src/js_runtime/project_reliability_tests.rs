use super::*;

fn journey(mode: &str) -> (Value, tempfile::TempDir) {
    let fixture = if mode == "workers" {
        tempfile::tempdir_in(std::env::var("CODEGHOST_TEST_SANDBOX_ROOT").expect("指定独立自有项目夹具根")).unwrap()
    } else { tempfile::tempdir().unwrap() };
    let root = fixture.path().join("workspace");
    std::fs::create_dir_all(root.join("lib")).unwrap();
    std::fs::create_dir_all(root.join("test")).unwrap();
    std::fs::write(root.join("package.json"), r#"{"name":"isolated-project-fixture","scripts":{"test":"node --test test/sum.test.cjs"}}"#).unwrap();
    std::fs::write(root.join("lib/sum.cjs"), "exports.sum = (first, second) => first - second;\n").unwrap();
    std::fs::write(root.join("test/sum.test.cjs"), "const assert = require('node:assert/strict'); assert.equal(require('../lib/sum.cjs').sum(2, 3), 5);\n").unwrap();
    let data = fixture.path().join("data");
    let store = PersistentKvStore::from_app_data(&data).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"fixture-project"}"#).unwrap();
    store.set("codeghost.provider-config.v1", r#"{"providers":{"qwen":{"enabled":true,"protocol":"openai","baseUrl":"https://project-journey-fixture.invalid/v1","models":["fixture-project"]}}}"#).unwrap();
    store.set("codeghost.model-routing.v1", r#"{"strategy":"standard","failoverEnabled":false}"#).unwrap();
    store.set("codeghost.agent-settings.v1", r#"{"hooksEnabled":false,"skillsEnabled":false,"projectRulesEnabled":false}"#).unwrap();
    let request = json!({"prompt":"读取这个项目，修改加法实现并完善测试，运行测试、修复失败后再验证，不能只给建议", "workspace":root.to_string_lossy(), "allowWrite":true,"outputFormat":"json","maxRounds":12}).to_string();
    let source = format!(r#"(async()=>{{
  const original=invoke, mode={mode};
  const requests=[], executed=[], replies=[];
  globalThis.invoke=async(command,args)=>{{
    if(command==='get_api_key') return 'explicit-project-fixture-key';
    if(['write_file','replace_text','exec_command','read_file'].includes(command)) executed.push({{command,args}});
    const value=await original(command,args);
    if(command==='exec_command') replies.push(value);
    return value;
  }};
  const event=value=>'data: '+JSON.stringify(value)+'\n\n';
  const tool=(id,name,args)=>({{id,name,args}});
  const tools=(calls,complete=true)=>new Response(event({{choices:[{{delta:{{tool_calls:calls.map((call,index)=>({{index,id:call.id,function:{{name:call.name,arguments:JSON.stringify(call.args)}}}}))}},...(complete?{{finish_reason:'tool_calls'}}:{{}})}}]}})+(complete?'data: [DONE]\n\n':''),{{headers:{{'content-type':'text/event-stream'}}}});
  globalThis.fetch=async(url,init)=>{{
    if(!String(url).startsWith('https://project-journey-fixture.invalid/'))throw Error('Unapproved network');
    const body=JSON.parse(init.body);requests.push(body);const index=requests.length;
    if(index===1)return tools([tool('read-project','read_files',{{files:[{{path:'package.json'}},{{path:'lib/sum.cjs'}},{{path:'test/sum.test.cjs'}}]}})]);
    if(mode==='after-write'&&index===2)return tools([tool('accepted-write','write_file',{{path:'lib/sum.cjs',content:'exports.sum = (first, second) => first + second;\n'}})]);
    if(index===2||(mode!=='recover'&&mode!=='workers'&&index===3))return tools([tool('discarded','write_file',{{path:'must-not-exist.txt',content:'discard this unfinished call'}})],false);
    if(mode==='workers'&&index===3){{
      const edits=[['lib/sum.cjs','exports.sum = (first, second) => first * second;\n'],
        ['test/sum.test.cjs',"const {{ test }} = require('node:test');const assert=require('node:assert/strict');const {{sum}}=require('../lib/sum.cjs');test('positive and negative',()=>{{assert.equal(sum(2,3),5);assert.equal(sum(-2,3),1)}});"]];
      const source="const cp=require('child_process');Promise.all("+JSON.stringify(edits)+".map(([file,content])=>new Promise((resolve,reject)=>{{const child=cp.spawn(process.execPath,['-e',\"require('fs').writeFileSync(\"+JSON.stringify(file)+','+JSON.stringify(content)+')'],{{stdio:'pipe'}});let stderr='';child.stderr.on('data',data=>stderr+=data);child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error(stderr)))}}))).catch(error=>{{console.error(error);process.exitCode=1}});";
      return tools([tool('write-by-children','exec_command',{{cmd:'node',args:['-e',source],timeout_secs:15}})]);
    }}
    if(mode==='workers'&&index===5){{
      const child="require('fs').writeFileSync('lib/sum.cjs',"+JSON.stringify('exports.sum = (first, second) => first + second;\n')+")";
      const source="const cp=require('child_process');const child=cp.spawnSync(process.execPath,['-e',"+JSON.stringify(child)+"],{{encoding:'utf8'}});if(child.status!==0)throw Error(JSON.stringify(child));";
      return tools([tool('repair-by-child','exec_command',{{cmd:'node',args:['-e',source],timeout_secs:15}})]);
    }}
    if(index===3)return tools([
      tool('write-code','write_file',{{path:'lib/sum.cjs',content:'exports.sum = (first, second) => first * second;\n'}}),
      tool('write-test','write_file',{{path:'test/sum.test.cjs',content:"const {{ test }} = require('node:test');\nconst assert = require('node:assert/strict');\nconst {{ sum }} = require('../lib/sum.cjs');\ntest('adds positive and negative numbers', () => {{ assert.equal(sum(2, 3), 5); assert.equal(sum(-2, 3), 1); }});\n"}})]);
    if(index===4||index===6)return tools([tool('verify-'+index,'exec_command',{{cmd:'node',args:['--test','test/sum.test.cjs'],verification:true,timeout_secs:15}})]);
    if(index===5)return tools([tool('repair-code','write_file',{{path:'lib/sum.cjs',content:'exports.sum = (first, second) => first + second;\n'}})]);
    return new Response(event({{choices:[{{delta:{{content:'已完成两个项目文件的修改，失败测试已修复，真实 Node 测试通过。'}},finish_reason:'stop'}}]}})+'data: [DONE]\n\n',{{headers:{{'content-type':'text/event-stream'}}}});
  }};
  const result=await CodeGhostCore.runNativeHeadless({request});
  return JSON.stringify({{result,requests,executed,replies}});
}})()"#, mode=json!(mode), request=json!(request));
    let value = tauri::async_runtime::block_on(evaluate_with_command_policy(&source, &data, Some(&root), true,
        mode == "workers" || crate::command_sandbox::probe().available,
        Arc::new(AtomicBool::new(false)), Duration::from_secs(90))).unwrap();
    assert!(!root.join("must-not-exist.txt").exists(), "截断响应中的工具绝不能执行");
    (value, fixture)
}

#[test]
fn native_project_read_interrupt_edit_test_repair_verify_journey() {
    let (value, fixture) = journey("recover");
    assert_eq!(value["result"]["exitCode"], 0, "{value}");
    assert_eq!(value["requests"].as_array().unwrap().len(), 7, "{value}");
    let recovery = value["requests"][2]["messages"].as_array().unwrap();
    // 传输层已接管重连时原样重发，不能再由 Agent 追加第二轮本地恢复提示。
    assert_eq!(value["requests"][1]["messages"],value["requests"][2]["messages"],"中断的工具片段不能改变重连上下文");
    assert_eq!(value["requests"][1]["tools"],value["requests"][2]["tools"],"重连不能扩大工具范围");
    assert!(recovery.iter().any(|message| message["role"] == "tool" && message["content"].as_str().unwrap_or("").contains("sum.cjs")), "完整读取结果必须保留");
    assert!(!recovery.iter().any(|message| message["tool_call_id"] == "discarded"));
    assert_eq!(std::fs::read_to_string(fixture.path().join("workspace/lib/sum.cjs")).unwrap(), "exports.sum = (first, second) => first + second;\n");
    assert!(std::fs::read_to_string(fixture.path().join("workspace/test/sum.test.cjs")).unwrap().contains("negative numbers"));
    assert_eq!(value["replies"].as_array().unwrap().len(), 3, "局部失败、修复后局部通过、项目检查通过");
    assert_eq!(value["replies"][0]["exit_code"], 1, "第一次测试必须真实失败：{value}");
    assert_eq!(value["replies"][1]["exit_code"], 0, "修复后测试必须真实通过：{value}");
    assert_eq!(value["replies"][2]["exit_code"], 0);
    let last = &value["executed"].as_array().unwrap().last().unwrap()["args"];
    assert_eq!(last["cmd"], "npm");
    assert_eq!(last["args"],json!(["run","test"]));
    assert_eq!(value["result"]["payload"]["verification"]["status"],"passed");
    println!("EVIDENCE native project: local test failed and repaired, npm run test passed, 7 fixture requests");
}

#[test]
fn native_project_repeated_stream_failure_is_bounded() {
    let (value, _) = journey("repeat");
    assert_eq!(value["requests"].as_array().unwrap().len(), 3, "{value}");
    assert_eq!(value["result"]["exitCode"], 4, "流式运行错误应遵循CLI运行错误退出码：{value}");
    assert_eq!(value["result"]["success"], false);
    assert!(!value["executed"].as_array().unwrap().iter().any(|item| item["command"] == "write_file"));
}

#[test]
fn native_project_stream_failure_after_write_does_not_replay() {
    let (value, fixture) = journey("after-write");
    assert_eq!(value["requests"].as_array().unwrap().len(), 3, "{value}");
    assert_eq!(value["result"]["exitCode"], 4, "流式运行错误应遵循CLI运行错误退出码：{value}");
    assert_eq!(value["result"]["success"], false);
    assert_eq!(value["executed"].as_array().unwrap().iter().filter(|item| item["command"] == "write_file").count(), 1);
    assert!(std::fs::read_to_string(fixture.path().join("workspace/lib/sum.cjs")).unwrap().contains("first + second"));
}

#[test]
fn native_project_child_process_edit_fail_repair_and_verify_journey() {
    let (value, fixture) = journey("workers");
    assert_eq!(value["result"]["exitCode"], 0, "{value}");
    assert_eq!(value["requests"].as_array().unwrap().len(), 7, "{value}");
    assert!(!value["executed"].as_array().unwrap().iter().any(|item|
        item["command"] == "write_file" || item["command"] == "replace_text"));
    let replies = value["replies"].as_array().unwrap();
    assert_eq!(replies.len(), 5, "子进程改写、失败检查、子进程修复、成功检查、项目检查");
    assert_eq!(value["executed"].as_array().unwrap().last().unwrap()["args"]["args"],json!(["run","test"]));
    for (index, code) in [0, 1, 0, 0, 0].iter().enumerate() {
        assert_eq!(replies[index]["exit_code"], *code, "{value}");
    }
    assert!(std::fs::read_to_string(fixture.path().join("workspace/lib/sum.cjs")).unwrap().contains("first + second"));
    assert!(std::fs::read_to_string(fixture.path().join("workspace/test/sum.test.cjs")).unwrap().contains("negative"));
    println!("EVIDENCE sandbox project:3 actual reads -> 2 child process edits -> node test fails -> child process repair -> node test passes;7 fixture requests,0 real Provider requests");
}
