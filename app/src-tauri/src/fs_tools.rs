// ══════════════════════════════════════════════════
// 文件系统工具 - 提供文件读写、目录遍历等能力
// ══════════════════════════════════════════════════

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
#[path = "content_search.rs"]
mod content_search;
pub use content_search::SearchSummary;
#[path = "encoded_fs.rs"]
mod encoded;
pub use encoded::{read_file_encoded_in_workspace, write_file_encoded_in_workspace, replace_text_encoded_in_workspace};
#[path = "file_change.rs"]
pub(crate) mod file_change;
use tauri::State;

use crate::workspace::WorkspaceState;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FileInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<u64>,
}

#[derive(Serialize)]
pub struct FsResult<T> {
    pub success: bool,
    pub data: Option<T>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search_summary: Option<SearchSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_identity: Option<crate::encoded_text::TextIdentity>,
}

#[derive(Serialize, Debug)]
pub struct ContentMatch {
    pub path: String,
    pub line: usize,
    pub text: String,
    pub omitted_chars: usize,
    pub encoding: String,
    pub encoding_guessed: bool,
}

impl<T> FsResult<T> {
    fn ok(data: T) -> Self {
        Self {
            success: true,
            data: Some(data),
            error: None,
            search_summary: None,
            changed: None,
            text_identity: None,
        }
    }

    fn with_changed(mut self, changed: Option<bool>) -> Self {
        self.changed = changed;
        self
    }

    fn err(msg: String) -> Self {
        Self {
            success: false,
            data: None,
            error: Some(msg),
            search_summary: None,
            changed: None,
            text_identity: None,
        }
    }
}

/// 读取文件内容
#[tauri::command]
pub fn read_file(
    workspace: State<'_, WorkspaceState>,
    path: String,
    workspace_path: Option<String>,
    encoding: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    read_file_encoded_in_workspace(&workspace, path, workspace_path, encoding)
}

pub fn read_file_in_workspace(workspace: &WorkspaceState, path: String, workspace_path: Option<String>) -> FsResult<String> {
    read_file_encoded_in_workspace(workspace, path, workspace_path, None)
}

const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;

