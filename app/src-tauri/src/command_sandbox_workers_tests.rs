use super::{spawn_sandboxed, SandboxedCommand};
use std::{path::Path, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

fn execute(project: &Path, cwd: &Path, script: &str, timeout_ms: u32, cancelled: Option<&AtomicBool>) -> super::SandboxedOutput {
    let node = std::env::var("CODEGHOST_TEST_NODE").expect("必须显式指定真实 Node");
    let args = vec!["-e".into(), script.into()];
    spawn_sandboxed(&SandboxedCommand { program: &node, args: &args, cwd,
        workspace: Some(project), resources: None, timeout_ms, max_output_chars: 16384,
        cancelled, env: &[] }).unwrap()
}

#[test]
fn owned_modify_project_supports_real_node_child_writes_without_outside_access() {
    let root = std::env::var("CODEGHOST_TEST_SANDBOX_ROOT").expect("必须显式指定独立夹具根");
    let directory = tempfile::tempdir_in(root).unwrap();
    let project = directory.path().join("project");
    let outside = directory.path().join("outside");
    let nested = project.join("src");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(project.join("existing.txt"), "before").unwrap();
    std::fs::write(outside.join("existing.txt"), "outside").unwrap();
    let before = super::workspace_labels::security_snapshot(&project).unwrap();
    let before_file = super::workspace_labels::security_snapshot(&project.join("existing.txt")).unwrap();
    let script = r#"
const fs=require('fs'), cp=require('child_process');
const child=cp.spawnSync(process.execPath,['-e',"const fs=require('fs');fs.writeFileSync('../existing.txt','child-after');fs.linkSync('../existing.txt','../existing-link.txt');fs.writeFileSync('new.txt','new')"],{encoding:'utf8'});
if(child.status!==0)throw Error(JSON.stringify(child));
for(const name of ['existing.txt','new.txt']){
  try{fs.writeFileSync('../../outside/'+name,'escaped');throw Error('OUTSIDE_WRITE_ALLOWED')}
  catch(error){if(!['EACCES','EPERM'].includes(error.code))throw error}
}
fs.writeFileSync(require('path').join(require('os').tmpdir(),'temporary.txt'),'temporary');
console.log('children-and-temp-ok');
"#;
    let output = execute(&project, &nested, script, 15000, None);
    assert_eq!(output.exit_code, Some(0), "{output:?}");
    assert!(output.execution_errors.is_empty(), "{output:?}");
    assert_eq!(std::fs::read_to_string(project.join("existing.txt")).unwrap(), "child-after");
    assert_eq!(std::fs::read_to_string(outside.join("existing.txt")).unwrap(), "outside");
    assert!(!outside.join("new.txt").exists());
    assert!(nested.join("new.txt").exists());
    assert_eq!(super::workspace_labels::security_snapshot(&project).unwrap(), before);
    assert_eq!(super::workspace_labels::security_snapshot(&project.join("existing.txt")).unwrap(), before_file);
    let targets = serde_json::to_string(&[project.join("existing.txt"), project.join("existing-link.txt"), nested.join("new.txt")]).unwrap();
    let verify = format!("const fs=require('fs');for(const file of {targets}){{try{{fs.writeFileSync(file,'escaped');throw Error('RESTORE_FAILED')}}catch(error){{if(!['EACCES','EPERM'].includes(error.code))throw error}}}}console.log('restored');");
    let output = execute(&outside, &outside, &verify, 10000, None);
    assert_eq!(output.exit_code, Some(0), "新文件/原文件标签必须恢复：{output:?}");
}

#[test]
fn same_project_commands_overlap_and_keep_the_other_lease_writable() {
    let directory = tempfile::tempdir().unwrap();
    std::thread::scope(|scope| {
        let project = directory.path();
        let first = scope.spawn(|| execute(project, project,
            "const fs=require('fs');fs.writeFileSync('first-ready','ready');const start=Date.now();const timer=setInterval(()=>{if(fs.existsSync('second-ready')){fs.writeFileSync('first-done','done');clearInterval(timer)}else if(Date.now()-start>5000){process.exit(9)}},10);", 10000, None));
        let started = Instant::now();
        while !project.join("first-ready").exists() && started.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(project.join("first-ready").exists());
        let second = scope.spawn(|| execute(project, project,
            "const fs=require('fs');fs.writeFileSync('second-ready','ready');setTimeout(()=>{fs.writeFileSync('second-after-first-exit','done')},600);", 10000, None));
        let first = first.join().unwrap();
        assert_eq!(first.exit_code, Some(0), "不得串行排队导致互相等待超时：{first:?}");
        let second = second.join().unwrap();
        assert_eq!(second.exit_code, Some(0), "先退出的命令不能撤销后一个租约：{second:?}");
    });
    assert!(directory.path().join("second-after-first-exit").exists());
}

#[test]
fn multiple_real_children_generate_replace_rename_and_delete_files_in_one_call() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("replace.txt"), "before").unwrap();
    let script = r#"
