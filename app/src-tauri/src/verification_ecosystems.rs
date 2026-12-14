//! 任务 O2 的核心：按生态识别清单、发现验证命令，并做能力过滤。
//!
//! 本模块产出 `discover_checks_full` 的完整结果，覆盖文档列出的 16 种生态，
//! 并在 monorepo 场景下把"工作目录"通过命令参数（manager `-C`/`--prefix`、
//! `cargo --manifest-path`、`mvn -f`、`dotnet test <csproj>` 等）表达出来，
//! 绝不把 `cd dir && cmd` 这类 shell 拼串塞进返回值。
//!
//! 能力过滤（`filter_checks_by_capability`）只保留本机确实可用的程序：
//! - 复用 `crate::terminal::command_exists` 探测可执行文件是否存在（不安装、不执行用户脚本）。
//! - 对 `python -m <module>` 类命令，额外检查安装位置的模块 spec，不执行目标模块初始化。
//!
//! 设计约束：只读分析清单；不自动安装工具链；不返回常驻/递归 watch 命令当验证。

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::process::Stdio;

use crate::process_command::background_command;
use crate::verification::ProjectCheck;

/// 完整版检查发现：覆盖全部 16 生态 + monorepo 子包定向。
///
/// `changed_files` 为相对工作区根的路径列表；空列表表示全量分析。
#[cfg(test)]
pub fn discover_checks_full(root: &Path, changed_files: Vec<String>) -> Vec<ProjectCheck> {
    discover_check_contract(root, changed_files).0
}

#[cfg(test)]
pub fn discover_check_contract(root: &Path, changed_files: Vec<String>) -> (Vec<ProjectCheck>, usize) {
    let (checks, omitted, incomplete) = discover_with_scope(root, changed_files);
    (checks, omitted + incomplete)
}

pub(super) fn discover_with_scope(root: &Path, changed_files: Vec<String>) -> (Vec<ProjectCheck>, usize, usize) {
    let input_complete = changed_files.len() <= 64 && changed_files.iter().all(|s| {
        s.len() <= 512 && !s.contains(':') && !s.chars().any(char::is_control)
            && s.split(['/', '\\']).all(|p| !p.is_empty() && p.trim() == p && p != "." && p != "..")
    });
    let changed = if input_complete { super::normalize_changed_files(changed_files) } else { Vec::new() };
    let mut collector = Collector::new(28);
    let scan = super::project_ecosystems::scan_workspaces(root);
    use super::project_ecosystems::WorkspaceKind;
    let mut incomplete = scan.incomplete;
    let mut node_confined = false;
    let mut cargo_confined = false;
    let mut plans = Vec::new();
    for workspace in &scan.kinds {
        let mut impact = super::verification_impact::plan(root, &scan, workspace, &changed, input_complete);
        match workspace {
            WorkspaceKind::Node { .. } => node_confined = impact.confined,
            WorkspaceKind::Cargo { .. } => cargo_confined = impact.confined,
            _ => impact.targets = collect_affected_members(workspace, &changed).into_iter()
                .map(|path| (path, "改动所属子项目".into())).collect(),
        }
        incomplete += impact.incomplete;
        plans.push((workspace, impact.targets));
    }
    detect_node(root, &scan, &changed, &mut collector, node_confined);
    detect_rust(root, &changed, &mut collector, cargo_confined);
    detect_python(root, &changed, &mut collector);
    detect_go(root, &changed, &mut collector, false);
    detect_maven(root, &mut collector, false);
    detect_gradle(root, &mut collector);
    detect_dotnet(root, &mut collector, false);

    // 文档列出的其余生态（之前未覆盖的部分）。
    detect_c_cpp(root, &mut collector);
    detect_php(root, &mut collector);
    detect_ruby(root, &mut collector);
    detect_kotlin(root, &mut collector);
    detect_swift(root, &mut collector);
    detect_dart(root, &mut collector);
    detect_scala(root, &mut collector);
    detect_elixir(root, &mut collector);
    detect_mini_program(root, &mut collector);
    detect_harmony(root, &mut collector);

    // monorepo：对受影响的子包追加"参数化工作目录"的定向检查。
    for (workspace, targets) in plans {
        apply_monorepo_targeting(root, &scan, workspace, &targets, &mut collector);
    }
    let omitted = collector.seen.len().saturating_sub(collector.checks.len());
    (collector.checks, omitted, incomplete)
}

