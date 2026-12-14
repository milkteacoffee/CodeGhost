use serde::Deserialize;
use serde_json::Value;
use std::{io::{Read, Write}, path::Path};
use crate::indexer::IndexState;

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum CodeRequest {
    Refresh,
    Knowledge { request: crate::knowledge::ReadRequest },
    SearchCode { query: String, #[serde(default)] path_prefix: String, limit: Option<usize>, #[serde(default)] refresh: bool },
    SearchSymbols { query: String, max_results: Option<usize> },
    FindReferences { symbol: String, max_results: Option<usize> },
    CallHierarchy { symbol: String, direction: String, max_depth: Option<usize>, limit: Option<usize> },
    ProjectOverview { max_depth: Option<usize> },
}

pub fn execute(index: &IndexState, root: &Path, request: CodeRequest) -> Result<Value, String> {
    let value = match request {
        CodeRequest::Knowledge { request } => return crate::knowledge::read(root, request),
        CodeRequest::Refresh => serde_json::to_value(index.refresh(root)?),
        CodeRequest::SearchCode { query, path_prefix, limit, refresh } => serde_json::to_value(crate::code_workspace::search(index, root, &query, &path_prefix, limit.unwrap_or(10), refresh)?),
        CodeRequest::SearchSymbols { query, max_results } => serde_json::to_value(index.symbols_page(root, &query, max_results.unwrap_or(100))?),
        CodeRequest::FindReferences { symbol, max_results } => serde_json::to_value(index.references_page(root, &symbol, max_results.unwrap_or(200))?),
        CodeRequest::CallHierarchy { symbol, direction, max_depth, limit } => serde_json::to_value(index.calls(root, &symbol, &direction, max_depth.unwrap_or(1), limit.unwrap_or(50))?),
        CodeRequest::ProjectOverview { max_depth } => serde_json::to_value(index.overview(root, max_depth.unwrap_or(2))?),
    };
    value.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn code_intelligence(workspace: tauri::State<'_, crate::workspace::WorkspaceState>, index: tauri::State<'_, IndexState>,
    request: CodeRequest, workspace_path: Option<String>) -> Result<Value, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let index = index.inner().clone();
    tauri::async_runtime::spawn_blocking(move || execute(&index, &root, request)).await
        .map_err(|error| format!("代码理解工作线程失败：{error}"))?
}

pub fn run_inspect(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    let result = (|| {
        if args.len() != 2 || args[0] != "--workspace" { return Err("用法：CodeGhost inspect --workspace <目录>，stdin传入单个只读代码理解JSON请求；仅写入本地派生索引缓存".to_string()); }
        let root = Path::new(&args[1]).canonicalize().map_err(|error| error.to_string())?;
        if !root.is_dir() { return Err("工作区不是目录".into()); }
        let mut input = String::new();
        std::io::stdin().take(16_385).read_to_string(&mut input).map_err(|error| error.to_string())?;
        if input.len() > 16_384 { return Err("inspect请求不能超过16KiB".into()); }
        let request: CodeRequest = serde_json::from_str(&input).map_err(|error| format!("无效的只读索引请求：{error}"))?;
        execute(&IndexState::default(), &root, request)
    })();
    let code = if result.is_ok() { 0 } else { 2 };
    let response = match result {
        Ok(data) => serde_json::json!({ "success": true, "data": data }),
        Err(error) => serde_json::json!({ "success": false, "error": error }),
    };
    let mut output = std::io::stdout().lock();
    if serde_json::to_writer(&mut output, &response).is_err() || output.write_all(b"\n").is_err() { return 2; }
    code
}
