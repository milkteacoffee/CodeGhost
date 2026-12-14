use crate::workspace::WorkspaceState;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::{BufRead, Write}, path::Path};

pub const MAX_BINARY_WRITE_BYTES: usize = 32 * 1024 * 1024;
const MAX_BASE64_BYTES: usize = MAX_BINARY_WRITE_BYTES.div_ceil(3) * 4;

#[derive(Debug, Serialize, Deserialize)]
pub struct BinaryWriteReport {
    pub path: String,
    pub bytes: usize,
    pub sha256: String,
    pub fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BinaryWriteRequest {
    path: String,
    content_base64: String,
    #[serde(default)]
    create_only: bool,
}

pub fn write_binary(
    workspace: &WorkspaceState, workspace_path: Option<&str>, path: &str, content_base64: &str,
) -> Result<BinaryWriteReport, String> {
    write_binary_with_policy(workspace, workspace_path, path, content_base64, false)
}

pub fn write_binary_with_policy(
    workspace: &WorkspaceState, workspace_path: Option<&str>, path: &str, content_base64: &str, create_only: bool,
) -> Result<BinaryWriteReport, String> {
    let target = workspace.resolve_for_write_for(workspace_path, path)?;
    if create_only && target.exists() { return Err("生成目标已存在，不覆盖已有文件".into()); }
    let bytes = decode_binary(content_base64)?;
    if target.is_dir() { return Err("二进制写入目标必须是文件".into()); }
    let parent = target.parent().ok_or("目标文件缺少父目录")?;
    let mut existing = parent;
    while !existing.exists() { existing = existing.parent().ok_or("目标父目录不可用")?; }
    let _parents = crate::portable_update::lock_ancestors(existing)?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建二进制文件父目录：{error}"))?;
    let _created_parents = crate::portable_update::lock_ancestors(parent)?;
    if workspace.resolve_for_write_for(workspace_path, path)? != target {
        return Err("写入期间目标路径变化，未提交文件".into());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    temporary.write_all(&bytes).map_err(|error| error.to_string())?;
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    if workspace.resolve_for_write_for(workspace_path, path)? != target {
        return Err("提交前目标路径变化，未提交文件".into());
    }
    let changed = crate::fs_tools::file_change::content_changed(&target, &bytes);
    if create_only {
        temporary.persist_noclobber(&target).map_err(|error| format!("新增二进制文件提交失败（不会覆盖已有文件）：{error}"))?;
    } else {
        temporary.persist(&target).map_err(|error| format!("二进制文件提交失败：{error}"))?;
    }
    let sha256 = format!("{:x}", Sha256::digest(&bytes));
    let root = workspace.root_for(workspace_path)?;
    let relative = target.strip_prefix(root).map_err(|_| "写入目标不属于工作区")?;
    Ok(BinaryWriteReport { path: relative.to_string_lossy().replace('\\', "/"), bytes: bytes.len(),
        fingerprint: format!("sha256:{sha256}"), sha256, changed })
}

pub fn decode_binary(content_base64: &str) -> Result<Vec<u8>, String> {
    if content_base64.len() > MAX_BASE64_BYTES {
        return Err("二进制内容过大，写入上限为32MiB".into());
    }
    let bytes = STANDARD.decode(content_base64).map_err(|_| "二进制内容不是有效的标准base64，未写入文件")?;
    if bytes.len() > MAX_BINARY_WRITE_BYTES {
        return Err("二进制内容过大，写入上限为32MiB".into());
    }
    Ok(bytes)
}

fn cli_workspace(args: &[String]) -> Result<WorkspaceState, String> {
    if args.len() != 3 || args[0] != "--workspace" || args[2] != "--allow-write" {
        return Err("二进制写入必须明确指定 --workspace <绝对目录> --allow-write".into());
    }
    let root = Path::new(&args[1]);
    if !root.is_absolute() { return Err("二进制写入需要绝对工作区目录".into()); }
    let root = root.canonicalize().map_err(|error| format!("工作区不可用：{error}"))?;
    if !root.is_dir() { return Err("工作区必须是目录".into()); }
    Ok(WorkspaceState::new(root))
}

fn cli_request(args: &[String], reader: impl BufRead) -> Result<BinaryWriteReport, String> {
    let workspace = cli_workspace(args)?;
    let mut input = Vec::new();
    reader.take((MAX_BASE64_BYTES + 4097) as u64).read_until(b'\n', &mut input)
        .map_err(|error| error.to_string())?;
    if input.len() > MAX_BASE64_BYTES + 4096 { return Err("二进制写入请求过大".into()); }
    let request: BinaryWriteRequest = serde_json::from_slice(&input)
        .map_err(|_| "二进制写入请求无效，未写入文件")?;
    write_binary_with_policy(&workspace, None, &request.path, &request.content_base64, request.create_only)
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum CheckpointRequest {
    Create { run_id: String, label: Option<String>, paths: Vec<String> },
    Restore { run_id: String, only: Option<Vec<String>> },
    List {},
}

fn checkpoint_cli_request(args: &[String], reader: impl BufRead) -> Result<serde_json::Value, String> {
    let workspace = cli_workspace(args)?;
    let mut input = Vec::new();
    reader.take(1024 * 1024 + 1).read_until(b'\n', &mut input).map_err(|error| error.to_string())?;
    if input.len() > 1024 * 1024 { return Err("检查点请求过大".into()); }
    let request: CheckpointRequest = serde_json::from_slice(&input).map_err(|_| "检查点请求无效")?;
    match request {
        CheckpointRequest::Create { run_id, label, paths } => serde_json::to_value(crate::checkpoint::create_at(&workspace, None, &run_id, label, paths)?),
        CheckpointRequest::Restore { run_id, only } => serde_json::to_value(crate::checkpoint::restore_at(&workspace, None, &run_id, only)?),
        CheckpointRequest::List {} => serde_json::to_value(crate::checkpoint::list_at(&workspace, None)?),
    }.map_err(|error| error.to_string())
}

fn write_cli_response(result: Result<impl Serialize, String>, mut output: impl Write) -> i32 {
    let (code, response) = match result {
        Ok(report) => (0, serde_json::json!({"success":true, "data":report})),
        Err(error) => (2, serde_json::json!({"success":false, "error":error})),
    };
    if writeln!(output, "{response}").is_err() { return 2; }
    code
}

pub fn run_cli(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    write_cli_response(cli_request(args, std::io::stdin().lock()), std::io::stdout().lock())
}

pub fn run_checkpoint_cli(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    write_cli_response(checkpoint_cli_request(args, std::io::stdin().lock()), std::io::stdout().lock())
}

#[cfg(test)]
#[path = "binary_files_tests.rs"]
mod tests;
