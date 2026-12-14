//! 按需查找脚本运行工具。只读取当前 PATH 中的文件元数据，不启动程序或安装工具。
use serde::Serialize;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRuntimeReport {
    runtime: String,
    status: &'static str,
    command: Option<String>,
    bundled: bool,
}

fn runtime_names(runtime: &str) -> Result<&'static [&'static str], String> {
    match runtime {
        "node" => Ok(&["node"]),
        "python" => Ok(&["python", "python3"]),
        _ => Err("仅支持检查 Node.js 或 Python".into()),
    }
}

fn inspect(
    runtime: &str,
    paths: &[PathBuf],
    lookup: &impl Fn(&Path) -> io::Result<bool>,
) -> Result<ScriptRuntimeReport, String> {
    let names = runtime_names(runtime)?;
    let mut uncertain = paths.len() > 128;
    for directory in paths.iter().take(128) {
        // 空 PATH 项及相对目录指向当前项目；不能把项目文件当成系统运行工具。
        if !directory.is_absolute() {
            uncertain = true;
            continue;
        }
        for name in names {
            let filename = if cfg!(windows) {
                format!("{name}.exe")
            } else {
                (*name).into()
            };
            let candidate = directory.join(filename);
            // Windows 的商店跳转别名不能证明 Python 已安装；也不打开商店。
            if runtime == "python"
                && directory
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_ascii_lowercase()
                    .trim_end_matches('/')
                    .ends_with("/microsoft/windowsapps")
            {
                uncertain = true;
                continue;
            }
            match lookup(&candidate) {
                Ok(true) => {
                    return Ok(ScriptRuntimeReport {
                        runtime: runtime.into(),
                        status: "found",
                        command: Some((*name).into()),
                        bundled: false,
                    })
                }
                Ok(false) => (),
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(_) => uncertain = true,
            }
        }
    }
    Ok(ScriptRuntimeReport {
        runtime: runtime.into(),
        status: if uncertain { "unknown" } else { "notFound" },
        command: None,
        bundled: false,
    })
}

fn executable_file(path: &Path) -> io::Result<bool> {
    let metadata = std::fs::metadata(path)?;
    if !metadata.is_file() {
        return Ok(false);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return Ok(metadata.permissions().mode() & 0o111 != 0);
    }
    #[cfg(not(unix))]
    Ok(true)
}

#[tauri::command]
pub async fn detect_script_runtime(runtime: String) -> Result<ScriptRuntimeReport, String> {
    runtime_names(&runtime)?;
    if crate::portable_runtime::invocation(std::ffi::OsStr::new(&runtime), &[]).is_some() {
        return Ok(ScriptRuntimeReport { command: Some(runtime.clone()), runtime, status: "found", bundled: true });
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = std::env::var_os("PATH") else {
            return Ok(ScriptRuntimeReport {
                runtime,
                status: "unknown",
                command: None,
                bundled: false,
            });
        };
        let paths: Vec<_> = std::env::split_paths(&path).collect();
        inspect(&runtime, &paths, &executable_file)
    })
    .await
    .map_err(|_| "未能完成运行工具检查".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn absolute(name: &str) -> PathBuf {
        std::env::temp_dir().join(name)
    }
    #[test]
    fn node_and_python_found_without_executing_any_file() {
        for (runtime, name) in [("node", "node"), ("python", "python3")] {
            let report = inspect(runtime, &[absolute("runtime-bin")], &|p| {
                Ok(p.file_stem().unwrap() == name)
            })
            .unwrap();
            assert_eq!(report.status, "found");
            assert_eq!(report.command.as_deref(), Some(name));
        }
    }
    #[test]
    fn not_found_only_when_lookup_completed() {
        assert_eq!(
            inspect("node", &[absolute("empty-bin")], &|_| Err(
                io::ErrorKind::NotFound.into()
            ))
            .unwrap()
            .status,
            "notFound"
        );
        assert_eq!(
            inspect("python", &[], &|_| unreachable!()).unwrap().status,
            "notFound"
        );
    }
    #[test]
    fn permissions_and_other_failures_are_unknown() {
        for kind in [io::ErrorKind::PermissionDenied, io::ErrorKind::Other] {
            assert_eq!(
                inspect("python", &[absolute("blocked")], &|_| Err(kind.into()))
                    .unwrap()
                    .status,
                "unknown"
            );
        }
    }
    #[test]
    fn relative_path_cannot_select_project_executable() {
        assert_eq!(
            inspect(
                "node",
                &[PathBuf::new(), PathBuf::from("project")],
                &|_| panic!("must not inspect project")
            )
            .unwrap()
            .status,
            "unknown"
        );
    }
    #[test]
    fn executable_in_later_path_can_resolve_prior_uncertainty() {
        assert_eq!(
            inspect("node", &[PathBuf::new(), absolute("bin")], &|_| Ok(true))
                .unwrap()
                .status,
            "found"
        );
    }
    #[test]
    fn arbitrary_runtime_and_shell_strings_are_rejected() {
        for value in [
            "npm",
            "py",
            "node --eval x",
            "python;evil",
            "../node",
            "NODE",
        ] {
            assert!(inspect(value, &[], &|_| unreachable!()).is_err());
        }
    }
    #[test]
    fn path_limit_returns_unknown_instead_of_missing() {
        assert_eq!(
            inspect("node", &vec![absolute("bin"); 129], &|_| Ok(false))
                .unwrap()
                .status,
            "unknown"
        );
    }
    #[test]
    fn store_alias_is_not_an_installed_python() {
        let path = absolute("Microsoft").join("WindowsApps");
        for suffix in ["", "/", "\\", "//"] {
            let candidate = PathBuf::from(format!("{}{suffix}", path.display()));
            assert_eq!(
                inspect("python", &[candidate], &|_| panic!("must not inspect alias"))
                    .unwrap()
                    .status,
                "unknown"
            );
        }
    }
    #[test]
    fn real_files_checked_by_metadata_without_running_content() {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().join("bin");
        std::fs::create_dir(&root).unwrap();
        let file = root.join(if cfg!(windows) { "node.exe" } else { "node" });
        std::fs::write(&file, "this is deliberately not a runnable program").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert_eq!(
            inspect("node", &[root.clone()], &executable_file)
                .unwrap()
                .status,
            "found"
        );
        assert!(!executable_file(&root).unwrap());
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
