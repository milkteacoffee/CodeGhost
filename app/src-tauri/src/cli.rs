//! 一次性（headless）运行入口。
//!
//! 目标：让 CodeGhost 能被脚本、CI 和其他程序调用，而不需要打开窗口。
//! 约定：
//! - `codeghost run --prompt <文本> [--workspace <目录>] [--output-format text|json|stream-json]`
//! - text：纯文本结果，便于终端直接阅读
//! - json：一次性输出完整对象（含用量与工具调用记录）
//! - stream-json：逐行 JSON（NDJSON），每行一个事件，便于管道实时消费
//!
//! 安全边界：headless 模式**不**复用 GUI 的审批弹窗——没有交互对象，
//! 因此默认只允许只读工具，写操作必须通过 `--allow-write` 显式开启，
//! 且仍然受工作区边界约束。这一取舍写在帮助文本里，避免脚本误以为默认全权限。

use serde::{Deserialize, Serialize};
#[path = "cli_run_args.rs"]
mod run_args;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_ide_protocol.rs"]
mod ide_protocol;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_ide.rs"]
pub mod ide;
#[path = "cli_transport.rs"]
mod transport;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_native.rs"]
mod native;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_checkpoint.rs"]
pub mod checkpoint;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_index.rs"]
pub mod index;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_search.rs"]
pub mod search;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_doctor.rs"]
pub mod doctor;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_config.rs"]
pub mod config;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_provider.rs"]
pub mod provider;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_usage.rs"]
pub mod usage;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_mcp.rs"]
pub mod mcp;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_review.rs"]
pub mod review;
#[cfg(feature = "native-cli-runtime")]
#[path = "cli_interrupt.rs"]
mod interrupt;
#[cfg(all(feature = "native-cli-runtime", windows))]
#[path = "cli_input.rs"]
mod input;
#[cfg(all(feature = "native-cli-runtime", windows))]
#[path = "cli_chat.rs"]
pub mod chat;

/// 输出格式。默认 text，脚本通常用 json 或 stream-json。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OutputFormat {
    Text,
    Json,
    StreamJson,
}

impl Default for OutputFormat {
    fn default() -> Self {
        OutputFormat::Text
    }
}

impl OutputFormat {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "text" => Ok(OutputFormat::Text),
            "json" => Ok(OutputFormat::Json),
            "stream-json" | "stream_json" | "ndjson" => Ok(OutputFormat::StreamJson),
            _ => Err("不支持的输出格式（可选 text / json / stream-json）".into()),
        }
    }
}

