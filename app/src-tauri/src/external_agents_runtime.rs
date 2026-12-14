//! 官方 CLI 生命周期复用桌面托管进程与跨进程项目锁；退出码不代替工程验收。
use crate::{processes::{self, ProcessSnapshot, ProcessState}, system_resources::ResourceState};
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex, OnceLock}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use super::config::{AgentConfig, resolve_program, task_args};

struct Run { process_id: String, workspace: PathBuf, lease: Option<String>, locks: PathBuf, sequence: u32,
    deadline: Instant, timed_out: bool, probe: bool, usage: Option<Arc<crate::external_usage_collector::Collector>> }
struct Runtime { processes: ProcessState, resources: ResourceState, runs: Mutex<HashMap<String, Run>> }
static RUNTIME: OnceLock<Runtime> = OnceLock::new();
const TASK_SECONDS: u64 = 600;
const PROBE_SECONDS: u64 = 10;
const MAX_RUNS: usize = 16;

fn runtime() -> &'static Runtime {
    RUNTIME.get_or_init(|| Runtime { processes: ProcessState::default(), resources: ResourceState::new(), runs: Mutex::new(HashMap::new()) })
}

fn project(root: &Path) -> Result<PathBuf, String> {
    let path = root.canonicalize().map_err(|_| "CLI 项目目录不可用")?;
    if !path.is_dir() { return Err("CLI 工作区必须是目录".into()); }
    Ok(path)
}

pub fn start(data: &Path, root: &Path, config: &AgentConfig, prompt: Option<&str>, session_key: Option<&str>) -> Result<Value, String> {
    let root = project(root)?;
    let (program, mut prefix) = resolve_program(config, &root)?;
    prefix.extend(match prompt { Some(prompt) => task_args(config, prompt)?, None => vec!["--version".into()] });
    let runtime = runtime();
    let mut runs = runtime.runs.lock().map_err(|_| "CLI 运行记录不可用")?;
    if runs.len() >= MAX_RUNS {
        let ended = runs.iter().filter(|(_, run)| run.lease.is_none())
            .filter_map(|(id, run)| processes::managed_snapshot(&runtime.processes, &run.process_id).ok()
                .filter(|snapshot| !snapshot.running).map(|_| id.clone())).collect::<Vec<_>>();
        for id in ended {
            if let Some(run) = runs.remove(&id) { processes::forget_managed(&runtime.processes, &run.process_id)?; }
        }
    }
    if runs.len() >= MAX_RUNS { return Err("CLI 运行数量已达上限，请先停止已有任务".into()); }
    let mut random = [0_u8; 16]; getrandom::fill(&mut random).map_err(|_| "无法创建CLI运行身份，未启动任务")?;
    let id = random.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let locks = data.join("workspace-locks");
    let lease = if prompt.is_some() { Some(crate::workspace_lock::acquire_session(&locks, &root.to_string_lossy(), false, None, session_key)?) } else { None };
    let structured = matches!(config.kind.command(), "codex" | "claude" | "gemini" | "qwen");
    let prepared_usage = (|| -> Result<_, String> { Ok(if prompt.is_some() && structured {
        use sha2::{Digest, Sha256};
        let stream = crate::external_usage::Stream::new(id.clone(), config.kind.command().into(), format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes())),
            SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "系统时间无效")?.as_secs())?;
        Some(crate::external_usage_collector::Collector::new(data, stream)?)
    } else { None }) })();
    let usage = match prepared_usage { Ok(value) => value, Err(error) => {
        if let Some(lease) = &lease { crate::workspace_lock::release_in(&locks, lease)?; } return Err(error);
    } };
    let observer: Option<processes::CaptureObserver> = usage.as_ref().map(|collector| {
        let collector = collector.clone(); Arc::new(move |bytes: &[u8], eof: bool, clean: bool| collector.capture(bytes, eof, clean)) as processes::CaptureObserver
    });
    let result = processes::start_managed_process_observed(&runtime.processes, &runtime.resources,
        &program.to_string_lossy(), prefix, root.clone(), observer);
    let snapshot = match result {
        Ok(value) => value,
        Err(error) => { if let Some(usage) = &usage { usage.exited(None); usage.capture(&[], true, false); }
            if let Some(lease) = lease { crate::workspace_lock::release_in(&locks, &lease)?; } return Err(error); }
    };
    processes::close_managed_input(&runtime.processes, &snapshot.id)?;
    runs.insert(id.clone(), Run { process_id: snapshot.id.clone(), workspace: root, lease, locks, sequence: 1,
        deadline: Instant::now() + Duration::from_secs(if prompt.is_some() { TASK_SECONDS } else { PROBE_SECONDS }),
        timed_out: false, probe: prompt.is_none(), usage });
    let ticket = id.clone();
    if std::thread::Builder::new().name("codeghost-official-cli".into()).spawn(move || monitor(ticket)).is_err() {
        if let Some(run) = runs.get_mut(&id) { refresh(runtime, run, true)?; }
        return Err("CLI 监测线程未能启动，进程已停止".into());
    }
    Ok(json!({ "runId": id, "sequence": 1, "snapshot": snapshot, "timedOut": false, "probe": prompt.is_none(), "outputOmitted": false }))
}