fn read_bounded_text(path: &std::path::Path) -> Result<String, String> {
    if path.is_dir() { return Err("READ_FILE_IS_DIRECTORY: 目标是目录，不是普通文件；请先 list_dir，再用 read_files 读取选定文件".into()); }
    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() { return Err("只能读取普通文件".into()); }
    if metadata.len() > MAX_READ_BYTES {
        return Err("文件超过 2 MiB 读取上限，请使用内容搜索定位相关片段".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_READ_BYTES + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_READ_BYTES {
        return Err("读取期间文件增长并超过 2 MiB 上限".into());
    }
    crate::encoded_text::decode(&bytes,None).map(|document| document.text)
}

#[cfg(test)]
mod read_tests {
    use super::*;
    #[test]
    fn reference_file_and_directory_tools_preserve_read_only_scope() {
        let fixture = tempfile::tempdir().unwrap();
        let task = fixture.path().join("task"); let reference = fixture.path().join("reference");
        for path in [&task, &reference] { fs::create_dir(path).unwrap(); }
        let file = reference.join("sample.txt"); fs::write(&file, "reference fixture").unwrap();
        let state = WorkspaceState::new(task);
        let file_path = file.to_string_lossy().into_owned();
        let directory_path = reference.to_string_lossy().into_owned();
        assert!(!read_file_in_workspace(&state, file_path.clone(), None).success);
        assert!(!list_dir_in_workspace(&state, directory_path.clone(), None).success);
        let canonical = state.authorize_reference_root(&directory_path).unwrap();
        assert_eq!(read_file_in_workspace(&state, file_path.clone(), None).data.as_deref(), Some("reference fixture"));
        let entries = list_dir_in_workspace(&state, directory_path.clone(), None).data.unwrap();
        assert_eq!(entries.len(), 1); assert_eq!(entries[0].name, "sample.txt");
        let plan = state.for_execution(Some(crate::execution_mode::ExecutionMode::Plan));
        assert!(read_file_in_workspace(&plan, file_path.clone(), None).success);
        assert!(!write_file_in_workspace(&state, file_path.clone(), "not allowed".into(), None).success);
        assert!(!write_file_in_workspace(&state, reference.join("new.txt").to_string_lossy().into_owned(), "not allowed".into(), None).success);
        assert!(!delete_file_in_workspace(&state, file_path.clone(), None).success);
        assert!(!read_file_in_workspace(&state, file_path.clone(), Some(directory_path.clone())).success);
        assert!(!reference.join("new.txt").exists());
        assert_eq!(fs::read_to_string(&file).unwrap(), "reference fixture");
        state.revoke_reference_root(&canonical.to_string_lossy()).unwrap();
        assert!(!read_file_in_workspace(&state, file_path, None).success);
        assert!(!list_dir_in_workspace(&state, directory_path, None).success);
    }

    #[test]
    fn bounded_disk_reads_preserve_empty_and_reject_large_or_binary_files() {
        let root = std::env::temp_dir().join(format!("codeghost-read-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&root).unwrap();
        let path = root.join("sample.txt");
        fs::write(&path, "").unwrap();
        assert_eq!(read_bounded_text(&path).unwrap(), "");
        fs::write(&path, "中文源码\n").unwrap();
        assert_eq!(read_bounded_text(&path).unwrap(), "中文源码\n");
        fs::File::create(&path).unwrap().set_len(MAX_READ_BYTES + 1).unwrap();
        assert!(read_bounded_text(&path).unwrap_err().contains("上限"));
        fs::write(&path, [0xff, 0xfe, 0]).unwrap();
        assert!(read_bounded_text(&path).unwrap_err().contains("TEXT_ENCODING_INVALID"));
        assert!(read_bounded_text(&root).is_err());
        assert!(read_bounded_text(&root).unwrap_err().contains("READ_FILE_IS_DIRECTORY"));
        fs::remove_file(&path).unwrap();
        fs::remove_dir(&root).unwrap();
    }
}

/// 写入文件内容
#[tauri::command]
pub fn write_file(
    workspace: State<'_, WorkspaceState>,
    path: String,
    content: String,
    workspace_path: Option<String>,
    encoding: Option<String>,
    expected_sha256: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<()> {
    let workspace = workspace.for_execution(execution_mode);
    write_file_encoded_in_workspace(&workspace, path, content, workspace_path, encoding, expected_sha256)
}

pub fn write_file_in_workspace(workspace: &WorkspaceState, path: String, content: String, workspace_path: Option<String>) -> FsResult<()> {
    write_file_encoded_in_workspace(workspace, path, content, workspace_path, None, None)
}

#[tauri::command]
pub fn write_binary_file(
    workspace: State<'_, WorkspaceState>,
    path: String,
    content_base64: String,
    workspace_path: Option<String>,
    create_only: Option<bool>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<crate::binary_files::BinaryWriteReport> {
    let workspace = workspace.for_execution(execution_mode);
    write_binary_file_in_workspace(&workspace, path, content_base64, workspace_path, create_only)
}

pub fn write_binary_file_in_workspace(workspace: &WorkspaceState, path: String, content_base64: String, workspace_path: Option<String>, create_only: Option<bool>) -> FsResult<crate::binary_files::BinaryWriteReport> {
    match crate::binary_files::write_binary_with_policy(workspace, workspace_path.as_deref(), &path, &content_base64, create_only.unwrap_or(false)) {
        Ok(report) => FsResult::ok(report),
        Err(error) => FsResult::err(error),
    }
}

/// 列出目录内容
#[tauri::command]
pub fn list_dir(
    workspace: State<'_, WorkspaceState>,
    path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<Vec<FileInfo>> {
    let workspace = workspace.for_execution(execution_mode);
    list_dir_in_workspace(&workspace, path, workspace_path)
}

pub fn list_dir_in_workspace(workspace: &WorkspaceState, path: String, workspace_path: Option<String>) -> FsResult<Vec<FileInfo>> {
    let path = match workspace.resolve_read_for(workspace_path.as_deref(), &path) {
        Ok((path, _)) => path,
        Err(error) => return FsResult::err(error),
    };

    if !path.exists() {
        return FsResult::err(format!("Path does not exist: {}", path.display()));
    }

    if !path.is_dir() {
        return FsResult::err(format!("Path is not a directory: {}", path.display()));
    }

    let mut entries = Vec::new();

    match fs::read_dir(&path) {
        Ok(dir_entries) => {
            for entry_result in dir_entries {
                match entry_result {
                    Ok(entry) => {
                        let metadata = entry.metadata().ok();
                        let is_dir = metadata.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                        let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
                        let modified = metadata
                            .and_then(|m| m.modified().ok())
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs());

                        entries.push(FileInfo {
                            name: entry.file_name().to_string_lossy().to_string(),
                            path: entry.path().to_string_lossy().to_string(),
                            is_dir,
                            size,
                            modified,
                        });
                    }
                    Err(e) => {
                        eprintln!("Error reading directory entry: {}", e);
                    }
                }
            }
            FsResult::ok(entries)
        }
        Err(e) => FsResult::err(format!(
            "Failed to read directory {}: {}",
            path.display(),
            e
        )),
    }
}

/// 删除文件
#[tauri::command]
pub fn delete_file(
    workspace: State<'_, WorkspaceState>,
    path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<()> {
    let workspace = workspace.for_execution(execution_mode);
    delete_file_in_workspace(&workspace, path, workspace_path)
}

pub fn delete_file_in_workspace(workspace: &WorkspaceState, path: String, workspace_path: Option<String>) -> FsResult<()> {
    let path = match workspace.resolve_for_write_for(workspace_path.as_deref(), &path) {
        Ok(path) => path,
        Err(error) => return FsResult::err(error),
    };

    if !path.exists() {
        return FsResult::err(format!("File does not exist: {}", path.display()));
    }

    match fs::remove_file(&path) {
        Ok(_) => FsResult::ok(()),
        Err(e) => FsResult::err(format!("Failed to delete file {}: {}", path.display(), e)),
    }
}

/// 只删除已授权范围中的空目录；绝不递归，也不跟随链接删除其他位置。
#[tauri::command]
pub fn remove_empty_dir(workspace: State<'_, WorkspaceState>, path: String, workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>) -> FsResult<()> {
    remove_empty_dir_in_workspace(&workspace.for_execution(execution_mode), path, workspace_path)
}

pub(crate) fn remove_empty_dir_in_workspace(workspace: &WorkspaceState, path: String, workspace_path: Option<String>) -> FsResult<()> {
    let result = (|| -> Result<(), String> {
        let root = workspace.root_for(workspace_path.as_deref())?;
        let target = workspace.resolve_for_write_for(workspace_path.as_deref(), &path)?;
        // resolve_for_write会规范化链接；先检查用户实际指定的路径，不能丢失链接身份。
        let supplied = std::path::Path::new(&path);
        let unresolved = if supplied.is_absolute() { supplied.to_path_buf() } else { root.join(supplied) };
        for ancestor in unresolved.ancestors() {
            let metadata = fs::symlink_metadata(ancestor).map_err(|error| error.to_string())?;
            #[cfg(windows)]
            let linked = { use std::os::windows::fs::MetadataExt; metadata.file_attributes() & 0x400 != 0 };
            #[cfg(not(windows))]
            let linked = metadata.file_type().is_symlink();
            if linked { return Err("不能通过链接删除目录".into()); }
        }
        let info = fs::symlink_metadata(&target).map_err(|error| error.to_string())?;
        #[cfg(windows)]
        let linked = { use std::os::windows::fs::MetadataExt; info.file_attributes() & 0x400 != 0 };
        #[cfg(not(windows))]
        let linked = info.file_type().is_symlink();
        if linked || !info.is_dir() { return Err("目标必须是普通空目录，不能是文件或链接".into()); }
        if target == root || target.parent().is_none() || target.components().any(|part| part.as_os_str().to_string_lossy().eq_ignore_ascii_case(".codeghost")) {
            return Err("不能删除项目根、存储目录或其内部目录".into());
        }
        if fs::read_dir(&target).map_err(|error| error.to_string())?.next().is_some() {
            return Err("目录非空，未删除；如需删除内容必须单独明确范围".into());
        }
        fs::remove_dir(&target).map_err(|error| format!("空目录未删除：{error}"))
    })();
    match result { Ok(()) => FsResult::ok(()), Err(error) => FsResult::err(error) }
}

/// 创建目录
#[tauri::command]
pub fn create_dir(
    workspace: State<'_, WorkspaceState>,
    path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<()> {
    let workspace = workspace.for_execution(execution_mode);
    create_dir_in_workspace(&workspace, path, workspace_path)
}

pub fn create_dir_in_workspace(workspace: &WorkspaceState, path: String, workspace_path: Option<String>) -> FsResult<()> {
    let path = match workspace.resolve_for_write_for(workspace_path.as_deref(), &path) {
        Ok(path) => path,
        Err(error) => return FsResult::err(error),
    };
    match fs::create_dir_all(&path) {
        Ok(_) => FsResult::ok(()),
        Err(e) => FsResult::err(format!(
            "Failed to create directory {}: {}",
            path.display(),
            e
        )),
    }
}

/// 检查文件/目录是否存在
#[tauri::command]
pub fn path_exists(
    workspace: State<'_, WorkspaceState>,
    path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<bool> {
    let workspace = workspace.for_execution(execution_mode);
    path_exists_in_workspace(&workspace, path, workspace_path)
}

pub fn path_exists_in_workspace(workspace: &WorkspaceState, path: String, workspace_path: Option<String>) -> FsResult<bool> {
    match workspace.resolve_for_write_for(workspace_path.as_deref(), &path) {
        Ok(path) => FsResult::ok(path.exists()),
        Err(error) => FsResult::err(error),
    }
}

/// 仅返回非敏感的运行平台信息，不读取环境变量或探测用户文件。
pub fn get_runtime_environment() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "architecture": std::env::consts::ARCH,
        "path_separator": std::path::MAIN_SEPARATOR.to_string(),
        "command_arguments": "structured_argv",
        "shell_assumed": false
    })
}

#[test]
fn runtime_environment_reports_host_without_environment_variables() {
    let info = get_runtime_environment();
    assert_eq!(info["os"], std::env::consts::OS);
    assert_eq!(info["architecture"], std::env::consts::ARCH);
    assert_eq!(info["shell_assumed"], false);
    assert_eq!(info.as_object().unwrap().len(), 5);
}

/// 获取当前工作目录
#[tauri::command]
pub fn get_cwd(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
) -> FsResult<String> {
    get_cwd_in_workspace(&workspace, workspace_path)
}

pub fn get_cwd_in_workspace(workspace: &WorkspaceState, workspace_path: Option<String>) -> FsResult<String> {
    match workspace.root_for(workspace_path.as_deref()) {
        Ok(path) => FsResult::ok(path.to_string_lossy().to_string()),
        Err(error) => FsResult::err(error),
    }
}

/// 在工作区文本文件中执行有界正则搜索。跳过构建产物、依赖目录、大文件和非 UTF-8 行。
#[tauri::command]
pub async fn search_content(
    app: tauri::AppHandle,
    pattern: String,
    path: Option<String>,
    max_results: Option<usize>,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<Vec<ContentMatch>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || search_content_in_workspace(
        &app.state::<WorkspaceState>().for_execution(execution_mode), pattern, path, max_results, workspace_path))
        .await.unwrap_or_else(|error| FsResult::err(format!("项目内容搜索失败：{error}")))
}

pub fn search_content_in_workspace(
    workspace: &WorkspaceState,
    pattern: String,
    path: Option<String>,
    max_results: Option<usize>,
    workspace_path: Option<String>,
) -> FsResult<Vec<ContentMatch>> {
    content_search::search(workspace, &pattern, path.as_deref(), max_results, workspace_path.as_deref())
}

/// 精确文本替换。默认只允许唯一匹配，避免模型用模糊上下文误改多个位置。
#[tauri::command]
pub fn replace_text(
    workspace: State<'_, WorkspaceState>,
    path: String,
    old_text: String,
    new_text: String,
    replace_all: Option<bool>,
    workspace_path: Option<String>,
    encoding: Option<String>,
    expected_sha256: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> FsResult<usize> {
    let workspace = workspace.for_execution(execution_mode);
    replace_text_encoded_in_workspace(&workspace, path, old_text, new_text, replace_all, workspace_path, encoding, expected_sha256)
}

pub fn replace_text_in_workspace(workspace: &WorkspaceState, path: String, old_text: String, new_text: String, replace_all: Option<bool>, workspace_path: Option<String>) -> FsResult<usize> {
    replace_text_encoded_in_workspace(workspace, path, old_text, new_text, replace_all, workspace_path, None, None)
}

fn is_search_ignored(path: &std::path::Path) -> bool {
    path.components().any(|component| {
        matches!(
            component.as_os_str().to_str(),
            Some(
                ".git"
                    | "node_modules"
                    | "target"
                    | "dist"
                    | "build"
                    | ".next"
                    | ".cache"
                    | "__pycache__"
                    | ".venv"
            )
        )
    })
}

#[cfg(test)]
#[path = "fs_write_tests.rs"]
mod write_tests;
#[cfg(test)]
#[path = "encoded_fs_tests.rs"]
mod encoded_tests;
