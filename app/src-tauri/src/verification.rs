use std::io::Read;
use std::process::Stdio;

use ignore::WalkBuilder;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use tauri::Manager;

use crate::process_command::background_command;
use crate::system_resources::ResourceState;
use crate::workspace::WorkspaceState;

// 任务 O2 子模块：monorepo 结构识别 + 能力过滤后的 16 生态检查。
// 通过 path mod 接入，不改动 lib.rs / Cargo.toml 等其他文件。
#[path = "project_ecosystems.rs"]
mod project_ecosystems;
#[path = "verification_ecosystems.rs"]
mod verification_ecosystems;
#[cfg(test)]
#[path = "verification_ecosystems_tests.rs"]
mod verification_ecosystems_tests;
#[cfg(test)]
#[path = "verification_ipc_tests.rs"]
mod verification_ipc_tests;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ProjectCheck {
    pub label: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub source: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct UnavailableProjectCheck {
    pub check: ProjectCheck,
    pub reason: String,
    pub requirement: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ProjectCheckReport {
    pub checks: Vec<ProjectCheck>,
    pub unavailable: Vec<UnavailableProjectCheck>,
    pub complete: bool,
    pub omitted_checks: usize,
}

#[tauri::command]
pub async fn discover_project_check_report<Runtime: tauri::Runtime>(
    app: tauri::AppHandle<Runtime>, changed_files: Option<Vec<String>>, workspace_path: Option<String>,
) -> Result<ProjectCheckReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        discover_project_check_report_in_workspace(
            &app.state::<WorkspaceState>(), changed_files, workspace_path, &app.state::<ResourceState>(),
        )
    }).await.map_err(|error| format!("项目检查探测线程异常：{error}"))?
}

pub fn discover_project_check_report_in_workspace(
    workspace: &WorkspaceState, changed_files: Option<Vec<String>>, workspace_path: Option<String>, resources: &ResourceState,
) -> Result<ProjectCheckReport, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let (checks, omitted_checks) = verification_ecosystems::discover_check_contract(&root, changed_files.unwrap_or_default());
    let mut report = verification_ecosystems::assess_checks_by_capability(
        checks,
        &|cmd| crate::terminal::command_exists(cmd.to_string()),
        &|module| verification_ecosystems::python_module_available(module),
        &|| dotnet_sdk_version(Some(&root), resources).is_some(),
    );
    report.complete = omitted_checks == 0;
    report.omitted_checks = omitted_checks;
    Ok(report)
}

#[tauri::command]
pub async fn discover_project_checks<Runtime: tauri::Runtime>(
    app: tauri::AppHandle<Runtime>,
    changed_files: Option<Vec<String>>,
    workspace_path: Option<String>,
) -> Result<Vec<ProjectCheck>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        discover_project_checks_in_workspace(
            &app.state::<WorkspaceState>(), changed_files, workspace_path, &app.state::<ResourceState>(),
        )
    }).await.map_err(|error| format!("项目检查探测线程异常：{error}"))?
}

pub fn discover_project_checks_in_workspace(workspace: &WorkspaceState, changed_files: Option<Vec<String>>, workspace_path: Option<String>, resources: &ResourceState) -> Result<Vec<ProjectCheck>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let unfiltered = verification_ecosystems::discover_checks_full(&root, changed_files.unwrap_or_default());
    // 能力过滤层：只返回本机确实可用的程序；不安装、不执行用户脚本、不 shell 拼串。
    Ok(verification_ecosystems::filter_checks_by_capability(
        unfiltered,
        &|cmd| crate::terminal::command_exists(cmd.to_string()),
        &|module| verification_ecosystems::python_module_available(module),
        &|| dotnet_sdk_version(Some(&root), resources).is_some(),
    ))
}