fn monitor(id: String) {
    loop {
        std::thread::sleep(Duration::from_millis(500));
        let runtime = runtime();
        let Ok(mut runs) = runtime.runs.lock() else { return; };
        let Some(run) = runs.get_mut(&id) else { return; };
        match refresh(runtime, run, false) {
            Ok(snapshot) if !snapshot.running => return,
            Ok(_) => {},
            // 停止未确认时保留项目锁，拒绝以超时为由放行另一写入任务。
            Err(_) if Instant::now() > run.deadline + Duration::from_secs(30) => return,
            Err(_) => {},
        }
    }
}

fn refresh(runtime: &Runtime, run: &mut Run, stop: bool) -> Result<ProcessSnapshot, String> {
    let expired = Instant::now() >= run.deadline;
    let current = processes::managed_snapshot(&runtime.processes, &run.process_id)?;
    let snapshot = if current.running && (stop || expired) {
        if expired { run.timed_out = true; }
        processes::stop_managed(&runtime.processes, &run.process_id)?
    } else { current };
    if !snapshot.running {
        if let Some(usage) = &run.usage { usage.exited(snapshot.exit_code); }
        if let Some(lease) = &run.lease { crate::workspace_lock::release_in(&run.locks, lease)?; run.lease = None; }
    }
    Ok(snapshot)
}

pub fn observe(root: &Path, id: &str, stop: bool) -> Result<Value, String> {
    let root = project(root)?;
    let runtime = runtime();
    let mut runs = runtime.runs.lock().map_err(|_| "CLI 运行记录不可用")?;
    let run = runs.get_mut(id).filter(|run| run.workspace == root).ok_or("CLI 任务不属于此项目或此运行宿主；不能从历史 PID 恢复控制")?;
    let mut snapshot = refresh(runtime, run, stop)?;
    run.sequence = run.sequence.checked_add(1).ok_or("CLI 回执序号超出范围")?;
    let output_omitted = snapshot.stdout.chars().count() > 16000;
    snapshot.stdout = tail(&snapshot.stdout, 16000);
    snapshot.stderr = tail(&snapshot.stderr, 16000);
    Ok(json!({ "runId": id, "sequence": run.sequence, "snapshot": snapshot, "timedOut": run.timed_out, "probe": run.probe, "outputOmitted": output_omitted,
        "usage":run.usage.as_ref().and_then(|usage| usage.snapshot()), "usagePersisted":run.usage.as_ref().is_some_and(|usage| usage.persisted()) }))
}

