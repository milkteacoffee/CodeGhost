use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tauri::Manager;

use crate::workspace::WorkspaceState;

#[path = "local_components_catalog.rs"]
mod catalog;
#[cfg(test)]
#[path = "local_components_tests.rs"]
mod tests;

const MAX_DIRECTORIES: usize = 128;
pub const AUTO_SERVER_PREFIX: &str = "auto-local-lsp-";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalComponent {
    id: String,
    name: String,
    kind: String,
    command: Option<String>,
    args: Vec<String>,
    extensions: Vec<String>,
    source: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalComponentReport {
    workspace_path: String,
    components: Vec<LocalComponent>,
    warnings: Vec<String>,
    checked_directories: usize,
    omitted_directories: usize,
}

fn excluded(path: &Path, roots: &[PathBuf]) -> bool {
    let normalized = crate::process_command::command_working_directory(path);
    roots.iter().any(|root| normalized.starts_with(crate::process_command::command_working_directory(root)))
}

fn local_absolute(path: &Path) -> bool {
    if !path.is_absolute() { return false; }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        return matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)));
    }
    #[cfg(not(windows))]
    true
}

fn directories() -> Vec<PathBuf> {
    let mut paths: Vec<_> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect()).unwrap_or_default();
    for (key, suffix) in [("CARGO_HOME", "bin"), ("JAVA_HOME", "bin"), ("GOROOT", "bin"),
        ("DOTNET_ROOT", ""), ("APPDATA", "npm"), ("USERPROFILE", ".cargo/bin"), ("HOME", ".cargo/bin")] {
        if let Some(value) = std::env::var_os(key).filter(|value| !value.is_empty()) {
            paths.push(PathBuf::from(value).join(suffix));
        }
    }
    paths
}

fn safe_directories(paths: &[PathBuf], roots: &[PathBuf]) -> (Vec<PathBuf>, usize) {
    let mut seen = HashSet::new();
    let mut safe = Vec::new();
    let mut rejected = 0;
    for directory in paths.iter().take(MAX_DIRECTORIES) {
        if !local_absolute(directory) || excluded(directory, roots) {
            rejected += 1;
            continue;
        }
        let Ok(canonical) = directory.canonicalize() else { rejected += 1; continue; };
        if excluded(&canonical, roots) || !local_absolute(&canonical) {
            rejected += 1;
            continue;
        }
        let normalized = crate::process_command::command_working_directory(&canonical);
        if seen.insert(normalized.clone()) { safe.push(normalized); }
    }
    (safe, rejected)
}

fn executable(path: &Path, roots: &[PathBuf]) -> bool {
    let Ok(canonical) = path.canonicalize() else { return false; };
    if !local_absolute(&canonical) || excluded(&canonical, roots) { return false; }
    let Ok(metadata) = std::fs::metadata(&canonical) else { return false; };
    if !metadata.is_file() { return false; }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return metadata.permissions().mode() & 0o111 != 0;
    }
    #[cfg(not(unix))]
    true
}

fn find_command(spec: &catalog::ComponentSpec, paths: &[PathBuf], roots: &[PathBuf]) -> Option<PathBuf> {
    find_named_command(spec.commands, paths, roots)
}

