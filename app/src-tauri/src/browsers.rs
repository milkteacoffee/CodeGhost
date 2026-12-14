use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

use crate::workspace::WorkspaceState;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledBrowser {
    pub id: String,
    pub name: String,
    pub path: String,
    pub source: String,
}

fn browser_spec(browser: &str) -> Result<(&'static str, &'static str, &'static str), String> {
    match browser {
        "edge" => Ok(("Microsoft Edge", "msedge.exe", "Microsoft/Edge/Application/msedge.exe")),
        "chrome" => Ok(("Google Chrome", "chrome.exe", "Google/Chrome/Application/chrome.exe")),
        _ => Err("不支持的浏览器选项".into()),
    }
}

fn local_executable(path: &Path, filename: &str, excluded: &[PathBuf]) -> Option<PathBuf> {
    let text = path.to_str()?;
    let local = text.strip_prefix(r"\\?\").unwrap_or(text);
    if !path.is_absolute() || local.starts_with(r"\\") || local.starts_with("//")
        || local.starts_with(r"UNC\") || text.len() > 4096 || text.chars().any(char::is_control)
        || !path.file_name()?.to_str()?.eq_ignore_ascii_case(filename) {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    let canonical_text = canonical.to_str()?.strip_prefix(r"\\?\").unwrap_or(canonical.to_str()?);
    if canonical_text.starts_with(r"UNC\") || canonical_text.starts_with(r"\\")
        || !canonical.file_name()?.to_str()?.eq_ignore_ascii_case(filename)
        || excluded.iter().any(|root| canonical.starts_with(root))
        || !std::fs::metadata(&canonical).ok()?.is_file() {
        return None;
    }
    Some(canonical)
}

fn discover_from(candidates: Vec<(&str, PathBuf, &str)>, excluded: &[PathBuf]) -> Vec<InstalledBrowser> {
    let mut found = Vec::new();
    for (id, path, source) in candidates {
        if found.iter().any(|item: &InstalledBrowser| item.id == id) { continue; }
        let Ok((name, filename, _)) = browser_spec(id) else { continue; };
        let Some(path) = local_executable(&path, filename, excluded) else { continue; };
        found.push(InstalledBrowser { id: id.into(), name: name.into(), path: path.to_string_lossy().into(), source: source.into() });
    }
    found
}

pub(crate) fn discover(excluded: &[PathBuf]) -> Vec<InstalledBrowser> {
    let mut candidates = Vec::new();
    for id in ["edge", "chrome"] {
        let (_, filename, relative) = browser_spec(id).expect("固定浏览器白名单");
        for (root, source) in [("PROGRAMFILES", "system"), ("PROGRAMFILES(X86)", "system"), ("LOCALAPPDATA", "user")] {
            if let Some(root) = std::env::var_os(root) {
                candidates.push((id, PathBuf::from(root).join(relative), source));
            }
        }
        for path in crate::browser_registry::app_paths(filename) {
            candidates.push((id, path, "registry"));
        }
    }
    discover_from(candidates, excluded)
}

#[tauri::command]
pub async fn detect_web_browsers(workspace: State<'_, WorkspaceState>, workspace_path: Option<String>) -> Result<Vec<InstalledBrowser>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || discover(&[root])).await.map_err(|_| "浏览器识别失败，请重试".into())
}

fn selected_executable(browser: &str, expected_path: Option<&str>, installed: &[InstalledBrowser]) -> Result<Option<PathBuf>, String> {
    if browser == "default" {
        return if expected_path.is_none() { Ok(None) } else { Err("系统默认浏览器不接受程序路径".into()) };
    }
    let (name, _, _) = browser_spec(browser)?;
    let selected = installed.iter().find(|item| item.id == browser
        && expected_path.is_none_or(|expected| expected == item.path));
    selected.map(|item| Some(PathBuf::from(&item.path))).ok_or_else(|| format!("未检测到已确认的 {name}，请重新识别并确认配置"))
}

fn default_launcher(system_root: Option<std::ffi::OsString>, excluded: &[PathBuf]) -> Result<PathBuf, String> {
    system_root.and_then(|root| local_executable(&PathBuf::from(root).join("System32/rundll32.exe"), "rundll32.exe", excluded))
        .ok_or_else(|| "无法定位 Windows 默认浏览器启动组件；未尝试其他程序".into())
}

#[cfg(windows)]
pub(crate) fn open(browser: &str, target: &str, expected_path: Option<&str>, excluded: &[PathBuf]) -> Result<(), String> {
    let installed = if browser == "default" { Vec::new() } else { discover(excluded) };
    let executable = selected_executable(browser, expected_path, &installed)?;
    let mut command = if let Some(path) = executable { crate::process_command::background_command(path) }
        else {
            let path = default_launcher(std::env::var_os("SystemRoot"), excluded)?;
            let mut command = crate::process_command::background_command(path);
            command.arg("url.dll,FileProtocolHandler"); command
        };
    command.arg(target).spawn().map_err(|_| "未能启动所选浏览器，请重新识别并确认配置".to_string())?;
    Ok(())
}

#[cfg(test)]
#[path = "browsers_tests.rs"]
mod tests;