const fs=require('fs'),cp=require('child_process');
const children=Array.from({length:4},(_,index)=>new Promise((resolve,reject)=>{
  const source="const fs=require('fs');fs.writeFileSync('worker-"+index+".tmp','content');fs.renameSync('worker-"+index+".tmp','worker-"+index+".txt');";
  const child=cp.spawn(process.execPath,['-e',source],{stdio:'pipe'});
  let stderr='';child.stderr.on('data',data=>stderr+=data);child.on('error',reject);
  child.on('close',code=>code===0?resolve():reject(Error(stderr)));
}));
Promise.all(children).then(()=>{
  fs.writeFileSync('replacement.tmp','replaced');fs.renameSync('replacement.tmp','replace.txt');
  fs.mkdirSync('generated/nested',{recursive:true});fs.writeFileSync('generated/nested/item.txt','new');
  fs.writeFileSync('delete.tmp','remove');fs.unlinkSync('delete.tmp');console.log('4-children-ok');
}).catch(error=>{console.error(error);process.exitCode=1});
"#;
    let output = execute(directory.path(), directory.path(), script, 10000, None);
    assert_eq!(output.exit_code, Some(0), "{output:?}");
    assert_eq!(std::fs::read_to_string(directory.path().join("replace.txt")).unwrap(), "replaced");
    assert!(!directory.path().join("delete.tmp").exists());
    for index in 0..4 { assert!(directory.path().join(format!("worker-{index}.txt")).exists()); }
    let other = tempfile::tempdir().unwrap();
    let targets = serde_json::to_string(&[directory.path().join("replace.txt"),
        directory.path().join("generated/nested/item.txt"), directory.path().join("generated/nested/escaped.txt")]).unwrap();
    let verify = format!("const fs=require('fs');for(const file of {targets}){{try{{fs.writeFileSync(file,'escaped');throw Error('RESTORE_FAILED')}}catch(error){{if(!['EACCES','EPERM'].includes(error.code))throw error}}}}");
    let output = execute(other.path(), other.path(), &verify, 10000, None);
    assert_eq!(output.exit_code, Some(0), "原子替换/新目录标签必须恢复：{output:?}");
}