fn find_named_command(commands: &[&str], paths: &[PathBuf], roots: &[PathBuf]) -> Option<PathBuf> {
    for directory in paths {
        let store_alias = directory.to_string_lossy().replace('\\', "/").to_ascii_lowercase()
            .trim_end_matches('/').ends_with("/microsoft/windowsapps");
        if store_alias { continue; }
        for name in commands {
            #[cfg(windows)]
            let names = [format!("{name}.exe"), format!("{name}.com"), format!("{name}.cmd"), format!("{name}.bat")];
            #[cfg(not(windows))]
            let names = [(*name).to_string()];
            if let Some(candidate) = names.iter().map(|name| directory.join(name)).find(|candidate| executable(candidate, roots)) {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn resolve_runtime(program: &std::ffi::OsStr) -> Option<PathBuf> {
    let name = program.to_str()?;
    let spec = catalog::COMPONENTS.iter().find(|spec| spec.kind == "runtime" && spec.commands.contains(&name))?;
    let roots = excluded_roots(None);
    let (safe, _) = safe_directories(&directories(), &roots);
    if spec.commands.first() == Some(&name) { find_command(spec, &safe, &roots) }
    else { find_named_command(&[name], &safe, &roots) }
}

fn inspect(paths: &[PathBuf], roots: &[PathBuf], bundled: &impl Fn(&str) -> bool) -> LocalComponentReport {
    let (safe, rejected) = safe_directories(paths, roots);
    let omitted = paths.len().saturating_sub(MAX_DIRECTORIES);
    let mut warnings = Vec::new();
    if rejected > 0 { warnings.push(format!("已忽略 {rejected} 个相对、不可读取或项目内目录，不会执行项目中的同名脚本")); }
    if omitted > 0 { warnings.push(format!("原 {} 个候选目录，仅检查前 {MAX_DIRECTORIES} 个，省略 {omitted} 个；未发现不代表未安装", paths.len())); }
    let components = catalog::COMPONENTS.iter().map(|spec| {
        let embedded = spec.commands.iter().find(|name| bundled(name));
        let found = if embedded.is_none() { find_command(spec, &safe, roots) } else { None };
        let command = embedded.map(|name| (*name).to_string())
            .or_else(|| found.as_ref().map(|path| path.to_string_lossy().into_owned()));
        let source = if embedded.is_some() { Some("bundled".into()) }
            else if found.is_some() { Some("local".into()) } else { None };
        LocalComponent { id: spec.id.into(), name: spec.name.into(), kind: spec.kind.into(), command,
            args: spec.args.iter().map(|arg| (*arg).into()).collect(),
            extensions: spec.extensions.iter().map(|extension| (*extension).into()).collect(), source }
    }).collect();
    LocalComponentReport { workspace_path: String::new(), components, warnings,
        checked_directories: safe.len(), omitted_directories: omitted }
}

fn excluded_roots(workspace: Option<&Path>) -> Vec<PathBuf> {
    let mut roots: Vec<_> = workspace.into_iter().map(Path::to_path_buf).collect();
    if let Ok(current) = std::env::current_dir() { roots.push(current); }
    roots
}

#[tauri::command]
pub async fn discover_local_components<Runtime: tauri::Runtime>(
    app: tauri::AppHandle<Runtime>, workspace_path: Option<String>,
) -> Result<LocalComponentReport, String> {
    tauri::async_runtime::spawn_blocking(move ||
        discover_local_components_in_workspace(Some(&app.state::<WorkspaceState>()), workspace_path))
        .await.map_err(|_| "本机组件识别线程异常，未修改配置".to_string())?
}

pub fn discover_local_components_in_workspace(workspace: Option<&WorkspaceState>, workspace_path: Option<String>) -> Result<LocalComponentReport, String> {
    let root = workspace_path.as_deref().filter(|path| !path.trim().is_empty())
        .map(|path| workspace.ok_or("未授权任务项目，拒绝组件发现")?.root_for(Some(path))).transpose()?;
    let mut report = inspect(&directories(), &excluded_roots(root.as_deref()), &|name|
        crate::portable_runtime::invocation(std::ffi::OsStr::new(name), &[]).is_some());
    report.workspace_path = workspace_path.unwrap_or_default();
    Ok(report)
}

pub fn validate_automatic_server(server_id: &str, command: &str, args: &[String], workspace: &Path) -> Result<(), String> {
    let Some(id) = server_id.strip_prefix(AUTO_SERVER_PREFIX) else { return Ok(()); };
    let spec = catalog::COMPONENTS.iter().find(|spec| spec.id == id && spec.kind == "languageServer")
        .ok_or("自动语言服务器不在支持清单中")?;
    let roots = excluded_roots(Some(workspace));
    let (safe, _) = safe_directories(&directories(), &roots);
    validate_server(spec, command, args, &safe, &roots)
}

fn validate_server(spec: &catalog::ComponentSpec, command: &str, args: &[String], paths: &[PathBuf], roots: &[PathBuf]) -> Result<(), String> {
    let found = find_command(spec, paths, roots).ok_or("自动发现的语言服务器已移除或不再位于安全目录，请刷新本机组件")?;
    if Path::new(command) != found || args.iter().map(String::as_str).collect::<Vec<_>>() != spec.args {
        return Err("自动语言服务器路径或参数已变化，请刷新组件；手动配置请使用独立服务器条目".into());
    }
    Ok(())
}