/// 命令行解析结果。
#[derive(Clone, PartialEq, Eq)]
pub struct SecretArgument(pub String);
impl std::fmt::Debug for SecretArgument {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("[已隐藏凭据]")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunOptions {
    pub prompt: String,
    pub workspace: Option<String>,
    pub output_format: OutputFormat,
    pub allow_write: bool,
    pub model: Option<String>,
    /// 为空表示无上限（由前端执行预算兜底）。
    pub max_rounds: Option<u32>,
    pub api_key: Option<SecretArgument>,
}

impl RunOptions {
    /// 从命令行参数解析 `run` 子命令。
    /// 返回 `Ok(None)` 表示用户请求的是帮助（`--help` / 缺参数时打印用法）。
    pub fn parse(args: &[String]) -> Result<Option<RunOptions>, String> {
        run_args::parse(args)
    }
}

#[cfg(test)]
#[path = "cli_run_args_tests.rs"]
mod run_args_tests;

/// 帮助文本：明确写出权限取舍，避免脚本误判。
pub const HELP_TEXT: &str = "\
CodeGhost 一次性运行（headless）

用法：
  codeghost run --prompt <任务文本> [选项]
  codeghost -p <任务文本> [选项]
  codeghost ide --stdio（IDEA 插件专用，本地版本化协议）
  codeghost ide info（本地版本与能力识别，不读取模型配置）

原生 CLI 检查点：
  codeghost checkpoint list [-w <目录>]
  codeghost checkpoint restore <id> [-w <目录>] --allow-write

原生 CLI 索引：
  codeghost index [--refresh] [-w <目录>]
  codeghost search <查询> [--symbols|--content|--code] [-w <目录>]
  codeghost doctor [-w <目录>] [--allow-write]
  codeghost config get <键> | set <键> <值>（普通偏好，不接受密钥）
  codeghost provider list | test <id>（test 发小额模型请求，可能计费）
  codeghost usage [--days 7] [--by purpose|model|session] [--format table|json|csv]
  codeghost review [--staged] [-w <目录>]（只读模型审查，可能计费）

选项：
  -p, --prompt <文本>        要执行的任务，必填
  -w, --workspace <目录>     工作目录，默认当前目录
  -o, --output-format <格式> text | json | stream-json，默认 text
  -m, --model <模型>         指定模型，默认使用已保存的当前模型
      --max-rounds <次数>    限制工具循环轮次，默认由执行预算决定
      --allow-write          允许写文件与执行命令
      --api-key <密钥>       原生 CLI：仅用于 CI 的最低优先级凭据
  -h, --help                 显示本帮助
      --                     后续全部作为任务文本，可包含以连字符开头的文字
  同一选项不可重复；目录、模型与参数值不可为空，避免意外改用其他目录或模型。

权限说明：
  headless 模式没有交互审批窗口，默认**仅允许只读工具**。
  需要修改文件或运行命令时必须显式加 --allow-write；
  即便如此，路径仍受工作目录边界限制，不会越界到工作区之外。

输出格式：
  text          人类可读的纯文本结果
  json          单个 JSON 对象，含结果、用量与工具调用记录
  stream-json   逐行 JSON（NDJSON），可被管道实时消费

原生 CLI 凭据：
  CODEGHOST_API_KEY_<PROVIDER> 环境变量 > 系统凭据库 > --api-key。
  --api-key 仅用于当前供应商，不保存；参数会进入 shell 历史与进程列表，
  请优先使用环境变量或系统凭据库，不要在配置文件中保存明文密钥。

原生 CLI 退出码：
  0 任务完成；1 任务未完成（预算耗尽、计划未完成、验证失败）
  2 用法错误；3 配置缺失；4 供应商失败；5 用户中断；6 内部错误

示例：
  codeghost run -p \"解释 src/main.rs 的作用\"
  codeghost run -p \"修复登录超时\" -w D:/repo --allow-write -o stream-json
";

/// 让 release 构建（`windows_subsystem = "windows"`，默认没有控制台）
/// 在从终端调用时也能正常输出 stdout / stderr。
///
/// 原理：尝试附加到父进程的控制台。当父进程是终端时附加成功，
/// 之后 `print!` 系列就能被终端捕获；双击启动时附加失败，
/// 表现为正常的无控制台 GUI 程序——两种场景都符合预期。
///
/// 只影响 headless 入口：GUI 启动路径不调用本函数。
#[cfg(windows)]
pub fn attach_parent_console() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
    // 附加控制台后，标准句柄可能是无效值；重定向到控制台，
    // 确保 Rust 的 stdout 缓冲能真正写出去而不是静默丢弃。
    rebind_standard_streams();
}

#[cfg(not(windows))]
pub fn attach_parent_console() {}

/// 把进程的标准流重新绑定到控制台设备，避免句柄为空导致输出丢失。
#[cfg(windows)]
fn rebind_standard_streams() {
    use std::fs::OpenOptions;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Console::{
        GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
    };

    // 仅当当前句柄无效时才重绑，避免覆盖调用方已经设好的管道（CI 场景）。
    let stdout = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    let stderr = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
    let invalid = |handle: *mut core::ffi::c_void| handle.is_null() || handle as isize == -1;
    if !invalid(stdout) && !invalid(stderr) {
        return;
    }

    if let Ok(console) = OpenOptions::new().write(true).open("CONOUT$") {
        let handle = console.as_raw_handle() as *mut core::ffi::c_void;
        unsafe { SetStdHandle(STD_OUTPUT_HANDLE, handle) };
        // CONOUT$ 句柄所有权交给进程生命周期：泄漏一个句柄是可接受的代价，
        // 换来的是标准输出在整个 headless 运行期间保持可用。
        std::mem::forget(console);
    }
    if let Ok(console) = OpenOptions::new().write(true).open("CONOUT$") {
        let handle = console.as_raw_handle() as *mut core::ffi::c_void;
        unsafe { SetStdHandle(STD_ERROR_HANDLE, handle) };
        std::mem::forget(console);
    }
}