/// 能力过滤：只保留本机可用的检查。
///
/// - `program_exists(cmd)`：探测可执行文件是否存在（实现里应接到 `command_exists`）。
/// - `python_module(module)`：探测 `python -m <module>` 的模块是否可 import。
/// - `dotnet_sdk()`：探测当前工作区能否选择可用的 .NET SDK；只有 host 不足以运行 test。
///
/// 返回的新列表保持原顺序。.NET SDK 每次过滤最多探测一次，不跨工作区缓存。
#[cfg(test)]
pub fn filter_checks_by_capability(
    checks: Vec<ProjectCheck>,
    program_exists: &dyn Fn(&str) -> bool,
    python_module: &dyn Fn(&str) -> bool,
    dotnet_sdk: &dyn Fn() -> bool,
) -> Vec<ProjectCheck> {
    assess_checks_by_capability(checks, program_exists, python_module, dotnet_sdk).checks
}

/// 同一次探测同时保留可执行检查与缺失原因，避免过滤为空后 Agent 丢失恢复线索。
pub fn assess_checks_by_capability(
    checks: Vec<ProjectCheck>,
    program_exists: &dyn Fn(&str) -> bool,
    python_module: &dyn Fn(&str) -> bool,
    dotnet_sdk: &dyn Fn() -> bool,
) -> super::ProjectCheckReport {
    let mut report = super::ProjectCheckReport { checks: vec![], unavailable: vec![], complete: true, omitted_checks: 0, incomplete_manifests: 0 };
    let mut programs = std::collections::HashMap::new();
    let mut modules = std::collections::HashMap::new();
    let mut sdk = None;
    for check in checks {
        let wrapper = check.cmd == "./gradlew" || check.cmd == "gradlew.bat";
        let missing = if !wrapper && !*programs.entry(check.cmd.clone()).or_insert_with(|| program_exists(&check.cmd)) {
            Some(("program_missing", check.cmd.clone()))
        } else if check.cmd == "dotnet" && !*sdk.get_or_insert_with(dotnet_sdk) {
            Some(("dotnet_sdk_unavailable", "dotnet SDK（含当前工作区 global.json 版本选择）".into()))
        } else if check.cmd == "python" && check.args.first().map(String::as_str) == Some("-m") {
            match check.args.get(1) {
                Some(module) if !*modules.entry(module.clone()).or_insert_with(|| python_module(module)) =>
                    Some(("python_module_missing", format!("python -m {module}"))),
                _ => None,
            }
        } else { None };
        if let Some((reason, requirement)) = missing {
            report.unavailable.push(super::UnavailableProjectCheck { check, reason: reason.into(), requirement });
        } else {
            report.checks.push(check);
        }
    }
    report
}

/// 探测 `python -m <module>` 的顶层模块是否安装，不导入目标模块。
///
/// 隔离搜索路径、跳过 site 初始化，直接派生 Python（不经 shell）且两秒超时。
/// 不安装工具链，也不把项目同名模块当成已安装工具。
pub fn python_module_available(module: &str) -> bool {
    if module.is_empty()
        || !module
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '.')
    {
        return false;
    }
    // 只查顶层模块，find_spec 不导入目标；-I 排除项目目录和 PYTHONPATH，-S 跳过 site 初始化。
    if module.contains('.') { return false; }
    let mut command = background_command("python");
    command.args(["-I", "-S", "-c",
        "import sys,sysconfig,importlib.machinery; p=sysconfig.get_paths(); sys.exit(0 if importlib.machinery.PathFinder.find_spec(sys.argv[1], [p['purelib'],p['platlib']]) is not None else 1)", module])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let Ok(mut child) = command.spawn() else { return false; };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(10)),
            _ => { let _ = child.kill(); let _ = child.wait(); return false; }
        }
    }
}