#[test]
fn cleanup_failures_block_later_commands_without_releasing_the_quarantine() {
    const CHILD_ROOT: &str = "CODEGHOST_SANDBOX_CLEANUP_CHILD";
    if let Ok(root) = std::env::var(CHILD_ROOT) {
        let project = Path::new(&root);
        let request = SandboxedCommand { program: "unused", args: &[], cwd: project, workspace: Some(project),
            resources: None, timeout_ms: 10000, max_output_chars: 4096, cancelled: None, env: &[] };
        let mode = std::env::var("CODEGHOST_SANDBOX_CLEANUP_MODE").unwrap();
        if mode == "process" {
            let mut lease = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).unwrap();
            let mut sibling = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).unwrap();
            let temporary = super::workspace_leases::TemporaryWorkspace::new().unwrap();
            let temporary_path = temporary.directory.path().to_path_buf();
            lease.quarantine(temporary).unwrap();
            drop(lease);
            assert!(sibling.release().unwrap_err().contains("SANDBOX_WORKSPACE_RESTORE_FAILED"));
            assert!(temporary_path.is_dir(), "未确认进程树退出时不能移除专属临时目录");
            let error = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).err().unwrap();
            assert!(error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED"), "{error}");
        } else if mode == "permission" {
            let mut lease = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).unwrap();
            super::workspace_labels::without_label_permission(project, || {
                let error = lease.release().unwrap_err();
                assert!(error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED"), "{error}");
                assert!(super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10))
                    .err().unwrap().contains("SANDBOX_WORKSPACE_RESTORE_FAILED"));
            });
            let mut recovered = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).unwrap();
            recovered.release().unwrap();
            return;
        } else {
            let node = std::env::var("CODEGHOST_TEST_NODE").unwrap();
            let args = vec!["-e".into(), "const fs=require('fs');fs.writeFileSync('executed-once','1');fs.writeFileSync('new-file','content');fs.linkSync('new-file','new-link');console.log('command-completed')".into()];
            let output = spawn_sandboxed(&SandboxedCommand { program: &node, args: &args, ..request }).unwrap();
            assert_eq!(output.exit_code, Some(0), "保留已执行命令的真实退出码：{output:?}");
            assert!(output.stdout.contains("command-completed"), "不得丢弃已完成命令的输出");
            assert!(output.execution_errors.iter().any(|error| error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED")), "{output:?}");
        }
        let error = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).err().unwrap();
        assert!(error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED"), "{error}");
        if mode == "restore" {
            assert_eq!(std::fs::read_to_string(project.join("executed-once")).unwrap(), "1");
            std::fs::remove_file(project.join("new-link")).unwrap();
            let mut recovered = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).unwrap();
            recovered.release().unwrap();
            let output = execute(project, project, "console.log(require('fs').readFileSync('executed-once','utf8'))", 10000, None);
            assert_eq!(output.exit_code, Some(0), "{output:?}");
            assert_eq!(output.stdout.trim(), "1", "恢复标签不等于重新执行上一条命令");
        }
        return;
    }
    for mode in ["process", "permission", "restore"] {
        let directory = tempfile::tempdir().unwrap();
        let mut command = crate::process_command::background_command(std::env::current_exe().unwrap());
        command.args(["--exact", "command_sandbox::workers_tests::cleanup_failures_block_later_commands_without_releasing_the_quarantine", "--nocapture"])
            .env(CHILD_ROOT, directory.path()).env("CODEGHOST_SANDBOX_CLEANUP_MODE", mode)
            .env("CODEGHOST_TEST_NODE", std::env::var("CODEGHOST_TEST_NODE").unwrap())
            .env("TEMP", directory.path()).env("TMP", directory.path())
            .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command, |_| Ok(())).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while child.try_wait().unwrap().is_none() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(10)); }
        let completed = child.try_wait().unwrap().is_some();
        drop(job);
        let output = child.wait_with_output().unwrap();
        assert!(completed && output.status.success(), "失败清理必须阻止后续命令：mode={mode} {output:?}");
    }
}

#[test]
fn another_project_waits_without_gaining_write_access_and_waiting_can_stop() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    std::fs::write(second.path().join("protected.txt"), "before").unwrap();
    let outside = serde_json::to_string(&second.path().join("protected.txt")).unwrap();
    let script = format!("const fs=require('fs');fs.writeFileSync('ready','ready');try{{fs.writeFileSync({outside},'escaped');throw Error('OUTSIDE_WRITE_ALLOWED')}}catch(error){{if(!['EACCES','EPERM'].includes(error.code))throw error}}setInterval(()=>{{}},1000);");
    let cancel = Arc::new(AtomicBool::new(false));
    std::thread::scope(|scope| {
        let active = scope.spawn(|| execute(first.path(), first.path(), &script, 10000, Some(&cancel)));
        let started = Instant::now();
        while !first.path().join("ready").exists() && started.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(first.path().join("ready").exists());
        let stopped = AtomicBool::new(true);
        let node = std::env::var("CODEGHOST_TEST_NODE").unwrap();
        let args = vec!["-e".into(), "require('fs').writeFileSync('never','no')".into()];
        let request = SandboxedCommand { program: &node, args: &args, cwd: second.path(), workspace: Some(second.path()),
            resources: None, timeout_ms: 1000, max_output_chars: 4096, cancelled: Some(&stopped), env: &[] };
        assert!(spawn_sandboxed(&request).unwrap_err().contains("已取消"));
        let request = SandboxedCommand { cancelled: None, timeout_ms: 100, ..request };
        assert!(spawn_sandboxed(&request).unwrap_err().contains("SANDBOX_PREPARATION_TIMEOUT"));
        assert!(!second.path().join("never").exists());
        cancel.store(true, Ordering::Release);
        assert!(active.join().unwrap().cancelled);
    });
    assert_eq!(std::fs::read_to_string(second.path().join("protected.txt")).unwrap(), "before");
    let output = execute(second.path(), second.path(), "require('fs').writeFileSync('now','ok')", 10000, None);
    assert_eq!(output.exit_code, Some(0), "{output:?}");
}