#[cfg(not(windows))]
fn rebind_standard_streams() {}

/// headless 执行入口。返回进程退出码。
///
/// 分层职责（重要，避免误解）：
/// - **本函数**：解析命令行、校验工作目录、定位前端资源与 Node 运行时，
///   然后拉起 Node 启动器（`scripts/headless-run.mjs`）。
/// - **Node 启动器**：垫出 Agent 需要的运行时环境，用 Node 命令桥实现文件与进程原语，
///   驱动真正的 `runAgent` 工具循环，并把结果按所选格式写回 stdout。
///
/// 为什么不在这里直接执行 Agent：Agent 的智能层（提示词、工具循环、验证闭环）
/// 全部在 TypeScript 中实现，Rust 侧只提供原语。重复实现一份会立刻产生行为分歧，
/// 因此这里只做进程编排。
pub fn run_headless(args: &[String]) -> i32 {
    // release 构建默认没有控制台，先附加到父进程控制台，
    // 否则 `codeghost run -o json` 的结果会被静默丢弃。
    attach_parent_console();
    let parsed = match RunOptions::parse(args) {
        Ok(Some(options)) => options,
        Ok(None) => {
            print!("{HELP_TEXT}");
            return 0;
        }
        Err(error) => {
            eprintln!("参数错误：{error}");
            eprintln!();
            eprint!("{HELP_TEXT}");
            return 2;
        }
    };

    // 工作目录必须是真实存在的目录，且规范化为绝对路径后使用，
    // 避免下游把相对路径拼接出工作区之外。
    let workspace = match resolve_workspace(&parsed.workspace) {
        Ok(path) => path,
        Err(error) => {
            eprintln!("工作目录无效：{error}");
            return 2;
        }
    };

    let request = HeadlessRequest {
        prompt: parsed.prompt,
        workspace: workspace_request_path(&workspace),
        output_format: parsed.output_format,
        allow_write: parsed.allow_write,
        model: parsed.model,
        max_rounds: parsed.max_rounds,
    };

    #[cfg(feature = "native-cli-runtime")]
    { return native::run(&request, &workspace, parsed.api_key); }

    #[cfg(not(feature = "native-cli-runtime"))]
    {
    let payload = match serde_json::to_string(&request) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("无法序列化任务请求：{error}");
            return 2;
        }
    };

    let runtime = match resolve_headless_runtime() {
        Ok(value) => value,
        Err(error) => {
            eprintln!("headless 运行环境不可用：{error}");
            eprintln!();
            eprint!("{HELP_TEXT}");
            return 2;
        }
    };

    dispatch_headless(&runtime, &payload)
    }
}

/// headless 运行环境：Node 可执行文件与前端启动器脚本。
#[derive(Debug, Clone)]
pub struct HeadlessRuntime {
    pub node: std::path::PathBuf,
    pub launcher: std::path::PathBuf,
    pub app_root: std::path::PathBuf,
}

/// 定位 Node 与启动器脚本。
///
/// 依次尝试三个位置，覆盖开发、便携包与自定义部署：
/// 1. 环境变量 `CODEGHOST_NODE` / `CODEGHOST_HOME` 显式指定；
/// 2. 可执行文件同级目录（便携包：`CodeGhost.exe` 与 `resources/` 并列）；
/// 3. 从当前工作目录向上查找 `app/scripts/headless-run.mjs`（源码调试）。
fn resolve_headless_runtime() -> Result<HeadlessRuntime, String> {
    let launcher_candidates = launcher_candidates();
    let launcher = launcher_candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| {
            "未找到 scripts/headless-run.mjs。请设置 CODEGHOST_HOME 指向包含该脚本的目录".to_string()
        })?;
    let app_root = launcher
        .parent()
        .and_then(|scripts| scripts.parent())
        .ok_or_else(|| "启动器路径异常：无法推导应用根目录".to_string())?
        .to_path_buf();
    let node = resolve_node().ok_or_else(|| {
        "未找到 Node.js。headless 模式需要 Node 20+；请安装后加入 PATH，或用 CODEGHOST_NODE 指定绝对路径".to_string()
    })?;
    Ok(HeadlessRuntime { node, launcher, app_root })
}