// ---- 检查收集器 ----

struct Collector {
    checks: Vec<ProjectCheck>,
    seen: HashSet<String>,
    cap: usize,
}

impl Collector {
    fn new(cap: usize) -> Self {
        Self {
            checks: Vec::new(),
            seen: HashSet::new(),
            cap,
        }
    }

    fn push(&mut self, label: &str, cmd: &str, args: &[&str], source: &str) {
        let key = format!("{cmd}\0{}", args.join("\0"));
        if self.seen.insert(key) && self.checks.len() < self.cap {
            self.checks.push(ProjectCheck {
                label: label.to_string(),
                cmd: cmd.to_string(),
                args: args.iter().map(|value| value.to_string()).collect(),
                source: source.to_string(),
            });
        }
    }

    fn push_strings(&mut self, label: &str, cmd: &str, args: Vec<String>, source: &str) {
        let key = format!("{cmd}\0{}", args.join("\0"));
        if self.seen.insert(key) && self.checks.len() < self.cap {
            self.checks.push(ProjectCheck {
                label: label.to_string(),
                cmd: cmd.to_string(),
                args,
                source: source.to_string(),
            });
        }
    }
}

// ---- monorepo 子包定位与定向命令 ----

fn collect_affected_members(workspace: &super::project_ecosystems::WorkspaceKind, changed: &[String]) -> Vec<String> {
    let mut affected: Vec<String> = Vec::new();
    for file in changed {
        if let Some(member) = super::project_ecosystems::locate_member(workspace, file) {
            if !affected.contains(&member.relative) {
                affected.push(member.relative.clone());
            }
        }
    }
    affected
}

pub(super) fn has_member_test(package: &serde_json::Value) -> bool {
    package.get("scripts").and_then(|value| value.as_object())
        .is_some_and(|scripts| script_is_bounded("test", scripts, &mut HashSet::new()))
}

fn apply_monorepo_targeting(
    root: &Path,
    scan: &super::project_ecosystems::WorkspaceScan,
    workspace: &super::project_ecosystems::WorkspaceKind,
    affected: &[(String, String)],
    collector: &mut Collector,
) {
    use super::project_ecosystems::{WorkspaceKind, WorkspaceMember};
    let members: &[WorkspaceMember] = match workspace {
        WorkspaceKind::Node { members, .. } => members,
        WorkspaceKind::Cargo { members } => members,
        WorkspaceKind::Maven { modules } => modules,
        WorkspaceKind::DotNet { projects } => projects,
        WorkspaceKind::None => return,
    };
    for (relative, source) in affected {
        let Some(member) = members.iter().find(|member| &member.relative == relative) else {
            continue;
        };
        match workspace {
            WorkspaceKind::Node { manager, .. } => {
                let manifest = root.join(&member.relative).join("package.json");
                let Some(package) = scan.manifests.get(&manifest)
                    .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok()) else { continue; };
                if !has_member_test(&package) { continue; }
                let args = node_dir_args(manager, &member.relative, "test");
                collector.push_strings(
                    &format!("子包 {} 测试", member.name),
                    manager,
                    args,
                    source,
                );
            }
            WorkspaceKind::Cargo { .. } => {
                collector.push(
                    &format!("子包 {} 测试", member.name),
                    "cargo",
                    &["test", "--manifest-path", &format!("{}/Cargo.toml", member.relative)],
                    source,
                );
            }
            WorkspaceKind::Maven { .. } => {
                collector.push(
                    &format!("子包 {} 测试", member.name),
                    "mvn",
                    &["-f", &format!("{}/pom.xml", member.relative), "test"],
                    "monorepo 子包（参数化工作目录）",
                );
            }
            WorkspaceKind::DotNet { .. } => {
                collector.push(
                    &format!("子包 {} 测试", member.name),
                    "dotnet",
                    &["test", &member.relative],
                    "monorepo 子包（参数化工作目录）",
                );
            }
            WorkspaceKind::None => {}
        }
    }
}

