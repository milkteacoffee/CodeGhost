use super::*;
use std::{fs, process::{Command, Stdio}, time::Instant};

fn seed(root: &Path, budget: &str, output_price: f64) -> (PersistentKvStore, std::path::PathBuf) {
    let workspace = root.join("workspace");
    fs::create_dir_all(&workspace).unwrap();
    let store = PersistentKvStore::from_app_data(&root.join("data")).unwrap();
    store.set("codeghost.prefs.v1", r#"{"providerId":"qwen","model":"fixture"}"#).unwrap();
    store.set("codeghost.agent-settings.v1", r#"{"projectRulesEnabled":false,"hooksEnabled":false,"skillsEnabled":false,"autoVerifyAfterEdits":false}"#).unwrap();
    store.set("codeghost.model-routing.v1", r#"{"strategy":"standard","failoverEnabled":false,"providerOrder":["qwen"],"modelOrder":{}}"#).unwrap();
    store.set("codeghost.provider-config.v1", &json!({"providers":{"qwen":{"enabled":true,"baseUrl":"https://fixture.invalid/v1","protocol":"openai","models":["fixture"],
        "pricing":{"fixture":{"inputPerMillion":2,"outputPerMillion":output_price,"currency":"CNY"}}}}}).to_string()).unwrap();
    store.set("codeghost.usage-budget.v1", budget).unwrap();
    (store, workspace)
}
fn request_source(workspace: &Path, prompt: &str, resume: bool, tokens: Option<u64>, delay: u64) -> String {
    let request = json!({"prompt":prompt,"workspace":workspace,"outputFormat":"json","allowWrite":false,"maxRounds":1}).to_string();
    format!(r#"(async()=>{{
      const original=globalThis.invoke;
      globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture-only-budget-key'):original(command,args);
      await CodeGhostCore.initializeNativeCore();
      let requests=0;
      globalThis.fetch=async()=>{{
        requests++; __codeghostEmitEvent(JSON.stringify({{type:'budget-fixture-sent'}}));
        if({delay}) await new Promise(resolve=>setTimeout(resolve,{delay}));
        const usage={tokens};
        const payload={{choices:[{{delta:{{content:'合成预算验证结束，没有实际项目验证'}},finish_reason:'stop'}}],...(usage===null?{{}}:{{usage:{{prompt_tokens:usage,completion_tokens:1}}}})}};
        return new Response('data: '+JSON.stringify(payload)+'\n\ndata: [DONE]\n\n',{{headers:{{'content-type':'text/event-stream'}}}});
      }};
      const sessions=JSON.parse(await invoke('persistent_kv_get',{{key:'codeghost.sessions'}})||'{{"work":[]}}');
      const options={resume}?{{sessionId:sessions.work[0].id}}:{{}};
      const result=await CodeGhostCore.runNativeHeadless({request},options);
      await CodeGhostCore.flushNativeCore();
      return JSON.stringify({{requests,result}});
    }})()"#, tokens=tokens.map_or("null".into(), |number| number.to_string()), request=json!(request))
}
fn run_source(root: &Path, workspace: &Path, source: &str) -> Value {
    let sink: EventSink = Arc::new(|_| Ok(()));
    tauri::async_runtime::block_on(evaluate_with_events(source, &root.join("data"), Some(workspace), false, false, Arc::new(AtomicBool::new(false)), Duration::from_secs(15), Some(sink))).unwrap()
}

#[test]
fn native_budget_task_identity_survives_quickjs_restart_and_new_task_is_independent() {
    let directory = tempfile::tempdir().unwrap();
    let (store, workspace) = seed(directory.path(), r#"{"daily":10,"task":1}"#, 6.0);
    let first = run_source(directory.path(), &workspace, &request_source(&workspace, "独立合成任务", false, Some(1_000_000), 0));
    assert_eq!(first["requests"], 1, "{first}");
    assert_eq!(first["result"]["success"], true, "{first}");
    let resumed = run_source(directory.path(), &workspace, &request_source(&workspace, "继续", true, Some(10), 0));
    assert_eq!(resumed["requests"], 0, "{resumed}");
    assert_eq!(resumed["result"]["success"], false, "{resumed}");
    assert!(resumed["result"]["text"].as_str().unwrap().contains("单任务成本"));
    let fresh = run_source(directory.path(), &workspace, &request_source(&workspace, "开始新任务，只回复收到", true, Some(10), 0));
    assert_eq!(fresh["requests"], 1, "{fresh}");
    assert_eq!(fresh["result"]["success"], true, "{fresh}");
    let state: Value = serde_json::from_str(&store.get("codeghost.usage-reservations.v1").unwrap().unwrap()).unwrap();
    assert_eq!(state["requests"].as_array().unwrap().len(), 2);
    assert_ne!(state["requests"][0]["taskId"], state["requests"][1]["taskId"]);
    let ledger: Value = serde_json::from_str(&store.get("codeghost.usage-ledger.v1").unwrap().unwrap()).unwrap();
    assert_eq!(ledger["budgetReceipts"].as_array().unwrap().len(), 2);
}

#[test]
fn native_budget_explicit_zero_input_is_not_replaced_by_estimated_usage() {
    let directory = tempfile::tempdir().unwrap();
    let (store, workspace) = seed(directory.path(), r#"{"daily":10}"#, 6.0);
    let first = run_source(directory.path(), &workspace, &request_source(&workspace, "明确零输入合成用量", false, Some(0), 0));
    assert_eq!(first["requests"], 1, "{first}");
    assert_eq!(first["result"]["success"], true, "{first}");
    let ledger: Value = serde_json::from_str(&store.get("codeghost.usage-ledger.v1").unwrap().unwrap()).unwrap();
    assert_eq!(ledger["entries"][0]["inputTokens"], 0);
    assert_eq!(ledger["entries"][0]["estimatedRequests"], 0);
    let state: Value = serde_json::from_str(&store.get("codeghost.usage-reservations.v1").unwrap().unwrap()).unwrap();
    assert_eq!(ledger["entries"][0]["cost"], state["requests"][0]["cost"]);
}

#[test]
fn native_budget_missing_usage_remains_uncertain_after_runtime_restart() {
    let directory = tempfile::tempdir().unwrap();
    let (store, workspace) = seed(directory.path(), r#"{"daily":10}"#, 6.0);
    let first = run_source(directory.path(), &workspace, &request_source(&workspace, "合成缺失用量", false, None, 0));
    assert_eq!(first["requests"], 1);
    assert_eq!(first["result"]["success"], true, "{first}");
    let next = run_source(directory.path(), &workspace, &request_source(&workspace, "新任务", false, Some(10), 0));
    assert_eq!(next["requests"], 0, "{next}");
    assert_eq!(next["result"]["success"], false);
    let state: Value = serde_json::from_str(&store.get("codeghost.usage-reservations.v1").unwrap().unwrap()).unwrap();
    assert_eq!(state["requests"][0]["status"], "uncertain");
    assert!(state["requests"][0]["reserved"].as_f64().unwrap() > 0.0);
}

#[test]
#[ignore = "仅由真实跨进程预算回归启动"]
fn native_budget_child() {
    let root = std::path::PathBuf::from(std::env::var_os("CODEGHOST_BUDGET_NATIVE_TEST_ROOT").unwrap());
    let label = std::env::var("CODEGHOST_BUDGET_NATIVE_TEST_LABEL").unwrap();
    let workspace = root.join("workspace");
    let source = request_source(&workspace, "跨进程合成预算", false, Some(10), if label == "first" { 2000 } else { 0 });
    let marker = root.join(format!("sent-{label}"));
    let sink: EventSink = Arc::new(move |raw| { if raw.contains("budget-fixture-sent") { fs::write(&marker, "sent").map_err(|error| error.to_string())?; } Ok(()) });
    let result = tauri::async_runtime::block_on(evaluate_with_events(&source, &root.join("data"), Some(&workspace), false, false, Arc::new(AtomicBool::new(false)), Duration::from_secs(12), Some(sink))).unwrap();
    fs::write(root.join(format!("result-{label}.json")), result.to_string()).unwrap();
}

#[test]
fn native_budget_separate_processes_use_production_reservations_without_double_spend() {
    let directory = tempfile::tempdir().unwrap();
    let (store, _) = seed(directory.path(), r#"{"daily":1.5}"#, 200.0);
    let launch = |label: &str| Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "js_runtime::budget_tests::native_budget_child", "--ignored", "--nocapture"])
        .env("CODEGHOST_BUDGET_NATIVE_TEST_ROOT", directory.path()).env("CODEGHOST_BUDGET_NATIVE_TEST_LABEL", label)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let mut first = launch("first");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !directory.path().join("sent-first").exists() {
        if first.try_wait().unwrap().is_some() || Instant::now() >= deadline {
            let _ = first.kill(); let output = first.wait_with_output().unwrap();
            panic!("首进程未发起预约请求：{} {}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let second = launch("second");
    for child in [second, first] { let output = child.wait_with_output().unwrap(); assert!(output.status.success(), "{} {}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr)); }
    let read = |label| serde_json::from_str::<Value>(&fs::read_to_string(directory.path().join(format!("result-{label}.json"))).unwrap()).unwrap();
    let first = read("first"); let second = read("second");
    assert_eq!(first["requests"], 1); assert_eq!(first["result"]["success"], true, "{first}");
    assert_eq!(second["requests"], 0); assert_eq!(second["result"]["success"], false, "{second}");
    assert!(!directory.path().join("sent-second").exists());
    let state: Value = serde_json::from_str(&store.get("codeghost.usage-reservations.v1").unwrap().unwrap()).unwrap();
    assert_eq!(state["requests"].as_array().unwrap().len(), 1);
    assert_eq!(state["requests"][0]["status"], "settled");
    let ledger: Value = serde_json::from_str(&store.get("codeghost.usage-ledger.v1").unwrap().unwrap()).unwrap();
    assert_eq!(ledger["budgetReceipts"].as_array().unwrap().len(), 1);
}