// 纯函数版本：保留给既有测试（discover_checks 的旧断言）使用，不做能力过滤、
// 不触达本机。正式路径由 `discover_project_checks_in_workspace` 经
// `verification_ecosystems::discover_checks_full` + 能力过滤层走。
#[allow(dead_code)]
fn discover_checks(root: &Path, changed_files: Vec<String>) -> Vec<ProjectCheck> {
    let mut checks = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |label: &str, cmd: &str, args: &[&str], source: &str| {
        let key = format!("{cmd}\0{}", args.join("\0"));
        if seen.insert(key) && checks.len() < 12 {
            checks.push(ProjectCheck {
                label: label.to_string(),
                cmd: cmd.to_string(),
                args: args.iter().map(|value| value.to_string()).collect(),
                source: source.to_string(),
            });
        }
    };

    let changed = normalize_changed_files(changed_files);
    let package_path = root.join("package.json");
    if let Ok(text) = fs::read_to_string(&package_path) {
        if let Ok(package) = serde_json::from_str::<serde_json::Value>(&text) {
            let manager = if root.join("pnpm-lock.yaml").is_file() {
                "pnpm"
            } else if root.join("yarn.lock").is_file() {
                "yarn"
            } else if root.join("bun.lock").is_file() || root.join("bun.lockb").is_file() {
                "bun"
            } else {
                "npm"
            };
            if let Some(scripts) = package.get("scripts").and_then(|value| value.as_object()) {
                if let Some(script) = scripts.get("test").and_then(|value| value.as_str()) {
                    let normalized = script.to_ascii_lowercase();
                    let direct_tests = changed
                        .iter()
                        .filter(|path| is_javascript_test(path))
                        .take(8)
                        .cloned()
                        .collect::<Vec<_>>();
                    let js_tests = if direct_tests.is_empty() {
                        javascript_related_tests(root, &changed)
                    } else {
                        direct_tests
                    };
                    if !js_tests.is_empty()
                        && (normalized.contains("vitest") || normalized.contains("jest"))
                    {
                        let mut args = package_script_args(manager, "test");
                        if normalized.contains("vitest") && !normalized.contains("vitest run") {
                            args.push("--run".to_string());
                        } else if normalized.contains("jest") {
                            args.push("--runInBand".to_string());
                        }
                        args.extend(js_tests);
                        let refs = args.iter().map(String::as_str).collect::<Vec<_>>();
                        push(
                            "相关 JavaScript 测试",
                            manager,
                            &refs,
                            "改动文件 + package.json",
                        );
                    }
                }
                for (name, label) in [
                    ("test", "JavaScript 测试"),
                    ("lint", "JavaScript Lint"),
                    ("typecheck", "TypeScript 类型检查"),
                    ("check", "项目检查"),
                    ("build", "前端构建"),
                ] {
                    let Some(script) = scripts.get(name).and_then(|value| value.as_str()) else {
                        continue;
                    };
                    let normalized = script.to_ascii_lowercase();
                    if normalized.contains("no test specified")
                        || normalized.contains("--watch")
                        || normalized.contains(" watch")
                    {
                        continue;
                    }
                    let args = if manager == "yarn" || manager == "bun" {
                        vec![name]
                    } else {
                        vec!["run", name]
                    };
                    push(label, manager, &args, "package.json");
                }
            }
        }
    }

    if root.join("Cargo.toml").is_file() {
        for target in cargo_test_targets(&changed).into_iter().take(4) {
            push(
                "相关 Rust 集成测试",
                "cargo",
                &["test", "--test", &target],
                "改动文件 + Cargo.toml",
            );
        }
        push("Rust 测试", "cargo", &["test"], "Cargo.toml");
        push("Rust 编译检查", "cargo", &["check"], "Cargo.toml");
    }
    if root.join("pyproject.toml").is_file()
        || root.join("pytest.ini").is_file()
        || root.join("setup.cfg").is_file()
    {
        for test in python_test_files(root, &changed).into_iter().take(8) {
            push(
                "相关 Python 测试",
                "python",
                &["-m", "pytest", &test],
                "改动文件 + Python 项目配置",
            );
        }
        push(
            "Python 测试",
            "python",
            &["-m", "pytest"],
            "Python 项目配置",
        );
    }
    if root.join("go.mod").is_file() {
        for package in go_test_packages(&changed).into_iter().take(6) {
            push(
                "相关 Go 包测试",
                "go",
                &["test", &package],
                "改动文件 + go.mod",
            );
        }
        push("Go 测试", "go", &["test", "./..."], "go.mod");
    }
    if root.join("pom.xml").is_file() {
        push("Maven 测试", "mvn", &["test"], "pom.xml");
    }
    if root.join("gradlew").is_file() || root.join("gradlew.bat").is_file() {
        let executable = if cfg!(windows) {
            "gradlew.bat"
        } else {
            "./gradlew"
        };
        push("Gradle 测试", executable, &["test"], "Gradle Wrapper");
    }
    if let Ok(entries) = fs::read_dir(root) {
        let has_dotnet = entries.flatten().any(|entry| {
            entry
                .path()
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| {
                    matches!(
                        value.to_ascii_lowercase().as_str(),
                        "sln" | "csproj" | "fsproj"
                    )
                })
        });
        if has_dotnet {
            push(".NET 测试", "dotnet", &["test"], ".NET 项目文件");
        }
    }

    checks
}