/// 在子包目录里运行某个 npm script，工作目录用 manager 自带的参数表达，不拼 shell。
fn node_dir_args(manager: &str, dir: &str, script: &str) -> Vec<String> {
    match manager {
        "npm" => vec!["--prefix".into(), dir.into(), "run".into(), script.into()],
        "yarn" => vec!["--cwd".into(), dir.into(), script.into()],
        _ => vec!["-C".into(), dir.into(), script.into()], // pnpm / bun
    }
}

// ---- 各生态识别 ----

fn detect_node(
    root: &Path,
    scan: &super::project_ecosystems::WorkspaceScan,
    changed: &[String],
    collector: &mut Collector,
    confined: bool,
) {
    let Some(text) = scan.manifests.get(&root.join("package.json")) else { return; };
    let Ok(package) = serde_json::from_str::<serde_json::Value>(text) else { return; };
    let manager = super::project_ecosystems::node_manager(root);

    if let Some(scripts) = package.get("scripts").and_then(|value| value.as_object()) {
        if let Some(script) = scripts.get("test").filter(|_| !confined).and_then(|value| value.as_str()) {
            let normalized = script.to_ascii_lowercase();
            let direct_tests = changed
                .iter()
                .filter(|path| super::is_javascript_test(path))
                .take(8)
                .cloned()
                .collect::<Vec<_>>();
            let js_tests = if direct_tests.is_empty() {
                super::javascript_related_tests(root, changed)
            } else {
                direct_tests
            };
            if script_is_bounded("test", scripts, &mut HashSet::new()) && !js_tests.is_empty() && (normalized.contains("vitest") || normalized.contains("jest")) {
                let mut args = super::package_script_args(manager, "test");
                if normalized.contains("vitest") && !normalized.contains("vitest run") {
                    args.push("--run".to_string());
                } else if normalized.contains("jest") {
                    args.push("--runInBand".to_string());
                }
                // 相关 JS 测试优先使用“指定文件”命令，确保一次性、可结束；
                // 不先追加全量脚本（全量跑整仓测试会变成瓶颈）。
                let file_args: Vec<String> = args
                    .iter()
                    .cloned()
                    .chain(js_tests.iter().cloned())
                    .collect();
                collector.push(
                    "相关 JavaScript 测试（指定文件）",
                    manager,
                    &file_args.iter().map(String::as_str).collect::<Vec<_>>(),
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
            // 子包 test 不能替代根级类型检查、lint 或构建。
            if (confined && name == "test") || !script_is_bounded(name, scripts, &mut HashSet::new()) {
                continue;
            }
            let args = if manager == "yarn" || manager == "bun" {
                vec![name.to_string()]
            } else {
                vec!["run".to_string(), name.to_string()]
            };
            collector.push_strings(label, manager, args, "package.json");
        }
    }

    // 微信小程序等场景可能只有 project.config.json；此处仅处理标准 Node 包。
}

fn detect_rust(root: &Path, changed: &[String], collector: &mut Collector, confined: bool) {
    if !root.join("Cargo.toml").is_file() {
        return;
    }
    for target in super::cargo_test_targets(changed).into_iter().take(4) {
        collector.push(
            "相关 Rust 集成测试",
            "cargo",
            &["test", "--test", &target],
            "改动文件 + Cargo.toml",
        );
    }
    if confined {
        return;
    }
    collector.push("Rust 测试", "cargo", &["test"], "Cargo.toml");
    collector.push("Rust 编译检查", "cargo", &["check"], "Cargo.toml");
}

fn detect_python(root: &Path, changed: &[String], collector: &mut Collector) {
    let has_config = root.join("pyproject.toml").is_file()
        || root.join("pytest.ini").is_file()
        || root.join("setup.cfg").is_file();
    let requirements_pytest = root.join("requirements.txt").is_file()
        && fs::read_to_string(root.join("requirements.txt"))
            .map(|text| text.to_ascii_lowercase().contains("pytest"))
            .unwrap_or(false);
    if !has_config && !requirements_pytest {
        return;
    }
    for test in super::python_test_files(root, changed).into_iter().take(8) {
        collector.push(
            "相关 Python 测试",
            "python",
            &["-m", "pytest", &test],
            "改动文件 + Python 项目配置",
        );
    }
    collector.push("Python 测试", "python", &["-m", "pytest"], "Python 项目配置");
    collector.push("Python Lint", "python", &["-m", "ruff", "check", "."], "Python 项目配置");
}

fn detect_go(root: &Path, changed: &[String], collector: &mut Collector, confined: bool) {
    if !root.join("go.mod").is_file() {
        return;
    }
    for package in super::go_test_packages(changed).into_iter().take(6) {
        collector.push(
            "相关 Go 包测试",
            "go",
            &["test", &package],
            "改动文件 + go.mod",
        );
    }
    if confined {
        return;
    }
    collector.push("Go 测试", "go", &["test", "./..."], "go.mod");
}

fn detect_maven(root: &Path, collector: &mut Collector, confined: bool) {
    if root.join("pom.xml").is_file() && !confined {
        collector.push("Maven 测试", "mvn", &["test"], "pom.xml");
    }
}

fn detect_gradle(root: &Path, collector: &mut Collector) {
    let has_wrapper = root.join("gradlew").is_file() || root.join("gradlew.bat").is_file();
    // 仅当 wrapper 存在时登记，避免假设全局 `gradle` 已安装。
    if has_wrapper {
        let executable = if cfg!(windows) { "gradlew.bat" } else { "./gradlew" };
        collector.push("Gradle 测试", executable, &["test"], "Gradle Wrapper");
    }
}

fn detect_dotnet(root: &Path, collector: &mut Collector, confined: bool) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let has_dotnet = entries.flatten().any(|entry| {
        entry
            .path()
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| matches!(value.to_ascii_lowercase().as_str(), "sln" | "csproj" | "fsproj"))
    });
    if has_dotnet && !confined {
        collector.push(".NET 测试", "dotnet", &["test"], ".NET 项目文件");
    }
}