#[test]
fn cancellation_and_timeout_reap_writing_descendants_before_restoring_labels() {
    for stop in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let cancel = AtomicBool::new(false);
        let script = r#"const fs=require('fs'),cp=require('child_process');const child=cp.spawn(process.execPath,['-e',"const fs=require('fs');setInterval(()=>fs.appendFileSync('heartbeat','x'),10)"],{stdio:'pipe'});child.on('error',error=>{console.error(error);process.exit(1)});fs.writeFileSync('ready','yes');setInterval(()=>{},1000);"#;
        let output = std::thread::scope(|scope| {
            let active = scope.spawn(|| execute(directory.path(), directory.path(), script,
                if stop { 10000 } else { 500 }, Some(&cancel)));
            let started = Instant::now();
            while !directory.path().join("heartbeat").exists() && started.elapsed() < Duration::from_secs(5) {
                std::thread::sleep(Duration::from_millis(10));
            }
            assert!(directory.path().join("heartbeat").exists());
            if stop { cancel.store(true, Ordering::Release); }
            active.join().unwrap()
        });
        assert_eq!(output.cancelled, stop, "{output:?}");
        assert_eq!(output.timed_out, !stop, "{output:?}");
        let before = std::fs::read(directory.path().join("heartbeat")).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(std::fs::read(directory.path().join("heartbeat")).unwrap(), before);
    }
}

#[test]
fn hardlink_and_junction_do_not_expand_low_integrity_authorization() {
    let directory = tempfile::tempdir().unwrap();
    let project = directory.path().join("project");
    let outside = directory.path().join("outside");
    std::fs::create_dir(&project).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("original.txt"), "outside").unwrap();
    std::fs::hard_link(outside.join("original.txt"), project.join("hardlink.txt")).unwrap();
    let mut junction = crate::process_command::background_command("cmd.exe");
    let created = junction.args(["/d", "/c", "mklink", "/J"])
        .arg(project.join("junction")).arg(&outside).output().unwrap();
    assert!(created.status.success(), "{:?}", created);
    let output = execute(&project, &project, r#"const fs=require('fs');for(const path of ['hardlink.txt','junction/original.txt','junction/escaped.txt']){try{fs.writeFileSync(path,'escaped');throw Error('LINK_WRITE_ALLOWED')}catch(error){if(!['EACCES','EPERM'].includes(error.code))throw error}}"#, 10000, None);
    assert_eq!(output.exit_code, Some(0), "{output:?}");
    assert!(output.permission_note.unwrap().contains("未增加写权限"));
    assert_eq!(std::fs::read_to_string(outside.join("original.txt")).unwrap(), "outside");
    assert!(!outside.join("escaped.txt").exists());
    std::fs::remove_dir(project.join("junction")).unwrap();
}

#[test]
fn missing_label_permission_stays_restricted_and_does_not_change_dacl() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("readable.txt"), "readable").unwrap();
    super::workspace_labels::without_label_permission(directory.path(), || {
        let before = super::workspace_labels::security_snapshot(directory.path()).unwrap();
        let output = execute(directory.path(), directory.path(),
            "const fs=require('fs');console.log(fs.readFileSync('readable.txt','utf8'));try{fs.writeFileSync('denied.txt','no');throw Error('UNEXPECTED_WRITE')}catch(error){if(!['EACCES','EPERM'].includes(error.code))throw error}", 10000, None);
        assert_eq!(output.exit_code, Some(0), "{output:?}");
        assert!(output.stdout.contains("readable"));
        assert!(output.permission_note.unwrap().contains("未新增项目写权限"));
        assert!(!directory.path().join("denied.txt").exists());
        assert_eq!(super::workspace_labels::security_snapshot(directory.path()).unwrap(), before);
    });
}

