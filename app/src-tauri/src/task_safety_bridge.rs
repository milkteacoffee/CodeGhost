use crate::{task_safety::{self, TaskSnapshot}, workspace::WorkspaceState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{io::{BufRead, Read, Write}, path::Path};

const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CaptureRequest {
    workspace_path: String,
    paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DirectoryRequest {
    workspace_path: String,
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VerifyRequest {
    workspace_path: String,
    snapshot: TaskSnapshot,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EditRequest {
    workspace_path: String,
    snapshot: TaskSnapshot,
    allowed_paths: Vec<String>,
    tool: String,
    arguments: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillListRequest { workspace_path: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillReadRequest { workspace_path: String, name: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillResourceRequest { workspace_path: String, name: String, resource: String }

pub(crate) fn dispatch(workspace: Option<&WorkspaceState>, allow_write: bool, command: &str,
    args: Value) -> Result<Value, String> {
    let workspace = workspace.ok_or("未授权任务工作区，拒绝任务快照或编辑")?;
    match command {
        "list_project_skills" => {
            let request: SkillListRequest = serde_json::from_value(args).map_err(|_| "技能发现请求字段无效")?;
            Ok(json!(crate::workspace::list_project_skills_in_workspace(workspace, Some(request.workspace_path))?))
        }
        "read_project_skill" => {
            let request: SkillReadRequest = serde_json::from_value(args).map_err(|_| "技能读取请求字段无效")?;
            Ok(json!(crate::workspace::read_project_skill_in_workspace(workspace, request.name, Some(request.workspace_path))?))
        }
        "read_skill_resource" => {
            let request: SkillResourceRequest = serde_json::from_value(args).map_err(|_| "技能资源请求字段无效")?;
            Ok(json!(crate::workspace::read_skill_resource_in_workspace(workspace, request.name, request.resource, Some(request.workspace_path))?))
        }
        "capture_directory_snapshot" => {
            let request: DirectoryRequest = serde_json::from_value(args)
                .map_err(|_| "目录探针必须含workspacePath和path，不接受未知字段")?;
            let mut value = json!(crate::directory_snapshot::capture_in_workspace(workspace, &request.workspace_path, &request.path)?);
            if let Some(snapshot) = value.as_object_mut() {
                for field in ["identityMode", "enumerated", "fallbackReason"] { snapshot.remove(field); }
            }
            Ok(value)
        }
        "capture_task_snapshot" => {
            let request: CaptureRequest = serde_json::from_value(args)
                .map_err(|_| "任务快照请求必须含workspacePath和paths，不接受未知字段")?;
            Ok(json!(task_safety::capture_in_workspace(workspace, &request.workspace_path, &request.paths)?))
        }
        "verify_task_snapshot" => {
            let request: VerifyRequest = serde_json::from_value(args)
                .map_err(|_| "快照验证请求必须含workspacePath和合法snapshot，不接受未知字段")?;
            task_safety::verify_in_workspace(workspace, &request.workspace_path, &request.snapshot)?;
            Ok(Value::Null)
        }
        "guarded_task_edit" => {
            if !allow_write { return Err("任务保护编辑需要宿主显式授权写入".into()); }
            let request: EditRequest = serde_json::from_value(args)
                .map_err(|_| "任务保护编辑请求字段无效，不接受未知字段")?;
            Ok(json!(task_safety::edit_in_workspace(workspace, &request.workspace_path, request.snapshot,
                &request.allowed_paths, &request.tool, &request.arguments)?))
        }
        _ => Err("未支持的任务安全命令".into()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CliRequest {
    command: String,
    args: Value,
}

fn cli_request(args: &[String], reader: impl BufRead) -> Result<Value, String> {
    let allow_write = match args {
        [flag, _] if flag == "--workspace" => false,
        [flag, _, permission] if flag == "--workspace" && permission == "--allow-write" => true,
        _ => return Err("任务安全桥必须指定 --workspace <绝对目录>，写入另需 --allow-write".into()),
    };
    let root = Path::new(&args[1]);
    if !root.is_absolute() || !root.is_dir() { return Err("任务安全桥需要已存在的绝对工作区目录".into()); }
    let workspace = WorkspaceState::new(root.to_path_buf());
    task_safety::authorized(&workspace, &args[1])?;
    let mut input = Vec::new();
    reader.take((MAX_REQUEST_BYTES + 1) as u64).read_until(b'\n', &mut input)
        .map_err(|_| "无法读取任务安全请求")?;
    if input.len() > MAX_REQUEST_BYTES { return Err("任务安全请求超过16MiB".into()); }
    let request: CliRequest = serde_json::from_slice(&input).map_err(|_| "任务安全请求不是合法协议")?;
    dispatch(Some(&workspace), allow_write, &request.command, request.args)
}

pub(crate) fn run_cli(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    let result = cli_request(args, std::io::stdin().lock());
    let (code, response) = match result {
        Ok(data) => (0, json!({"success": true, "data": data})),
        Err(error) => (2, json!({"success": false, "error": error})),
    };
    if writeln!(std::io::stdout().lock(), "{response}").is_err() { return 2; }
    code
}

#[cfg(test)]
mod tests;