fn tail(value: &str, limit: usize) -> String {
    let offset = value.char_indices().rev().nth(limit).map_or(0, |(index, character)| index + character.len_utf8());
    value[offset..].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cli_stream_receipts_survive_output_tail_and_reopen_without_prompts_or_financial_ledger() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path().join("project"); std::fs::create_dir(&root).unwrap();
        let script = directory.path().join("stream.mjs");
        std::fs::write(&script, r#"console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:90,output_tokens:2}}));
          for(let i=0;i<5000;i++)console.log('ordinary-tool-output-'.repeat(10));
          console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:20,cached_input_tokens:10,output_tokens:1}}));"#).unwrap();
        let config = AgentConfig { kind: super::super::config::AgentKind::Codex, program: script.to_string_lossy().into(), model: "synthetic-model".into() };
        let started = start(directory.path(), &root, &config, Some("synthetic-private-prompt"), None).unwrap(); let id = started["runId"].as_str().unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let current = loop { let value = observe(&root, id, false).unwrap();
            if value["snapshot"]["running"] == false && value["usage"]["stdoutComplete"] == true && value["usagePersisted"] == true { break value; }
            assert!(Instant::now() < deadline); std::thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(current["outputOmitted"], true); assert!(!current["snapshot"]["stdout"].as_str().unwrap().contains("input_tokens\":100"));
        assert_eq!(current["usage"]["samples"], 2); assert_eq!(current["usage"]["inputTokens"], 120); assert_eq!(current["usage"]["readTokens"], 100);
        let disk = crate::persistent_kv::PersistentKvStore::from_app_data(directory.path()).unwrap();
        let history = crate::external_usage_store::history(&disk).unwrap(); let row = history.runs.iter().find(|row| row.run_id == id).unwrap();
        assert_eq!(row.input_tokens, 120); assert!(!row.partial());
        let raw = disk.get(crate::external_usage_store::KEY).unwrap().unwrap(); assert!(!raw.contains("ordinary-tool-output") && !raw.contains("synthetic-private-prompt") && !raw.contains("synthetic-model"));
        assert_eq!(disk.get("codeghost.usage-ledger.v1").unwrap(), None);
        let _ = observe(&root, id, false).unwrap(); assert_eq!(crate::external_usage_store::history(&disk).unwrap().runs[0].samples, 2);
    }
    #[test]
    fn broken_usage_storage_does_not_kill_cli_clear_history_or_claim_saved_counts() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path().join("project"); std::fs::create_dir(&root).unwrap();
        let disk = crate::persistent_kv::PersistentKvStore::from_app_data(directory.path()).unwrap(); disk.set(crate::external_usage_store::KEY, "{broken").unwrap();
        let script = directory.path().join("stream.mjs"); std::fs::write(&script,
            "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:5,output_tokens:2}}))").unwrap();
        let config = AgentConfig { kind: super::super::config::AgentKind::Codex, program: script.to_string_lossy().into(), model: String::new() };
        let started = start(directory.path(), &root, &config, Some("synthetic"), None).unwrap(); let id = started["runId"].as_str().unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let current = loop { let value = observe(&root, id, false).unwrap(); if value["snapshot"]["running"] == false && value["usage"]["stdoutComplete"] == true { break value; }
            assert!(Instant::now() < deadline); std::thread::sleep(Duration::from_millis(50)); };
        assert_eq!(current["snapshot"]["exit_code"], 0); assert_eq!(current["usage"]["inputTokens"], 10); assert_eq!(current["usagePersisted"], false);
        assert_eq!(disk.get(crate::external_usage_store::KEY).unwrap().as_deref(), Some("{broken"));
    }
    #[test]
    fn bounded_output_preserves_unicode_and_timeout_waits_for_exit() {
        assert_eq!(tail("中文与abc", 4), "与abc");
        assert_eq!(tail("", 10), "");
        assert_eq!(tail("中文", 20), "中文");
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("project"); std::fs::create_dir(&root).unwrap();
        let script = directory.path().join("timeout.mjs"); std::fs::write(&script, "process.stdin.resume();process.stdin.on('end',()=>{console.log('received EOF');setInterval(()=>{},1000)})").unwrap();
        let config = AgentConfig { kind: super::super::config::AgentKind::Codex, program: script.to_string_lossy().into(), model: String::new() };
        let result = start(directory.path(), &root, &config, Some("fixture"), None).unwrap();
        let id = result["runId"].as_str().unwrap();
        {
            let mut runs = runtime().runs.lock().unwrap();
            runs.get_mut(id).unwrap().deadline = Instant::now();
        }
        let stopped = observe(&root, id, false).unwrap();
        assert_eq!(result["sequence"], 1);
        assert_eq!(stopped["sequence"], 2);
        assert_eq!(observe(&root, id, false).unwrap()["sequence"], 3);
        assert_eq!(stopped["timedOut"], true);
        assert_eq!(stopped["snapshot"]["running"], false);
        assert!(project(&directory.path().join("missing")).is_err());
        assert!(project(&script).is_err());
    }
}
