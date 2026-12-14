use super::{config::*, *};
use serde_json::json;
use std::path::Path;

fn config(kind: AgentKind) -> AgentConfig { AgentConfig { kind, program: String::new(), model: String::new() } }

#[test]
fn configs_validate_identity_and_preserve_unknown_or_broken_data() {
    assert!(read_configs(None).unwrap().is_empty());
    for raw in ["null", "{}", "broken", "[{\"kind\":\"unknown\",\"program\":\"\",\"model\":\"\"}]"] {
        assert!(read_configs(Some(raw)).is_err());
    }
    let configs = vec![config(AgentKind::Codex), config(AgentKind::Claude), config(AgentKind::Gemini), config(AgentKind::Qwen), config(AgentKind::Kimi),
        config(AgentKind::Zcode), config(AgentKind::Copilot)];
    assert_eq!(read_configs(Some(&serde_json::to_string(&configs).unwrap())).unwrap(), configs);
    assert!(read_configs(Some(&serde_json::to_string(&vec![configs[0].clone(); 2]).unwrap())).is_err());
    assert!(read_configs(Some(&serde_json::to_string(&vec![configs[0].clone(); 8]).unwrap())).is_err());
    for program in ["relative.exe".into(), "\n".into(), "x".repeat(2049)] {
        assert!(AgentConfig { program, ..config(AgentKind::Codex) }.validate().is_err());
    }
    for model in ["--dangerous".into(), "bad\nmodel".into(), "x".repeat(201)] {
        assert!(AgentConfig { model, ..config(AgentKind::Codex) }.validate().is_err());
    }
}

#[test]
fn task_arguments_do_not_interpret_prompt_or_enable_bypass() {
    let prompt = "--dangerously-bypass-approvals-and-sandbox $(echo secret) `whoami` & 中文";
    for kind in [AgentKind::Codex, AgentKind::Claude, AgentKind::Gemini, AgentKind::Qwen] {
        let mut item = config(kind); item.model = "fixture-model".into();
        let args = task_args(&item, prompt).unwrap();
        assert_eq!(args.last().unwrap(), prompt);
        assert!(args.windows(2).any(|pair| pair == ["--model", "fixture-model"]));
        assert!(!args[..args.len()-1].iter().any(|item| item.contains("dangerous") || item == "yolo" || item == "bypassPermissions"));
        for invalid in ["".into(), "  ".into(), "bad\0task".into(), "x".repeat(64001)] { assert!(task_args(&item, &invalid).is_err()); }
        assert!(task_args(&item, &"字".repeat(16000)).is_ok());
    }
    let zcode = config(AgentKind::Zcode);
    assert_eq!(task_args(&zcode, "分析项目").unwrap(), ["--mode","build","--output-format","text","--prompt","分析项目"]);
    assert!(task_args(&AgentConfig { model:"unsupported".into(), ..zcode }, "test").is_err());
    let copilot=config(AgentKind::Copilot);
    assert_eq!(task_args(&copilot,"分析项目").unwrap(),["--prompt","分析项目"]);
    let pinned = AgentConfig { model: "fixture-model".into(), ..copilot };
    assert_eq!(task_args(&pinned, "test").unwrap(), ["--model", "fixture-model", "--prompt", "test"]);
    for kind in [AgentKind::Zcode,AgentKind::Copilot] {
        assert!(task_args(&config(kind)," --allow-all").is_err());
    }
    assert!(!task_args(&config(AgentKind::Claude),"test").unwrap().iter().any(|s|s=="--max-turns"));
    assert!(task_args(&config(AgentKind::Kimi), "修改文件").unwrap_err().contains("自动批准"));
}

#[test]
fn entry_resolver_handles_native_js_npm_and_rejects_escape() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let native = root.join("fixture.exe"); std::fs::write(&native, b"fixture").unwrap();
    assert_eq!(resolve_entry(&native, AgentKind::Codex).unwrap().0, native.canonicalize().unwrap());
    for extension in ["js", "mjs", "cjs"] {
        let script = root.join(format!("cli.{extension}")); std::fs::write(&script, "console.log('fixture')").unwrap();
        let (program, args) = resolve_entry(&script, AgentKind::Codex).unwrap();
        assert_eq!(program, Path::new("node")); assert_eq!(args.len(), 1);
    }
    for extension in ["bat", "ps1", "sh"] {
        assert!(resolve_entry(&root.join(format!("unsafe.{extension}")), AgentKind::Codex).is_err());
    }
    assert!(resolve_entry(&root.join("missing"), AgentKind::Codex).is_err());
    let wrapper = root.join("codex.cmd"); std::fs::write(&wrapper, "never execute this shell").unwrap();
    assert!(resolve_entry(&wrapper, AgentKind::Codex).is_err());
    let package = root.join("node_modules/@openai/codex"); std::fs::create_dir_all(&package).unwrap();
    std::fs::write(package.join("cli.js"), "console.log('version')").unwrap();
    for bin in [json!("cli.js"), json!({"codex":"cli.js"})] {
        std::fs::write(package.join("package.json"), json!({"bin":bin}).to_string()).unwrap();
        assert_eq!(resolve_entry(&wrapper, AgentKind::Codex).unwrap().1.len(), 1);
    }
    std::fs::write(package.join("package.json"), json!({"bin":"../../../fixture.exe"}).to_string()).unwrap();
    assert!(resolve_entry(&wrapper, AgentKind::Codex).unwrap_err().contains("超出"));
    assert!(resolve_program(&AgentConfig { program: root.join("missing.exe").to_string_lossy().into(), ..config(AgentKind::Codex) }, root).is_err());
    std::fs::write(package.join("package.json"), json!({"bin":"cycle.cmd"}).to_string()).unwrap();
    std::fs::write(package.join("cycle.cmd"), "never execute").unwrap();
    assert!(resolve_entry(&wrapper, AgentKind::Codex).is_err());
}