// ---- 文档列出的其余生态（之前未覆盖） ----

fn detect_c_cpp(root: &Path, collector: &mut Collector) {
    if root.join("CMakeLists.txt").is_file() {
        collector.push("C/C++ 测试（ctest）", "ctest", &["--test-dir", "build"], "CMakeLists.txt");
    }
    if root.join("Makefile").is_file() {
        collector.push("C/C++ 测试（make）", "make", &["test"], "Makefile");
    }
    if root.join("meson.build").is_file() {
        collector.push("Meson 测试", "meson", &["test"], "meson.build");
    }
}

fn detect_php(root: &Path, collector: &mut Collector) {
    let path = root.join("composer.json");
    if !path.is_file() {
        return;
    }
    if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(scripts) = value.get("scripts").and_then(|value| value.as_object()) {
                if let Some(script) = scripts.get("test").and_then(|value| value.as_str()) {
                    if !is_resident_or_watch(script) {
                        collector.push("PHP 测试", "composer", &["run-script", "test"], "composer.json");
                    }
                }
            }
        }
    }
    collector.push("PHPUnit", "phpunit", &[], "composer.json");
    // 针对改动里的 PHP 文件逐个做语法检查（不依赖整仓）。
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.ends_with(".php") {
                collector.push("PHP 语法检查", "php", &["-l", &file_name], "composer.json");
                break;
            }
        }
    }
}

fn detect_ruby(root: &Path, collector: &mut Collector) {
    if root.join("Gemfile").is_file() {
        collector.push("Ruby 测试", "bundle", &["exec", "rspec"], "Gemfile");
        collector.push("Ruby Rake 测试", "rake", &["test"], "Gemfile");
    }
}

fn detect_kotlin(root: &Path, collector: &mut Collector) {
    let has_gradle = root.join("build.gradle.kts").is_file() || root.join("build.gradle").is_file();
    let uses_wrapper = root.join("gradlew").is_file() || root.join("gradlew.bat").is_file();
    if has_gradle && !uses_wrapper {
        collector.push("Gradle 测试", "gradle", &["test"], "build.gradle");
    }
}

