#![cfg_attr(windows, windows_subsystem = "windows")]

use codeghost_portable::{embedded, platform, startup, Result};
use std::{
    ffi::OsString,
    process::{Command, Stdio},
};

fn run(arguments: &[OsString]) -> Result<i32> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("此单文件免安装版仅支持Windows10/11 x64".into());
    }
    #[cfg(windows)]
    if arguments
        .first()
        .is_some_and(|value| value == "--portable-apply-update")
    {
        if arguments.len() != 2 {
            return Err("更新助手参数无效".into());
        }
        if let Err(error) =
            codeghost_portable::update::apply_request(std::path::Path::new(&arguments[1]))
        {
            platform::report(&error);
            return Err(error);
        }
        return Ok(0);
    }
    if arguments == ["--portable-launcher-info"] {
        let payload = embedded()?;
        println!(
            "{}",
            serde_json::json!({"artifactKind":"portable-self-extracting-exe", "profile":payload.manifest.profile,
            "embeddedArchiveSha256":payload.manifest.archive_sha256, "embeddedArchiveBytes":payload.manifest.archive_bytes,
            "files":payload.manifest.files.len(), "innerSource":payload.manifest.inner_source,
            "releaseAccepted":false, "desktopLaunched":false})
        );
        return Ok(0);
    }
    if arguments == ["ide", "info"] {
        let payload = embedded()?;
        if let Some(identity) = payload.manifest.runtime_info {
            let mut info = serde_json::to_value(identity).map_err(|_| "无法读取CLI公开身份")?;
            info["launcher"] = serde_json::json!(std::env::current_exe().ok());
            info["desktopLaunched"] = serde_json::json!(false);
            info["runtimePrepared"] = serde_json::json!(false);
            println!("{info}");
            return Ok(0);
        }
    }
    if arguments.is_empty() {
        if let Ok(executable) = std::env::current_exe() {
            codeghost_portable::update::cleanup_staging(&executable);
        }
    }
    let prepared = startup::prepare(arguments.is_empty())?;
    if arguments == ["--portable-prepare"] {
        println!(
            "{}",
            serde_json::json!({"prepared":true, "directory":prepared.directory, "cacheReused":prepared.reused,
            "cacheRecovered":prepared.recovered, "archiveSha256":prepared.archive_sha256,
            "scope":"bundled-files-only", "desktopLaunched":false, "releaseAccepted":false})
        );
        return Ok(0);
    }
    let mut command = Command::new(prepared.directory.join("CodeGhost.exe"));
    #[cfg(windows)]
    if !arguments.is_empty() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let status = command
        .args(arguments)
        .env(
            "CODEGHOST_PORTABLE_LAUNCHER",
            std::env::current_exe().map_err(|_| "无法定位免安装启动器")?,
        )
        .env(
            "CODEGHOST_PORTABLE_LAUNCHER_PID",
            std::process::id().to_string(),
        )
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .map_err(|_| "无法启动已验证的应用，请检查杀毒软件拦截及本地执行权限")?;
    drop(prepared);
    Ok(status.code().unwrap_or(2))
}

fn report_startup_failure(error: &str, visible: bool) -> i32 {
    eprintln!("CodeGhost：{error}");
    if let Err(retry_error) =
        startup::offer_retry(error, visible, platform::confirm_retry, startup::restart)
    {
        platform::report(&retry_error);
    }
    2
}

fn main() {
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    if !arguments.is_empty() {
        platform::attach_parent_console();
    }
    let code = match run(&arguments) {
        Ok(code) => code,
        Err(error) => report_startup_failure(&error, arguments.is_empty()),
    };
    std::process::exit(code);
}

#[test]
fn headless_failures_and_user_cancellation_do_not_show_retry_dialogs() {
    assert_eq!(report_startup_failure("独立测试：无效载荷", false), 2);
    assert_eq!(report_startup_failure("启动已取消，未启动应用", true), 2);
}
