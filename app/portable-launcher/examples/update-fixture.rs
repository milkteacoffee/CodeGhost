use codeghost_portable::update::{self, LauncherProcess, Release, Ticket};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    time::{Duration, Instant},
};

fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args
        .first()
        .is_some_and(|value| value == "--portable-apply-update")
        && args.len() == 2
    {
        return update::apply_request(std::path::Path::new(&args[1]));
    }
    let root = PathBuf::from(
        std::env::var_os("CODEGHOST_UPDATE_FIXTURE_ROOT").ok_or("必须显式指定独立测试目录")?,
    );
    let _parents = update::lock_ancestors(&root)?;
    if args.is_empty() {
        return fs::write(root.join("new-version-started"), b"fixture-only")
            .map_err(|error| error.to_string());
    }
    if args.len() != 1 || args[0] != "--fixture-origin" {
        return Err("夹具参数无效".into());
    }
    let target = std::env::current_exe().map_err(|error| error.to_string())?;
    let directory = root.join("update");
    let hash = update::hash_file(&target)?;
    let process = LauncherProcess::open(std::process::id())?;
    let ticket = Ticket {
        release: Release {
            manifest_signature: None,
            version: "0.0.0.999".into(),
            sha256: update::hash_file(&directory.join("package.exe"))?,
        },
        target: target.clone(),
        previous_sha256: hash.clone(),
        launcher_pid: std::process::id(),
        launcher_created: process.identity(&target)?,
    };
    update::copy_verified(&target, &directory.join("helper.exe"), &hash)?;
    update::write_ticket(&directory, &ticket)?;
    if root.join("tamper").exists() {
        fs::write(directory.join("package.exe"), b"MZchanged-after-ticket")
            .map_err(|error| error.to_string())?;
    }
    let mut child = Command::new(directory.join("helper.exe"))
        .arg("--portable-apply-update")
        .arg(directory.join("request.json"))
        .current_dir(&directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    let started = Instant::now();
    loop {
        if update::read_readiness(&directory.join("ready"))
            .ok()
            .as_deref()
            == Some(ticket.release.sha256.as_bytes())
        {
            break;
        }
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            return Err(format!("助手未就绪：{status}"));
        }
        if started.elapsed() > Duration::from_secs(10) {
            let _ = child.kill();
            return Err("夹具助手超时".into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    update::verify_file(&target, &hash)?;
    if root.join("cancel").exists() {
        fs::write(directory.join("cancel"), b"cancel").map_err(|error| error.to_string())?;
    }
    fs::write(
        root.join("old-version-was-not-replaced-before-exit"),
        b"verified",
    )
    .map_err(|error| error.to_string())
}

fn main() -> std::process::ExitCode {
    if let Err(error) = run() {
        eprintln!("{error}");
        return std::process::ExitCode::from(2);
    }
    std::process::ExitCode::SUCCESS
}