fn normalize_changed_files(files: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    files
        .into_iter()
        .take(64)
        .filter_map(|value| {
            let path = value.trim().replace('\\', "/");
            let invalid = path.is_empty()
                || path.starts_with('/')
                || path.get(1..3) == Some(":/")
                || path.split('/').any(|part| part == "..");
            if invalid || path.len() > 512 || !seen.insert(path.clone()) {
                None
            } else {
                Some(path)
            }
        })
        .collect()
}

fn package_script_args(manager: &str, name: &str) -> Vec<String> {
    if manager == "yarn" {
        vec![name.to_string()]
    } else {
        vec!["run".to_string(), name.to_string(), "--".to_string()]
    }
}

fn is_javascript_test(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [
        ".test.ts",
        ".test.tsx",
        ".test.js",
        ".test.jsx",
        ".spec.ts",
        ".spec.tsx",
        ".spec.js",
        ".spec.jsx",
    ]
    .iter()
    .any(|suffix| lower.ends_with(suffix))
        || lower.contains("/__tests__/")
}

fn javascript_related_tests(root: &Path, changed: &[String]) -> Vec<String> {
    let sources = changed
        .iter()
        .filter(|path| {
            !is_javascript_test(path)
                && [".ts", ".tsx", ".js", ".jsx"]
                    .iter()
                    .any(|suffix| path.to_ascii_lowercase().ends_with(suffix))
        })
        .take(16)
        .map(|path| {
            let without_ext = path
                .rsplit_once('.')
                .map(|(value, _)| value)
                .unwrap_or(path);
            let stem = without_ext.rsplit('/').next().unwrap_or(without_ext);
            (without_ext.to_ascii_lowercase(), stem.to_ascii_lowercase())
        })
        .collect::<Vec<_>>();
    if sources.is_empty() {
        return Vec::new();
    }

    let mut matches = Vec::new();
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .max_depth(Some(12))
        .build();
    for entry in walker
        .flatten()
        .filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()))
        .take(5000)
    {
        let Ok(relative) = entry.path().strip_prefix(root) else {
            continue;
        };
        let relative = relative.to_string_lossy().replace('\\', "/");
        if !is_javascript_test(&relative) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() > 256 * 1024 {
            continue;
        }
        let Ok(text) = fs::read_to_string(entry.path()) else {
            continue;
        };
        let lower = text.to_ascii_lowercase();
        if sources.iter().any(|(module, stem)| {
            lower.contains(module)
                || lower.contains(&format!("/{stem}"))
                || lower.contains(&format!("'{stem}'"))
                || lower.contains(&format!("\"{stem}\""))
        }) {
            matches.push(relative);
            if matches.len() >= 8 {
                break;
            }
        }
    }
    matches.sort();
    matches
}

fn cargo_test_targets(files: &[String]) -> Vec<String> {
    files
        .iter()
        .filter_map(|path| {
            let rest = path.strip_prefix("tests/")?;
            if rest.contains('/') || !rest.ends_with(".rs") {
                return None;
            }
            Some(rest.trim_end_matches(".rs").to_string())
        })
        .collect()
}

