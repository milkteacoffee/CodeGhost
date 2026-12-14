use std::{fs, path::Path};
use serde::{Deserialize, Serialize};
use crate::source_files::workspace_walk;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileInfo {
    pub path: String,
    pub relative_path: String,
    pub file_name: String,
    pub is_dir: bool,
    pub size: u64,
}

/// 搜索文件（支持模糊匹配）
pub fn search_files(
    workspace_path: &str,
    query: &str,
    max_results: usize,
) -> Result<Vec<FileInfo>, String> {
    let workspace = Path::new(workspace_path);
    if !workspace.exists() {
        return Err(format!("工作区路径不存在: {}", workspace_path));
    }

    let query_lower = query.to_lowercase();
    let mut results = Vec::new();

    // 遍历目录
    for entry in workspace_walk(workspace) {
        if results.len() >= max_results {
            break;
        }

        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();

        // 获取相对路径
        let relative_path = match path.strip_prefix(workspace) {
            Ok(p) => p.to_string_lossy().to_string(),
            Err(_) => continue,
        };

        // 跳过隐藏文件和目录（除了 .gitignore 本身）
        if relative_path.starts_with('.') && relative_path != ".gitignore" {
            continue;
        }

        // 模糊匹配
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");

        let relative_lower = relative_path.to_lowercase();
        let file_name_lower = file_name.to_lowercase();

        if relative_lower.contains(&query_lower) || file_name_lower.contains(&query_lower) {
            let metadata = match fs::metadata(path) {
                Ok(m) => m,
                Err(_) => continue,
            };

            results.push(FileInfo {
                path: path.to_string_lossy().to_string(),
                relative_path: relative_path.clone(),
                file_name: file_name.to_string(),
                is_dir: metadata.is_dir(),
                size: metadata.len(),
            });
        }
    }

    // 按文件名长度排序（短的优先，通常更相关）
    results.sort_by_key(|f| f.file_name.len());

    Ok(results)
}

/// 列出目录下所有文件（递归）
pub fn list_directory_files(dir_path: &str) -> Result<Vec<FileInfo>, String> {
    let dir = Path::new(dir_path);
    if !dir.exists() {
        return Err(format!("目录不存在: {}", dir_path));
    }

    if !dir.is_dir() {
        return Err(format!("不是目录: {}", dir_path));
    }

    let mut results = Vec::new();

    for entry in workspace_walk(dir) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();

        // 跳过目录本身
        if path == dir {
            continue;
        }

        let relative_path = match path.strip_prefix(dir) {
            Ok(p) => p.to_string_lossy().to_string(),
            Err(_) => continue,
        };

        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");

        let metadata = match fs::metadata(path) {
            Ok(m) => m,
            Err(_) => continue,
        };

        results.push(FileInfo {
            path: path.to_string_lossy().to_string(),
            relative_path,
            file_name: file_name.to_string(),
            is_dir: metadata.is_dir(),
            size: metadata.len(),
        });
    }

    Ok(results)
}

/// Glob 模式匹配（简化版）
pub fn glob_search(workspace_path: &str, pattern: &str) -> Result<Vec<FileInfo>, String> {
    let workspace = Path::new(workspace_path);
    if !workspace.exists() {
        return Err(format!("工作区路径不存在: {}", workspace_path));
    }

    let mut results = Vec::new();

    // 简单的通配符匹配
    // **/*.rs -> 所有 .rs 文件
    // *.ts -> 当前目录下的 .ts 文件

    let recursive = pattern.contains("**");
    let extension = if let Some(pos) = pattern.rfind('.') {
        &pattern[pos..]
    } else {
        ""
    };

    for entry in workspace_walk(workspace) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();

        let depth = path
            .strip_prefix(workspace)
            .map(|value| value.components().count())
            .unwrap_or(usize::MAX);
        if !recursive && depth > 1 {
            continue;
        }
        if path.is_file() && (extension.is_empty() || path.to_string_lossy().ends_with(extension)) {
            let relative_path = match path.strip_prefix(workspace) {
                Ok(p) => p.to_string_lossy().to_string(),
                Err(_) => continue,
            };

            let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");

            let metadata = match fs::metadata(path) {
                Ok(m) => m,
                Err(_) => continue,
            };

            results.push(FileInfo {
                path: path.to_string_lossy().to_string(),
                relative_path,
                file_name: file_name.to_string(),
                is_dir: false,
                size: metadata.len(),
            });
        }
    }

    Ok(results)
}