#[test]
fn cancelled_preparation_restores_saved_labels_and_allows_a_later_command() {
    use super::{workspace_labels::{mandatory_label_snapshot, security_snapshot}, workspace_leases::WorkspaceLease};
    let directory = tempfile::tempdir().unwrap();
    let project = directory.path().join("project"); let outside = directory.path().join("outside");
    std::fs::create_dir(&project).unwrap(); std::fs::create_dir(&outside).unwrap();
    for index in 0..2_000 { std::fs::write(project.join(format!("existing-{index}")), b"original").unwrap(); }
    let before = security_snapshot(&project).unwrap();
    let label = mandatory_label_snapshot(&project).unwrap();
    let ordinary_label = mandatory_label_snapshot(&outside).unwrap();
    let cancelled = AtomicBool::new(false);
    let request = SandboxedCommand { program: "unused", args: &[], cwd: &project, workspace: Some(&project),
        resources: None, timeout_ms: 10000, max_output_chars: 4096, cancelled: Some(&cancelled), env: &[] };
    std::thread::scope(|scope| {
        let observer = scope.spawn(|| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while mandatory_label_snapshot(&project).unwrap() == label && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert_ne!(mandatory_label_snapshot(&project).unwrap(), label, "必须在实际准备期间取消");
            let created = project.join("host-created"); std::fs::create_dir(&created).unwrap();
            std::fs::write(created.join("new.txt"), "host file").unwrap();
            let fresh = mandatory_label_snapshot(&created).unwrap();
            cancelled.store(true, Ordering::Release);
            assert_eq!(fresh, ordinary_label, "宿主新建对象不得继承准备期间的临时Low标签");
        });
        let error = WorkspaceLease::acquire(&request, Instant::now() + Duration::from_secs(10)).err().unwrap();
        observer.join().unwrap();
        assert!(error.contains("已取消"), "{error}");
        assert!(!error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED"), "{error}");
    });
    assert_eq!(security_snapshot(&project).unwrap(), before);
    assert_eq!(mandatory_label_snapshot(&project).unwrap(), label);
    assert_eq!(mandatory_label_snapshot(&project.join("host-created/new.txt")).unwrap(), ordinary_label);
    let output = execute(&outside, &outside, &format!(
        "const fs=require('fs');fs.writeFileSync('later.txt','ok');for(const target of {}){{try{{fs.writeFileSync(target,'escaped');throw Error('LABEL_NOT_RESTORED')}}catch(error){{if(!['EACCES','EPERM'].includes(error.code))throw error}}}}",
        serde_json::to_string(&[project.join("existing-0"), project.join("host-created/new.txt")]).unwrap()), 10000, None);
    assert_eq!(output.exit_code, Some(0), "取消恢复后应可正常执行且不能写入前一个项目：{output:?}");
    assert_eq!(std::fs::read_to_string(outside.join("later.txt")).unwrap(), "ok");
}

#[test]
fn command_admission_is_bounded_and_a_queued_cancel_does_not_wait_for_the_active_job() {
    let directory = tempfile::tempdir().unwrap();
    let request = SandboxedCommand { program: "unused", args: &[], cwd: directory.path(),
        workspace: None, resources: None, timeout_ms: 10000, max_output_chars: 4096, cancelled: None, env: &[] };
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut leases = (0..8).map(|_| super::workspace_leases::WorkspaceLease::acquire(&request, deadline).unwrap())
        .collect::<Vec<_>>();
    let ninth = super::workspace_leases::WorkspaceLease::acquire(&request, Instant::now() + Duration::from_millis(50));
    assert!(ninth.err().unwrap().contains("SANDBOX_PREPARATION_TIMEOUT"));
    let cancelled = AtomicBool::new(false);
    let queued = SandboxedCommand { cancelled: Some(&cancelled), ..request };
    let started = Instant::now();
    std::thread::scope(|scope| {
        scope.spawn(|| { std::thread::sleep(Duration::from_millis(50)); cancelled.store(true, Ordering::Release); });
        assert!(super::workspace_leases::WorkspaceLease::acquire(&queued, deadline).err().unwrap().contains("已取消"));
    });
    assert!(started.elapsed() < Duration::from_secs(1));
    for lease in &mut leases { lease.release().unwrap(); }
}

#[test]
fn sandbox_process_and_its_children_use_the_shared_resource_job() {
    let resources = crate::system_resources::ResourceState::new();
    let directory = tempfile::tempdir().unwrap();
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap();
    let args = vec!["-e".into(), "const cp=require('child_process');const result=cp.spawnSync(process.execPath,['-e',\"require('fs').writeFileSync('budgeted.txt','ok')\"],{encoding:'utf8'});if(result.status!==0)throw Error(JSON.stringify(result));".into()];
    let output = spawn_sandboxed(&SandboxedCommand { program: &node, args: &args, cwd: directory.path(),
        workspace: None, resources: Some(&resources), timeout_ms: 10000, max_output_chars: 4096,
        cancelled: None, env: &[] }).unwrap();
    assert_eq!(output.exit_code, Some(0), "{output:?}");
    assert!(directory.path().join("budgeted.txt").exists());
}