#[test]
fn ide_errors_keep_actionable_platform_guidance_and_hide_raw_upstream_content() {
    for (error, expected) in [
        ("仅连接本机", "仅连接本机"), ("安全与权限", "安全与权限"), ("未找到官方 CLI", "未找到"),
        ("自动批准", "授权"), ("配置已在另一端", "草稿保留"), ("不属于此项目", "未接管"),
        ("工作区锁失败", "项目"), ("raw upstream credential or local path", "不会自动重试"),
    ] { assert!(public_error(error).contains(expected)); }
    for value in [json!({"command":"unknown"}), json!({"command":"read","unexpected":true}), json!({"command":"start","kind":"codex"})] {
        assert!(serde_json::from_value::<Request>(value).is_err());
    }
}

#[test]
fn shared_configs_use_compare_exchange_and_block_unauthorized_remote_tasks() {
    let data = tempfile::tempdir().unwrap();
    let store = crate::persistent_kv::PersistentKvStore::from_app_data(data.path()).unwrap();
    let item = config(AgentKind::Codex);
    assert_eq!(execute(data.path(), None, Request::Read {}).unwrap()["configs"], json!([]));
    assert!(execute(data.path(), None, Request::Save { config: item.clone(), expected: None }).is_ok());
    assert!(execute(data.path(), None, Request::Save { config: item.clone(), expected: None }).is_err());
    assert!(execute(data.path(), None, Request::Save { config: item.clone(), expected: Some(item) }).is_ok());
    assert!(execute(data.path(), Some(data.path()), Request::Start { kind: AgentKind::Codex, prompt: "test".into(), session_key: None }).unwrap_err().contains("安全与权限"));
    store.compare_exchange("codeghost.model-egress.v1", None, Some("local-only")).unwrap();
    assert!(execute(data.path(), Some(data.path()), Request::Start { kind: AgentKind::Codex, prompt: "test".into(), session_key: Some("f".repeat(64)) }).unwrap_err().contains("仅连接本机"));
    assert!(execute(data.path(), Some(data.path()), Request::Status { run_id: "unknown".into() }).is_err());
}

#[test]
fn native_cli_fixture_is_project_bound_stoppable_and_holds_shared_write_lock() {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("data"); let root = directory.path().join("project"); let other = directory.path().join("other");
    std::fs::create_dir_all(&root).unwrap(); std::fs::create_dir_all(&other).unwrap();
    let script = directory.path().join("fixture.js");
    std::fs::write(&script, "process.stdin.resume();process.stdin.on('end',()=>{if(process.argv.includes('--version')){console.log('fixture-cli 1.0');}else{console.log('fixture task');setInterval(()=>{},1000)}})").unwrap();
    let item = AgentConfig { program: script.to_string_lossy().into(), ..config(AgentKind::Codex) };
    let key = "a".repeat(64);
    let run = runtime::start(&data, &root, &item, Some("check"), Some(&key)).unwrap();
    let acquire_other = || crate::workspace_lock::acquire_session(&data.join("workspace-locks"), &other.to_string_lossy(), false, None, Some(&key));
    assert!(acquire_other().unwrap_err().contains("会话"));
    let id = run["runId"].as_str().unwrap();
    assert!(runtime::observe(&other, id, false).is_err());
    assert!(crate::workspace_lock::acquire_native(&data.join("workspace-locks"), &root.to_string_lossy(), false, None).is_err());
    assert_eq!(runtime::observe(&root, id, true).unwrap()["snapshot"]["running"], false);
    let lease = crate::workspace_lock::acquire_native(&data.join("workspace-locks"), &root.to_string_lossy(), false, None).unwrap();
    crate::workspace_lock::release_in(&data.join("workspace-locks"), &lease).unwrap();
    let next = acquire_other().unwrap();
    assert!(runtime::start(&data, &root, &item, Some("check"), Some(&key)).unwrap_err().contains("会话"));
    crate::workspace_lock::release_in(&data.join("workspace-locks"), &next).unwrap();
    let probe = runtime::start(&data, &root, &item, None, None).unwrap();
    let id = probe["runId"].as_str().unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let result = runtime::observe(&root, id, false).unwrap();
        if result["snapshot"]["running"] == false {
            assert_eq!(result["snapshot"]["exit_code"], 0, "{result}");
            break;
        }
        assert!(std::time::Instant::now() < deadline); std::thread::sleep(std::time::Duration::from_millis(50));
    }
}