fn python_test_files(root: &Path, files: &[String]) -> Vec<String> {
    let mut matches = Vec::new();
    for path in files.iter().filter(|path| path.ends_with(".py")) {
        let file_name = path.rsplit('/').next().unwrap_or(path);
        if file_name.starts_with("test_") || file_name.ends_with("_test.py") {
            matches.push(path.clone());
            continue;
        }
        let stem = file_name.trim_end_matches(".py");
        for candidate in [format!("tests/test_{stem}.py"), format!("test_{stem}.py")] {
            if root
                .join(candidate.replace('/', std::path::MAIN_SEPARATOR_STR))
                .is_file()
            {
                matches.push(candidate);
                break;
            }
        }
    }
    matches
}

fn go_test_packages(files: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    files
        .iter()
        .filter(|path| path.ends_with(".go"))
        .filter_map(|path| {
            let dir = path.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
            let package = if dir.is_empty() {
                "./".to_string()
            } else {
                format!("./{dir}")
            };
            seen.insert(package.clone()).then_some(package)
        })
        .collect()
}

// 任务 O2 运行时探测：探查本机可用的开发工具链及版本。
//
// 只读、不安装任何东西、不执行用户脚本；只对各工具跑一次 `--version` 之类的只读
// 查询。探测不到的命令标记 `available = false`，绝不编造本机不存在的工具链。
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Toolchain {
    /// 工具名（可执行文件名）。
    pub name: String,
    /// 本机是否存在该命令；dotnet 还必须能选中 SDK（仅有 runtime 不算）。
    pub available: bool,
    /// 探测到的版本字符串（仅当 available 且查询成功时）。
    pub version: Option<String>,
}

#[tauri::command]
pub async fn detect_toolchains<Runtime: tauri::Runtime>(app: tauri::AppHandle<Runtime>) -> Result<Vec<Toolchain>, String> {
    tauri::async_runtime::spawn_blocking(move || detect_toolchains_inner(&app.state::<ResourceState>()))
        .await.map_err(|error| format!("工具链探测线程异常：{error}"))
}

pub fn detect_toolchains_inner(resources: &ResourceState) -> Vec<Toolchain> {
    // 每个工具对应的只读版本查询参数；覆盖主流语言与包管理器。
    const PROBES: &[(&str, &[&str])] = &[
        ("node", &["--version"]),
        ("npm", &["--version"]),
        ("pnpm", &["--version"]),
        ("yarn", &["--version"]),
        ("bun", &["--version"]),
        ("python", &["--version"]),
        ("python3", &["--version"]),
        ("java", &["-version"]),
        ("go", &["version"]),
        ("cargo", &["--version"]),
        ("rustc", &["--version"]),
        ("dotnet", &["--version"]),
        ("ruby", &["--version"]),
        ("php", &["--version"]),
        ("swift", &["--version"]),
        ("dart", &["--version"]),
        ("flutter", &["--version"]),
        ("mvn", &["--version"]),
        ("gradle", &["--version"]),
        ("tsc", &["--version"]),
    ];
    PROBES
        .iter()
        .map(|(name, args)| {
            let exists = crate::terminal::command_exists((*name).to_string());
            let version = if !exists {
                None
            } else if *name == "dotnet" {
                dotnet_sdk_version(None, resources)
            } else {
                probe_toolchain_version(name, args, resources)
            };
            // dotnet host / runtime 的存在不等于有 SDK，不能据此提供 test/build。
            let available = exists && (*name != "dotnet" || version.is_some());
            Toolchain {
                name: (*name).to_string(),
                available,
                version,
            }
        })
        .collect()
}

/// `--version` 要成功选中 SDK，而 `--list-sdks` 不能证明 global.json 指定的 SDK 可用。
fn dotnet_sdk_version(cwd: Option<&Path>, resources: &ResourceState) -> Option<String> {
    probe_toolchain_version_in("dotnet", &["--version"], cwd, resources)
        .filter(|version| is_dotnet_sdk_version(version))
}

fn is_dotnet_sdk_version(version: &str) -> bool {
    // 接受正式与预览 SDK 版本，拒绝空输出、host 帮助或错误消息。
    let core = version.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<_> = core.split('.').collect();
    parts.len() == 3 && parts.iter().all(|part| {
        !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit())
    })
}

/// 对单个工具跑一次只读版本查询，5 秒超时；只取首行非空输出，截断到 120 字符。
/// `java -version` 等 stderr 版本输出也兼容。不安装、不执行项目脚本。
fn probe_toolchain_version(name: &str, args: &[&str], resources: &ResourceState) -> Option<String> {
    probe_toolchain_version_in(name, args, None, resources)
}

