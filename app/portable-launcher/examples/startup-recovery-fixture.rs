use codeghost_portable::{cache, guard, startup, Result};
use std::{fs, path::PathBuf, sync::mpsc, thread, time::Duration};

fn run() -> Result<()> {
    let root = PathBuf::from(
        std::env::var_os("CODEGHOST_STARTUP_RECOVERY_FIXTURE")
            .ok_or("必须显式指定独立启动恢复测试目录")?,
    );
    let _directory = guard::directory(&root, &[])?;
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    if arguments.is_empty() {
        let lock = guard::transaction_lock(&root)?;
        cache::wait_lock(&lock, Duration::from_secs(2), &mut |_, _, _| Ok(()))?;
        return fs::write(root.join("retry-acquired-lock"), b"new-process-only")
            .map_err(|error| error.to_string());
    }
    if arguments != ["--fixture-origin"] {
        return Err("独立启动恢复夹具参数无效".into());
    }
    let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
    let worker_root = root.clone();
    thread::Builder::new()
        .name("blocked-startup-fixture".into())
        .spawn(move || {
            let lock = guard::transaction_lock(&worker_root).unwrap();
            cache::wait_lock(&lock, Duration::from_secs(2), &mut |_, _, _| Ok(())).unwrap();
            ready_sender.send(()).unwrap();
            thread::park();
            drop(lock);
        })
        .map_err(|error| error.to_string())?;
    ready_receiver
        .recv_timeout(Duration::from_secs(2))
        .map_err(|error| error.to_string())?;
    fs::write(root.join("old-worker-held-lock"), b"fixture-only")
        .map_err(|error| error.to_string())?;
    startup::offer_retry("独立测试：准备线程阻塞", true, |_| true, startup::restart)?;
    Ok(())
}

fn main() -> std::process::ExitCode {
    let result = run();
    if let Err(error) = &result {
        eprintln!("{error}");
    }
    if result.is_ok() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}