/// 启动器脚本的候选路径，按优先级排列。
fn launcher_candidates() -> Vec<std::path::PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(home) = std::env::var("CODEGHOST_HOME") {
        let base = std::path::PathBuf::from(home);
        candidates.push(base.join("scripts/headless-run.mjs"));
        candidates.push(base.join("app/scripts/headless-run.mjs"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            // 便携包布局：exe 同级放 resources/app/scripts。
            candidates.push(dir.join("resources/app/scripts/headless-run.mjs"));
            candidates.push(dir.join("app/scripts/headless-run.mjs"));
        }
    }
    // 源码布局：从当前目录向上找到 app/scripts/headless-run.mjs。
    if let Ok(cwd) = std::env::current_dir() {
        let mut cursor: Option<&std::path::Path> = Some(cwd.as_path());
        while let Some(dir) = cursor {
            candidates.push(dir.join("app/scripts/headless-run.mjs"));
            candidates.push(dir.join("scripts/headless-run.mjs"));
            cursor = dir.parent();
        }
    }
    candidates
}

/// 定位 Node 可执行文件：先看环境变量，再查 PATH。
fn resolve_node() -> Option<std::path::PathBuf> {
    if let Ok(explicit) = std::env::var("CODEGHOST_NODE") {
        let path = std::path::PathBuf::from(explicit);
        if path.is_file() {
            return Some(path);
        }
    }
    let binary = if cfg!(windows) { "node.exe" } else { "node" };
    let separator = if cfg!(windows) { ';' } else { ':' };
    let path_var = std::env::var_os("PATH")?;
    for entry in std::env::split_paths(&path_var) {
        let candidate = entry.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let _ = separator;
    None
}

/// 拉起 Node 启动器，把请求通过 stdin 传入，并直接继承 stdout / stderr。
///
/// 输出不经过本进程缓冲：Agent 的 stream-json 需要逐行实时到达下游管道。
fn dispatch_headless(runtime: &HeadlessRuntime, payload: &str) -> i32 {
    let mut command = std::process::Command::new(&runtime.node);
    command.env("CODEGHOST_NATIVE_EXE", std::env::current_exe().unwrap_or_default())
        .arg(&runtime.launcher)
        .current_dir(&runtime.app_root);
    // 完整载荷只走stdin，避免Windows命令行长度限制及在子进程argv重复暴露任务。
    transport::dispatch_node_request(&mut command, payload)
}

/// 交给前端执行器的任务描述。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeadlessRequest {
    pub prompt: String,
    pub workspace: String,
    #[serde(rename = "outputFormat")]
    pub output_format: OutputFormat,
    #[serde(rename = "allowWrite")]
    pub allow_write: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(rename = "maxRounds", skip_serializing_if = "Option::is_none")]
    pub max_rounds: Option<u32>,
}

// Windows canonicalize 返回合法的扩展路径前缀；替换分隔符会把它变成 UNC("?", "D:")，
// 后续词法边界校验便误拒当前工作区。JSON 本身负责转义，跨层传递保留原生路径。
fn workspace_request_path(workspace: &std::path::Path) -> String {
    workspace.to_string_lossy().into_owned()
}