fn probe_toolchain_version_in(name: &str, args: &[&str], cwd: Option<&Path>, resources: &ResourceState) -> Option<String> {
    let mut command = background_command(name);
    if let Some(cwd) = cwd {
        command.current_dir(crate::process_command::command_working_directory(cwd));
    }
    if name == "dotnet" {
        // 禁止首次体验、遥测及 workload 通知；只查询当前目录所选 SDK。
        command.env("DOTNET_SKIP_FIRST_TIME_EXPERIENCE", "1")
            .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
            .env("DOTNET_NOLOGO", "1")
            .env("DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE", "1");
    }
    for arg in args {
        command.arg(arg);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    let (mut child, child_job) =
        crate::command_job::CommandJob::spawn(&mut command, |child| resources.attach_child(child)).ok()?;
    #[cfg(not(windows))]
    let mut child = {
        let mut child = command.spawn().ok()?;
        if resources.attach_child(&child).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        child
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    let _ = child.wait();
                    return None;
                }
                break;
            }
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let _ = child.wait();
    #[cfg(windows)]
    drop(child_job);
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    if out.trim().is_empty() {
        if let Some(mut stderr) = child.stderr.take() {
            let _ = stderr.read_to_string(&mut out);
        }
    }
    out.lines()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.trim().chars().take(120).collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn discovers_only_finite_non_watch_project_checks() {
        let root = std::env::temp_dir().join(format!(
            "codeghost-checks-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("pnpm-lock.yaml"), "lockfileVersion: 9").unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"scripts":{"test":"vitest run","lint":"eslint .","build":"vite build","dev":"vite --watch"}}"#,
        )
        .unwrap();
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname='demo'\nversion='0.1.0'",
        )
        .unwrap();

        fs::create_dir_all(root.join("tests")).unwrap();
        fs::write(root.join("tests/login.test.ts"), "test('login', () => {})").unwrap();
        fs::write(root.join("tests/auth.rs"), "#[test] fn auth() {}").unwrap();
        let checks = discover_checks(
            &root,
            vec!["tests/login.test.ts".into(), "tests/auth.rs".into()],
        );
        assert!(checks
            .iter()
            .any(|check| check.cmd == "pnpm" && check.args == ["run", "test"]));
        assert!(checks
            .iter()
            .any(|check| check.cmd == "cargo" && check.args == ["check"]));
        assert!(checks
            .iter()
            .any(|check| check.args.iter().any(|arg| arg.ends_with("login.test.ts"))));
        assert!(checks
            .iter()
            .any(|check| check.args == ["test", "--test", "auth"]));
        assert!(!checks
            .iter()
            .any(|check| check.args.iter().any(|arg| arg == "dev")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn confines_changed_paths_and_maps_targeted_tests() {
        let changed = normalize_changed_files(vec![
            "src\\auth.ts".into(),
            "../secret.ts".into(),
            "C:\\outside.ts".into(),
            "tests/test_auth.py".into(),
            "pkg/api/handler_test.go".into(),
        ]);
        assert_eq!(
            changed,
            [
                "src/auth.ts",
                "tests/test_auth.py",
                "pkg/api/handler_test.go"
            ]
        );
        assert_eq!(go_test_packages(&changed), ["./pkg/api"]);
        assert!(is_javascript_test("src/auth.spec.tsx"));
        assert_eq!(
            cargo_test_targets(&["tests/login_flow.rs".into()]),
            ["login_flow"]
        );
    }

    #[test]
    fn maps_javascript_sources_to_tests_that_import_them() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("src/__tests__")).unwrap();
        fs::write(
            root.path().join("src/auth.ts"),
            "export const login = () => true;",
        )
        .unwrap();
        fs::write(root.path().join("src/other.ts"), "export const other = 1;").unwrap();
        fs::write(
            root.path().join("src/__tests__/auth.test.ts"),
            "import { login } from '../auth'; test('login', login);",
        )
        .unwrap();
        fs::write(
            root.path().join("src/__tests__/other.test.ts"),
            "import { other } from '../other'; test('other', () => other);",
        )
        .unwrap();
        assert_eq!(
            javascript_related_tests(root.path(), &["src/auth.ts".into()]),
            ["src/__tests__/auth.test.ts"]
        );
    }

    #[test]
    fn dotnet_sdk_version_rejects_host_help_and_accepts_preview() {
        for version in ["8.0.408", "9.0.100-preview.7.24407.12", "10.0.100-rc.1"] {
            assert!(is_dotnet_sdk_version(version), "{version}");
        }
        for version in ["", "No .NET SDKs were found.", "Usage: dotnet", "9.0", "9.x.100"] {
            assert!(!is_dotnet_sdk_version(version), "{version}");
        }
    }

    #[test]
    fn workspace_discovery_rejects_unavailable_pinned_dotnet_sdk() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("App.csproj"), "<Project></Project>").unwrap();
        fs::write(root.path().join("global.json"),
            r#"{"sdk":{"version":"9999.0.100","rollForward":"disable","allowPrerelease":false}}"#).unwrap();
        let raw = verification_ecosystems::discover_checks_full(root.path(), vec![]);
        assert!(raw.iter().any(|check| check.cmd == "dotnet"));
        assert!(dotnet_sdk_version(Some(root.path()), &ResourceState::default()).is_none());
        let workspace = WorkspaceState::new(root.path().to_path_buf());
        let checks = discover_project_checks_in_workspace(&workspace, None, None, &ResourceState::default()).unwrap();
        assert!(!checks.iter().any(|check| check.cmd == "dotnet"), "{checks:?}");
    }

    #[test]
    #[ignore = "显式环境验收：本机必须只有 dotnet host/runtime 而无 SDK"]
    fn runtime_only_dotnet_is_unavailable_in_production_paths() {
        assert!(crate::terminal::command_exists("dotnet".into()), "本机应有 dotnet host");
        let listed = background_command("dotnet").arg("--list-sdks")
            .stdin(Stdio::null()).output().unwrap();
        assert!(listed.status.success());
        assert!(String::from_utf8_lossy(&listed.stdout).trim().is_empty(), "此测试仅适用无 SDK 环境");
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("App.csproj"), "<Project></Project>").unwrap();
        let workspace = WorkspaceState::new(root.path().to_path_buf());
        let checks = discover_project_checks_in_workspace(&workspace, None, None, &ResourceState::default()).unwrap();
        assert!(!checks.iter().any(|check| check.cmd == "dotnet"));
        let toolchains = detect_toolchains_inner(&ResourceState::default());
        let dotnet = toolchains.iter().find(|item| item.name == "dotnet").unwrap();
        assert!(!dotnet.available);
        assert!(dotnet.version.is_none());
        println!("host=true; SDK list empty; checks={checks:?}; toolchain={dotnet:?}");
    }

    #[cfg(windows)]
    #[test]
    fn toolchain_probe_deadline_covers_inherited_output_pipes() {
        if !crate::terminal::command_exists("node.exe".into()) {
            eprintln!("BLOCKED: node.exe unavailable; inherited-pipe regression needs Node.js");
            return;
        }
        let script = r#"const {spawn}=require('child_process'); const child=spawn(process.execPath,['-e','setTimeout(()=>{},8000)'],{stdio:'inherit'}); child.unref(); console.log('fixture-version');"#;
        let started = std::time::Instant::now();
        let version = probe_toolchain_version_in("node.exe", &["-e", script], None, &ResourceState::default());
        assert_eq!(version.as_deref(), Some("fixture-version"));
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "后代持有输出管道不得越过探测期限"
        );
    }

    #[test]
    fn detect_toolchains_returns_all_probes_and_marks_missing_without_version() {
        // 只读探测：不安装、不写盘；不存在的命令标 available=false 且无版本，不编造。
        let toolchains = detect_toolchains_inner(&ResourceState::default());
        assert_eq!(toolchains.len(), 20, "应返回全部探测项");
        assert!(toolchains.iter().all(|toolchain| !toolchain.name.is_empty()));
        for toolchain in &toolchains {
            if !toolchain.available {
                assert!(toolchain.version.is_none(), "不存在的命令不应有版本：{}", toolchain.name);
            }
        }
    }
}