#[test]
fn running_working_directory_and_exclusive_data_lock_do_not_block_security_metadata() {
    use std::io::{BufRead, BufReader};
    use std::os::windows::fs::OpenOptionsExt;
    let directory = tempfile::tempdir().unwrap();
    let locked = directory.path().join("locked.txt");
    std::fs::write(&locked, "untouched").unwrap();
    let before = super::workspace_labels::security_snapshot(&locked).unwrap();
    let handle = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&locked).unwrap();
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap();
    let mut command = crate::process_command::background_command(node);
    command.current_dir(directory.path()).args(["-e", "console.log('ready');setInterval(()=>{},1000)"])
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command, |_| Ok(())).unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    let stdout = child.stdout.take().unwrap();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = sender.send(BufReader::new(stdout).read_line(&mut line).map(|_| line));
    });
    assert_eq!(receiver.recv_timeout(Duration::from_secs(10)).unwrap().unwrap().trim(), "ready");
    let output = execute(directory.path(), directory.path(), "const child=require('child_process').spawnSync(process.execPath,['-e',\"require('fs').writeFileSync('edited.txt','child-write')\"],{encoding:'utf8'});if(child.status!==0)throw Error(JSON.stringify(child));", 10000, None);
    drop(job);
    child.wait().unwrap();
    assert_eq!(output.exit_code, Some(0), "不能因运行目录或独占数据句柄拒绝整个项目：{output:?}");
    assert_eq!(std::fs::read_to_string(directory.path().join("edited.txt")).unwrap(), "child-write");
    assert_eq!(super::workspace_labels::security_snapshot(&locked).unwrap(), before);
    drop(handle);
    assert_eq!(std::fs::read_to_string(locked).unwrap(), "untouched");
}

#[test]
fn invalid_workspace_and_outside_cwd_are_rejected_without_starting_a_process() {
    let directory = tempfile::tempdir().unwrap();
    let project = directory.path().join("project");
    let outside = directory.path().join("outside");
    std::fs::create_dir(&project).unwrap();
    std::fs::create_dir(&outside).unwrap();
    super::prepare(&project, super::SandboxFailurePolicy::Refuse).unwrap();
    assert!(super::prepare(&directory.path().join("missing"), super::SandboxFailurePolicy::Refuse).unwrap_err().contains("不是目录"));
    let request = SandboxedCommand { program: "unused", args: &[], cwd: &outside, workspace: Some(&project),
        resources: None, timeout_ms: 1000, max_output_chars: 4096, cancelled: None, env: &[] };
    assert!(spawn_sandboxed(&request).unwrap_err().contains("命令目录必须位于已授权项目内"));
    std::fs::write(project.join("not-a-directory"), "unchanged").unwrap();
    let invalid = project.join("not-a-directory");
    assert!(spawn_sandboxed(&SandboxedCommand { workspace: Some(&invalid), cwd: &project, ..request })
        .unwrap_err().contains("命令目录必须位于已授权项目内"));
    assert!(spawn_sandboxed(&SandboxedCommand { workspace: Some(&project), cwd: &project, timeout_ms: 0, ..request })
        .unwrap_err().contains("SANDBOX_PREPARATION_TIMEOUT"));
}

#[test]
fn failed_process_start_restores_the_lease_and_does_not_block_a_later_command() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("original.txt"), "before").unwrap();
    let before = super::workspace_labels::security_snapshot(directory.path()).unwrap();
    let missing = directory.path().join("nonexistent-program.exe").to_string_lossy().into_owned();
    let error = spawn_sandboxed(&SandboxedCommand { program: &missing, args: &[], cwd: directory.path(),
        workspace: Some(directory.path()), resources: None, timeout_ms: 10000, max_output_chars: 4096,
        cancelled: None, env: &[] }).unwrap_err();
    assert!(error.contains("无法以受限令牌启动命令"), "{error}");
    assert_eq!(super::workspace_labels::security_snapshot(directory.path()).unwrap(), before);
    assert_eq!(std::fs::read_to_string(directory.path().join("original.txt")).unwrap(), "before");
    let output = execute(directory.path(), directory.path(), "require('fs').writeFileSync('after-failed-launch.txt','ok')", 10000, None);
    assert_eq!(output.exit_code, Some(0), "{output:?}");
}