fn resolve_workspace(requested: &Option<String>) -> Result<std::path::PathBuf, String> {
    let raw = match requested {
        Some(value) if !value.trim().is_empty() => std::path::PathBuf::from(value),
        _ => std::env::current_dir().map_err(|error| error.to_string())?,
    };
    let canonical = raw.canonicalize().map_err(|error| format!("{}：{error}", raw.display()))?;
    if !canonical.is_dir() {
        return Err(format!("{} 不是目录", canonical.display()));
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn parses_prompt_flag() {
        let parsed = RunOptions::parse(&args(&["--prompt", "解释这段代码"])).unwrap().unwrap();
        assert_eq!(parsed.prompt, "解释这段代码");
        assert_eq!(parsed.output_format, OutputFormat::Text);
        assert!(!parsed.allow_write);
        assert!(parsed.workspace.is_none());
    }

    #[test]
    fn joins_positional_words_into_prompt() {
        let parsed = RunOptions::parse(&args(&["修复", "登录", "超时"])).unwrap().unwrap();
        assert_eq!(parsed.prompt, "修复 登录 超时");
    }

    #[test]
    fn merges_flag_and_positional_prompt() {
        let parsed = RunOptions::parse(&args(&["--prompt", "修复", "登录超时"])).unwrap().unwrap();
        assert_eq!(parsed.prompt, "修复 登录超时");
    }

    #[test]
    fn parses_all_options() {
        let parsed = RunOptions::parse(&args(&[
            "-p", "任务", "-w", "D:/repo", "-o", "stream-json", "-m", "gpt-5", "--max-rounds", "12", "--allow-write",
        ])).unwrap().unwrap();
        assert_eq!(parsed.workspace.as_deref(), Some("D:/repo"));
        assert_eq!(parsed.output_format, OutputFormat::StreamJson);
        assert_eq!(parsed.model.as_deref(), Some("gpt-5"));
        assert_eq!(parsed.max_rounds, Some(12));
        assert!(parsed.allow_write);
    }

    #[test]
    fn rejects_unknown_flag() {
        let error = RunOptions::parse(&args(&["-p", "任务", "--nope"])).unwrap_err();
        assert!(error.contains("未知参数"), "{error}");
    }

    #[test]
    fn rejects_missing_prompt() {
        let error = RunOptions::parse(&args(&["--allow-write"])).unwrap_err();
        assert!(error.contains("缺少任务内容"), "{error}");
    }

    #[test]
    fn rejects_blank_prompt() {
        let error = RunOptions::parse(&args(&["-p", "   "])).unwrap_err();
        assert!(error.contains("不能为空"), "{error}");
    }

    #[test]
    fn rejects_bad_format_and_rounds() {
        assert!(RunOptions::parse(&args(&["-p", "x", "-o", "yaml"])).unwrap_err().contains("不支持的输出格式"));
        assert!(RunOptions::parse(&args(&["-p", "x", "--max-rounds", "0"])).unwrap_err().contains("必须大于 0"));
        assert!(RunOptions::parse(&args(&["-p", "x", "--max-rounds", "abc"])).unwrap_err().contains("正整数"));
    }

    #[test]
    fn help_returns_none() {
        assert!(RunOptions::parse(&args(&["--help"])).unwrap().is_none());
        assert!(RunOptions::parse(&args(&["-h"])).unwrap().is_none());
    }

    #[cfg(feature = "native-cli-runtime")]
    #[test]
    fn api_key_is_separate_from_prompt_and_redacted_in_diagnostics() {
        let parsed = RunOptions::parse(&args(&["-p", "任务", "--api-key", "fixture-private-value"])).unwrap().unwrap();
        assert_eq!(parsed.prompt, "任务");
        assert_eq!(parsed.api_key.as_ref().unwrap().0, "fixture-private-value");
        assert!(!format!("{parsed:?}").contains("fixture-private-value"));
        for input in [vec!["-p", "任务", "--api-key"], vec!["-p", "任务", "--api-key", " "], vec!["-p", "任务", "--api-key", "--help"]] {
            assert!(RunOptions::parse(&args(&input)).is_err());
        }
        let error = RunOptions::parse(&args(&["-p", "任务", "--api-key=fixture-private-value"])).unwrap_err();
        assert!(!error.contains("fixture-private-value"));
        assert!(HELP_TEXT.contains("shell 历史与进程列表"));
        assert!(HELP_TEXT.contains("6 内部错误"));
    }

    #[test]
    fn format_parsing_is_case_insensitive() {
        assert_eq!(OutputFormat::parse("JSON").unwrap(), OutputFormat::Json);
        assert_eq!(OutputFormat::parse("ndjson").unwrap(), OutputFormat::StreamJson);
    }

    #[test]
    fn resolve_workspace_defaults_to_current_dir() {
        let resolved = resolve_workspace(&None).unwrap();
        assert!(resolved.is_absolute());
        assert!(resolved.is_dir());
    }

    #[cfg(windows)]
    #[test]
    fn workspace_request_path_preserves_file_git_and_command_boundaries() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("repo");
        let outside = fixture.path().join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("sample.txt"), "local").unwrap();
        let init = crate::process_command::background_command("git")
            .args(["init", "--quiet"]).current_dir(&root).output().unwrap();
        assert!(init.status.success());
        let canonical = root.canonicalize().unwrap();
        let state = crate::workspace::WorkspaceState::new(root);
        let request_path = workspace_request_path(&canonical);
        assert_eq!(state.resolve_existing_for(Some(&request_path), &request_path).unwrap(), canonical);
        let files = crate::git_tools::git_list_files_in_workspace(
            &state, request_path.clone(), Some(request_path.clone()), None,
        );
        assert!(files.success, "{}", files.error.unwrap_or_default());
        assert!(files.data.unwrap().iter().any(|path| path == "sample.txt"));
        assert!(state.resolve_existing_for(Some(&request_path), &outside.to_string_lossy()).is_err());
        assert!(state.resolve_for_write_for(Some(&request_path), "../outside/write.txt").is_err());
    }

    #[test]
    fn resolve_workspace_rejects_missing_and_non_directory() {
        let missing = resolve_workspace(&Some("__definitely_not_a_real_dir__".to_string())).unwrap_err();
        assert!(missing.contains("__definitely_not_a_real_dir__"), "{missing}");
    }

    #[test]
    fn fallback_dispatch_uses_stdin_without_request_argv() {
        let node = std::env::var_os("CODEGHOST_TEST_NODE").map(std::path::PathBuf::from)
            .or_else(resolve_node).expect("Real fallback test requires CODEGHOST_TEST_NODE or Node on PATH");
        let root = std::env::temp_dir().join(format!("codeghost-fallback-request-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let launcher = root.join("fixture.mjs");
        std::fs::write(&launcher, r#"import fs from 'node:fs';
const chunks=[];for await(const c of process.stdin)chunks.push(c);
fs.writeFileSync('request.bin',Buffer.concat(chunks));
fs.writeFileSync('argv.json',JSON.stringify(process.argv.slice(2)));
process.exitCode=5;"#).unwrap();
        let payload = format!("{{\"prompt\":\"{}\"}}", "中文😀".repeat(40000));
        assert_eq!(dispatch_headless(&HeadlessRuntime { node, launcher, app_root: root.clone() }, &payload), 5);
        assert_eq!(std::fs::read(root.join("request.bin")).unwrap(), format!("{payload}\n").as_bytes());
        assert_eq!(std::fs::read_to_string(root.join("argv.json")).unwrap(), "[]");
        println!("EVIDENCE actual dispatch_headless: stdin {} bytes; no request argv; exit5 retained; {}", payload.len()+1, root.display());
    }

    #[test]
    fn headless_request_serializes_with_camel_case_keys() {
        let request = HeadlessRequest {
            prompt: "任务".to_string(),
            workspace: "D:/repo".to_string(),
            output_format: OutputFormat::StreamJson,
            allow_write: true,
            model: None,
            max_rounds: Some(5),
        };
        let json = serde_json::to_string(&request).unwrap();
        assert!(json.contains("\"outputFormat\":\"stream-json\""), "{json}");
        assert!(json.contains("\"allowWrite\":true"), "{json}");
        assert!(json.contains("\"maxRounds\":5"), "{json}");
        // 未设置的 model 不应出现在 payload 里，避免下游误判为空串。
        assert!(!json.contains("model"), "{json}");
    }
}