fn detect_swift(root: &Path, collector: &mut Collector) {
    if root.join("Package.swift").is_file() {
        collector.push("Swift 测试", "swift", &["test"], "Package.swift");
    }
}

fn detect_dart(root: &Path, collector: &mut Collector) {
    if root.join("pubspec.yaml").is_file() {
        collector.push("Flutter 测试", "flutter", &["test"], "pubspec.yaml");
        collector.push("Dart 测试", "dart", &["test"], "pubspec.yaml");
    }
}

fn detect_scala(root: &Path, collector: &mut Collector) {
    if root.join("build.sbt").is_file() {
        collector.push("Scala 测试", "sbt", &["test"], "build.sbt");
    }
}

fn detect_elixir(root: &Path, collector: &mut Collector) {
    if root.join("mix.exs").is_file() {
        collector.push("Elixir 测试", "mix", &["test"], "mix.exs");
    }
}

fn detect_mini_program(root: &Path, collector: &mut Collector) {
    if root.join("project.config.json").is_file() && root.join("package.json").is_file() {
        // 小程序无标准测试，复用 tsc / eslint；能力过滤会剔除未安装项。
        collector.push("小程序类型检查", "tsc", &["-b"], "project.config.json");
        collector.push("小程序 Lint", "eslint", &["."], "project.config.json");
    }
}

fn detect_harmony(root: &Path, collector: &mut Collector) {
    if root.join("oh-package.json5").is_file() || root.join("build-profile.json5").is_file() {
        collector.push("鸿蒙测试", "hvigor", &["test"], "oh-package.json5");
    }
}

/// 判断一个 npm script 是否为常驻/递归 watch，从而不应作为验证命令返回。
///
/// 覆盖：`vite`（默认 dev server，常驻）、`vitest`（默认 watch，除非显式 `run`）、
/// `--watch`/` watch`、`webpack-dev-server`、`webpack serve`、`nodemon`、
/// `ts-node-dev`、以及 `concurrently` 这类会把 watch 嵌套转发的脚本。
/// 这些是"改一个包却跑全仓测试会变成瓶颈"之外更危险的常驻陷阱。
fn script_is_bounded(name: &str, scripts: &serde_json::Map<String, serde_json::Value>, visiting: &mut HashSet<String>) -> bool {
    if visiting.len() >= 16 || !visiting.insert(name.to_string()) { return false; }
    let Some(script) = scripts.get(name).and_then(|value| value.as_str()) else { return false; };
    if script.trim().is_empty() || is_resident_or_watch(script) { return false; }
    for hook in [format!("pre{name}"), format!("post{name}")] {
        if scripts.contains_key(&hook) && !script_is_bounded(&hook, scripts, visiting) { return false; }
    }
    let words: Vec<_> = script.split_whitespace().collect();
    for (index, word) in words.iter().enumerate() {
        if ["npm", "pnpm", "yarn", "bun"].contains(word) {
            let Some(next) = words.get(index + 1) else { return false; };
            let target = if *next == "run" { words.get(index + 2).copied() } else { Some(*next) };
            let Some(target) = target else { return false; };
            // 不猜测动态脚本名或启动/安装类命令；未知分发拒绝作为自动验证。
            if !scripts.contains_key(target) || !script_is_bounded(target, scripts, visiting) { return false; }
        }
    }
    visiting.remove(name);
    true
}

fn is_resident_or_watch(script: &str) -> bool {
    let lower = script.to_ascii_lowercase();
    if lower.contains("--watch") || lower.contains(" watch") || lower.contains("--mode watch") {
        return true;
    }
    if lower.contains("concurrently")
        || lower.starts_with("nodemon")
        || lower.starts_with("ts-node-dev")
        || lower.starts_with("webpack-dev-server")
        || lower.starts_with("webpack serve")
    {
        return true;
    }
    // vitest 默认 watch，只有显式 `run` 才是一次性验证。
    if lower.starts_with("vitest") {
        return !lower.contains("run");
    }
    // vite 作为验证命令默认是 dev server（常驻），除非显式 `build`。
    if lower.starts_with("vite") && !lower.contains("build") {
        return true;
    }
    false
}