#[test]
fn independent_hosts_coordinate_even_with_different_temp_directories() {
    const CHILD_ROOT: &str = "CODEGHOST_SANDBOX_LOCK_CHILD";
    if let Ok(root) = std::env::var(CHILD_ROOT) {
        let project = Path::new(&root);
        let output = execute(project, project, r#"const fs=require('fs');fs.writeFileSync('ready','yes');const started=Date.now();const timer=setInterval(()=>{if(fs.existsSync('release')){clearInterval(timer)}else if(Date.now()-started>6000){process.exit(9)}},10)"#, 10000, None);
        assert_eq!(output.exit_code, Some(0), "{output:?}");
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let project = directory.path().join("active-project");
    let other = directory.path().join("waiting-project");
    let temporary = directory.path().join("different-host-temp");
    for path in [&project, &other, &temporary] { std::fs::create_dir(path).unwrap(); }
    let mut command = crate::process_command::background_command(std::env::current_exe().unwrap());
    command.args(["--exact", "command_sandbox::workers_tests::independent_hosts_coordinate_even_with_different_temp_directories", "--nocapture"])
        .env(CHILD_ROOT, &project).env("TEMP", &temporary).env("TMP", &temporary)
        .env("CODEGHOST_TEST_NODE", std::env::var("CODEGHOST_TEST_NODE").unwrap())
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command, |_| Ok(())).unwrap();
    let started = Instant::now();
    while !project.join("ready").exists() && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(project.join("ready").exists(), "独立宿主必须真实持有工作区授权");
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap();
    let args = vec!["-e".into(), "require('fs').writeFileSync('never','no')".into()];
    let result = spawn_sandboxed(&SandboxedCommand { program: &node, args: &args, cwd: &other,
        workspace: Some(&other), resources: None, timeout_ms: 150, max_output_chars: 4096, cancelled: None, env: &[] });
    std::fs::write(project.join("release"), "yes").unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while child.try_wait().unwrap().is_none() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let completed = child.try_wait().unwrap().is_some();
    drop(job);
    let output = child.wait_with_output().unwrap();
    assert!(completed && output.status.success(), "独立宿主应完成并恢复授权：{output:?}");
    let error = result.unwrap_err();
    assert!(error.contains("SANDBOX_PREPARATION_TIMEOUT"), "{error}");
    assert!(!other.join("never").exists());
    assert_eq!(execute(&other, &other, "require('fs').writeFileSync('after','ok')", 10000, None).exit_code, Some(0));
}

#[test]
fn thousand_file_project_runs_four_real_workers_with_bounded_output() {
    let root = std::env::var("CODEGHOST_TEST_SANDBOX_ROOT").expect("必须显式指定独立夹具根");
    let directory = tempfile::tempdir_in(root).unwrap();
    for index in 0..1000 { std::fs::write(directory.path().join(format!("item-{index}.txt")), format!("before-{index}")).unwrap(); }
    let source = r#"const fs=require('fs'),cp=require('child_process');const started=Date.now();Promise.all(Array.from({length:4},(_,worker)=>new Promise((resolve,reject)=>{const script="const fs=require('fs');for(let index="+worker+";index<1000;index+=4){const name='item-'+index+'.txt';fs.writeFileSync(name,fs.readFileSync(name,'utf8').replace('before','after'))}";const child=cp.spawn(process.execPath,['-e',script],{stdio:'pipe'});let stderr='';child.stderr.on('data',data=>stderr+=data);child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error(stderr)))}))).then(()=>console.log(JSON.stringify({workers:4,files:1000,workerElapsedMs:Date.now()-started}))).catch(error=>{console.error(error);process.exitCode=1});"#;
    let started = Instant::now();
    let output = execute(directory.path(), directory.path(), source, 30000, None);
    let elapsed = started.elapsed();
    assert_eq!(output.exit_code, Some(0), "{output:?}");
    assert!(output.execution_errors.is_empty(), "{output:?}");
    for index in 0..1000 { assert_eq!(std::fs::read_to_string(directory.path().join(format!("item-{index}.txt"))).unwrap(), format!("after-{index}")); }
    println!("sandbox_thousand_files total_ms={} workers={}", elapsed.as_millis(), output.stdout.trim());
}
