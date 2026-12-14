use serde::Serialize;
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::Manager;
use tauri::State;

use crate::process_command::background_command;

/// 文件工具按宿主当轮授权校验；项目身份与本轮相对路径基准分别保留。
#[derive(Clone)]
pub struct WorkspaceState {
    root: Arc<Mutex<PathBuf>>,
    allowed_roots: Arc<Mutex<HashSet<PathBuf>>>,
    // 显式只读参考授权与任务根分开；内部Worktree/工具输出不自动成为参考目录。
    reference_roots: Arc<Mutex<HashSet<PathBuf>>>,
    full_access: bool,
    read_only: bool,
    access_registry: Arc<crate::run_access::RunAccessRegistry>,
    run_grant: Option<Arc<crate::run_access::RunGrant>>,
    invalid_grant: bool,
    computer_registry: Arc<crate::computer::ComputerRegistry>,
    pub(crate) push_intents: Arc<crate::git_tools::push_intent::Registry>,
    pub(crate) file_intents: Arc<crate::file_intent::Registry>,
    pub(crate) command_intents: Arc<crate::command_intent::Registry>,
}

impl WorkspaceState {
    pub fn new(initial: PathBuf) -> Self {
        let root = initial.canonicalize().unwrap_or(initial);
        let allowed_roots = HashSet::from([root.clone()]);
        Self {
            root: Arc::new(Mutex::new(root)),
            allowed_roots: Arc::new(Mutex::new(allowed_roots)),
            reference_roots: Arc::new(Mutex::new(HashSet::new())),
            full_access: false,
            read_only: false,
            access_registry: Arc::new(Default::default()), run_grant: None, invalid_grant: false,
            computer_registry: Arc::new(Default::default()),
            push_intents: Arc::new(Default::default()),
            file_intents: Arc::new(Default::default()),
            command_intents: Arc::new(Default::default()),
        }
    }

    pub fn for_execution(&self, mode: Option<crate::execution_mode::ExecutionMode>) -> Self {
        let grant = match mode { Some(crate::execution_mode::ExecutionMode::Authorized { key, .. }) => Some(self.access_registry.get(&key)), _ => None };
        let invalid_grant = grant.as_ref().is_some_and(Result::is_err);
        let run_grant = grant.and_then(Result::ok);
        Self { full_access: run_grant.as_ref().is_some_and(|grant| grant.full_access),
            read_only: mode.is_some_and(|mode| mode.read_only()) || run_grant.as_ref().is_some_and(|grant| grant.read_only),
            run_grant, invalid_grant, ..self.clone() }
    }

    pub fn begin_run_access(&self, request: &crate::run_access::RunAccessRequest) -> Result<String, String> {
        let root = self.root_for(Some(&request.workspace_path))?;
        let target = if request.computer && request.computer_target.as_deref() != Some("desktop-auto") {
            Some(self.computer_registry.selected(request.computer_target.as_deref().ok_or("电脑控制目标无效")?)?)
        } else { None };
        self.access_registry.issue(root, request, target)
    }
    pub fn computer_inventory(&self) -> Result<crate::computer::ComputerCapabilities, String> { self.computer_registry.inventory() }
    pub fn revoke_run_access(&self, grant: &str) -> Result<(), String> { self.access_registry.revoke(&crate::run_access::parse_key(grant)?) }
    pub fn run_access_active(&self, grant: &str) -> bool {
        crate::run_access::parse_key(grant).is_ok_and(|key| self.access_registry.get(&key).is_ok())
    }
    pub fn has_full_access(&self) -> bool { self.full_access }
    /// 完全控制由宿主真实租约证明，字符串模式不解除命令沙箱；撤销立即失效。
    pub fn commands_require_sandbox(&self) -> bool {
        self.read_only || !self.run_grant.as_ref().is_some_and(|grant|
            grant.check().is_ok() && (grant.full_access || grant.command_control))
    }
    pub fn is_read_only(&self) -> bool { self.read_only }
    pub(crate) fn computer_grant(&self, token: &str) -> Result<Arc<crate::run_access::RunGrant>, String> {
        let grant = self.access_registry.get(&crate::run_access::parse_key(token)?)?;
        if !grant.computer || grant.read_only { return Err("本轮未授权电脑操作".into()); } Ok(grant)
    }

    pub fn root(&self) -> Result<PathBuf, String> {
        if self.invalid_grant { return Err("本轮访问授权无效".into()); }
        if let Some(grant) = &self.run_grant { grant.check()?; return Ok(grant.root.clone()); }
        self.root
            .lock()
            .map(|root| root.clone())
            .map_err(|_| "工作区状态不可用".to_string())
    }

    /// 为一次任务解析固定工作区。未传入时兼容旧界面，继续使用当前全局工作区。
    pub fn root_for(&self, workspace_path: Option<&str>) -> Result<PathBuf, String> {
        if self.invalid_grant { return Err("本轮访问授权无效".into()); }
        if let Some(grant) = &self.run_grant {
            grant.check()?;
            if let Some(path) = workspace_path {
                let candidate = canonical_workspace(path)?;
                if !candidate.starts_with(&grant.root) { return Err("任务访问授权不属于当前工作目录".into()); }
                return Ok(candidate);
            }
            return Ok(grant.root.clone());
        }
        match workspace_path
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(value) => {
                let candidate = canonical_workspace(value)?;
                let allowed = self
                    .allowed_roots
                    .lock()
                    .map_err(|_| "工作区授权状态不可用".to_string())?;
                if !allowed.contains(&candidate) {
                    return Err("任务工作区尚未由用户授权".to_string());
                }
                Ok(candidate)
            }
            None => self.root(),
        }
    }

    pub fn set_root(&self, input: &str) -> Result<(), String> {
        let canonical = canonical_workspace(input).map_err(|error| {
            error.replacen("无法打开任务工作区", "无法打开工作区", 1)
        })?;
        let mut root = self
            .root
            .lock()
            .map_err(|_| "工作区状态不可用".to_string())?;
        *root = canonical.clone();
        drop(root);
        self.allowed_roots
            .lock()
            .map_err(|_| "工作区授权状态不可用".to_string())?
            .insert(canonical);
        Ok(())
    }

    /// 授权一个目录但保留当前会话的工作区，供默认工作区和最近目录预授权使用。
    pub fn authorize_root(&self, input: &str) -> Result<PathBuf, String> {
        let canonical = canonical_workspace(input)?;
        self.allowed_roots
            .lock()
            .map_err(|_| "工作区授权状态不可用".to_string())?
            .insert(canonical.clone());
        Ok(canonical)
    }

    pub fn revoke_root(&self, path: &Path) -> Result<(), String> {
        self.allowed_roots.lock().map_err(|_| "工作区授权状态不可用")?.remove(path);
        Ok(())
    }

    /// 仅供用户界面/可信宿主授权，不加入任务根，不能据此执行命令或写入。
    pub fn authorize_reference_root(&self, input: &str) -> Result<PathBuf, String> {
        if !Path::new(input).is_absolute() || input.len() > 4096 {
            return Err("参考目录必须是本地绝对目录".into());
        }
        let canonical = canonical_workspace(input)?;
        let mut roots = self.reference_roots.lock().map_err(|_| "参考目录授权状态不可用")?;
        if roots.len() >= 16 && !roots.contains(&canonical) {
            return Err("只读参考目录最多支持16个".into());
        }
        roots.insert(canonical.clone());
        Ok(canonical)
    }

    pub fn revoke_reference_root(&self, input: &str) -> Result<(), String> {
        // 使用授权时返回的规范路径；目录已删除时仍允许撤销，不重新访问磁盘。
        self.reference_roots.lock().map_err(|_| "参考目录授权状态不可用")?.remove(Path::new(input));
        Ok(())
    }

    /// 解析一个已存在的路径，并检查词法路径与真实路径（防符号链接逃逸）都位于工作区内。
    pub fn resolve_existing(&self, input: &str) -> Result<PathBuf, String> {
        let root = self.root()?;
        let candidate = Self::resolve_lexical_with_access(&root, input, true)?;
        Self::resolve_existing_from(&self.access_root_for(&root), &candidate.to_string_lossy(), self.full_access)
    }

    pub fn resolve_existing_for(
        &self,
        workspace_path: Option<&str>,
        input: &str,
    ) -> Result<PathBuf, String> {
        let root = self.root_for(workspace_path)?;
        let candidate = Self::resolve_lexical_with_access(&root, input, true)?;
        Self::resolve_existing_from(&self.access_root_for(&root), &candidate.to_string_lossy(), self.full_access)
    }

    /// 只读文件工具可访问其他已由用户授权的项目；不扩大命令、Git或写入边界。
    /// 同时检查词法与真实路径处于同一授权根，不能借链接读取未授权目录。
    pub fn resolve_read_for(&self, workspace_path: Option<&str>, input: &str) -> Result<(PathBuf, PathBuf), String> {
        let task_root = self.root_for(workspace_path)?;
        let candidate = Self::resolve_lexical_with_access(&task_root, input, true)?;
        let boundary = self.access_root_for(&task_root);
        if self.full_access || candidate.starts_with(normalize_path(&boundary)?) {
            return Self::resolve_existing_from(&boundary, &candidate.to_string_lossy(), self.full_access).map(|path| (path, boundary));
        }
        let roots = self.reference_roots.lock().map_err(|_| "参考目录授权状态不可用".to_string())?;
        let mut matching: Vec<_> = roots.iter().filter(|root| {
            normalize_path(root).is_ok_and(|normalized| candidate.starts_with(normalized))
        }).collect();
        matching.sort_by_key(|root| std::cmp::Reverse(root.components().count()));
        for root in matching {
            if let Ok(path) = Self::resolve_existing_from(root, &candidate.to_string_lossy(), false) {
                return Ok((path, root.clone()));
            }
        }
        Err("无法读取该路径；跨项目读取需要先在界面授权目标项目目录，且路径不能通过链接越界".into())
    }

    fn resolve_existing_from(root: &Path, input: &str, full_access: bool) -> Result<PathBuf, String> {
        let candidate = Self::resolve_lexical_with_access(root, input, full_access)?;
        let resolved = candidate
            .canonicalize()
            .map_err(|e| format!("路径不存在或无法访问：{e}"))?;
        if !full_access && !resolved.starts_with(root) {
            return Err("拒绝访问工作区外的路径".to_string());
        }
        Ok(resolved)
    }

    /// 解析写入目标。即使目标不存在，也会验证最近存在的父目录未通过符号链接跳出工作区。
    pub fn resolve_for_write_for(
        &self,
        workspace_path: Option<&str>,
        input: &str,
    ) -> Result<PathBuf, String> {
        if self.read_only { return Err("计划只读模式禁止文件写入".into()); }
        let root = self.root_for(workspace_path)?;
        let candidate = Self::resolve_lexical_with_access(&root, input, true)?;
        Self::resolve_for_write_from(&self.access_root_for(&root), &candidate.to_string_lossy(), self.full_access)
    }

    /// 沙箱与验证跟随稳定项目根，命令的 cwd 可以位于项目子目录。
    pub fn access_root_for(&self, working: &Path) -> PathBuf {
        self.run_grant.as_ref().map_or_else(|| working.to_path_buf(), |grant| grant.root.clone())
    }

    fn resolve_for_write_from(root: &Path, input: &str, full_access: bool) -> Result<PathBuf, String> {
        let candidate = Self::resolve_lexical_with_access(root, input, full_access)?;
        crate::knowledge_model::reject_generic_write(root, &candidate)?;
        // exists() follows dangling links; inspect each component without following links instead.
        let mut ancestor = candidate.clone();
        loop {
            match std::fs::symlink_metadata(&ancestor) {
                Ok(metadata) => {
                    if crate::refactor_fs::is_link(&metadata) { return Err("拒绝通过链接或重解析点写入".into()); }
                    if metadata.is_file() { crate::refactor_fs::open_checked(&ancestor, false)?; }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
                Err(error) => return Err(format!("无法核对写入路径：{error}")),
            }
            if ancestor == root || !ancestor.pop() { break; }
        }
        if std::fs::symlink_metadata(&candidate).is_ok() {
            let resolved = candidate
                .canonicalize()
                .map_err(|e| format!("无法访问目标路径：{e}"))?;
            if !full_access && !resolved.starts_with(root) {
                return Err("拒绝写入工作区外的路径".to_string());
            }
            crate::knowledge_model::reject_generic_write(root, &resolved)?;
            return Ok(resolved);
        }
        let mut ancestor = candidate
            .parent()
            .ok_or_else(|| "目标路径没有父目录".to_string())?
            .to_path_buf();
        while !ancestor.exists() {
            ancestor = ancestor
                .parent()
                .ok_or_else(|| "无法确定目标父目录".to_string())?
                .to_path_buf();
        }
        let resolved_ancestor = ancestor
            .canonicalize()
            .map_err(|e| format!("无法访问目标父目录：{e}"))?;
        if !full_access && !resolved_ancestor.starts_with(root) {
            return Err("拒绝写入工作区外的路径".to_string());
        }
        crate::knowledge_model::reject_generic_write(root, &resolved_ancestor)?;
        Ok(candidate)
    }

    pub(crate) fn resolve_lexical(root: &Path, input: &str) -> Result<PathBuf, String> {
        Self::resolve_lexical_with_access(root, input, false)
    }

    fn resolve_lexical_with_access(root: &Path, input: &str, full_access: bool) -> Result<PathBuf, String> {
        if input.trim().is_empty() {
            return Err("路径不能为空".to_string());
        }
        let raw = Path::new(input);
        let candidate = if raw.is_absolute() {
            raw.to_path_buf()
        } else {
            root.join(raw)
        };
        let normalized = normalize_path(&candidate)?;
        if full_access { return Ok(normalized); }
        // canonicalize() 在 Windows 返回扩展路径前缀；模型/界面常传普通绝对路径。
        // 只统一前缀表示，仍保留词法边界检查和后续 canonicalize 防链接逃逸检查。
        let normalized_root = normalize_path(root)?;
        let relative = normalized.strip_prefix(&normalized_root)
            .map_err(|_| "拒绝访问工作区外的路径".to_string())?;
        // 返回路径保持根目录的前缀形式，避免写入和作用域规则后续比较再次失配。
        Ok(root.join(relative))
    }
}

fn canonical_workspace(input: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(input)
        .canonicalize()
        .map_err(|error| format!("无法打开任务工作区：{error}"))?;
    if !path.is_dir() {
        return Err("任务工作区必须是一个目录".to_string());
    }
    if path.parent().is_none() { return Err("不能把磁盘根目录作为工作区授权".into()); }
    for name in ["USERPROFILE", "WINDIR", "SystemRoot"] {
        if let Some(protected) = std::env::var_os(name).and_then(|value| PathBuf::from(value).canonicalize().ok()) {
            if path == protected { return Err("不能将用户主目录或系统目录整体授权为工作区".into()); }
        }
    }
    Ok(path)
}

/// 只做词法归一化，先消除 `..` 再进行 starts_with 检查。
fn normalize_path(path: &Path) -> Result<PathBuf, String> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => {
                #[cfg(windows)]
                match prefix.kind() {
                    std::path::Prefix::VerbatimDisk(letter) => normalized.push(format!("{}:", letter as char)),
                    std::path::Prefix::VerbatimUNC(server, share) => {
                        let mut unc = std::ffi::OsString::from("\\\\");
                        unc.push(server); unc.push("\\"); unc.push(share);
                        normalized.push(unc);
                    }
                    _ => normalized.push(prefix.as_os_str()),
                }
                #[cfg(not(windows))]
                normalized.push(prefix.as_os_str());
            }
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return Err("路径不能越过根目录".to_string());
                }
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    Ok(normalized)
}

#[derive(Serialize)]
pub struct WorkspaceInfo {
    pub path: String,
    pub name: String,
    pub branch: Option<String>,
    pub has_git: bool,
}

fn info_for(path: PathBuf) -> WorkspaceInfo {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("workspace")
        .to_string();
    let has_git = path.join(".git").exists();
    let branch = if has_git {
        background_command("git")
            .args(["rev-parse", "--abbrev-ref", "HEAD"])
            .current_dir(&path)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        None
    };
    WorkspaceInfo {
        path: path.to_string_lossy().to_string(),
        name,
        branch,
        has_git,
    }
}

#[tauri::command]
pub fn get_workspace_info(workspace: State<'_, WorkspaceState>) -> Result<WorkspaceInfo, String> {
    Ok(info_for(workspace.root()?))
}

/// 桌面端固定工作区：只在系统文档目录下的 CodeGhost 子目录内创建项目。
/// 不接受调用方传入任意父路径，也不改动 WorkspaceState 或授权集合，
/// 避免异步任务把过期的全局工作区目录绑定到后续操作上。
#[tauri::command]
pub fn create_project_workspace(app: tauri::AppHandle, name: String) -> Result<WorkspaceInfo, String> {
    let documents = app
        .path()
        .document_dir()
        .map_err(|error| format!("无法定位系统文档目录：{error}"))?;
    create_project_workspace_in(&documents, &name)
}

const PROJECT_BASE_DIR: &str = "CodeGhost 项目";

#[tauri::command]
pub fn get_default_chat_workspace(app: tauri::AppHandle) -> Result<WorkspaceInfo, String> {
    let documents = app.path().document_dir().map_err(|error| format!("无法定位文档目录：{error}"))?;
    default_chat_workspace_in(&documents)
}

fn default_chat_workspace_in(documents: &Path) -> Result<WorkspaceInfo, String> {
    let documents = documents.canonicalize().map_err(|error| format!("无法定位文档目录：{error}"))?;
    let mut current = documents.clone();
    for name in ["CodeGhost", "Chats"] {
        let candidate = current.join(name);
        match std::fs::create_dir(&candidate) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(format!("无法创建对话目录：{error}")),
        }
        let canonical = candidate.canonicalize().map_err(|error| format!("无法定位对话目录：{error}"))?;
        if !canonical.is_dir() || canonical.parent() != Some(current.as_path()) || !canonical.starts_with(&documents) {
            return Err("对话目录不可用或通过链接越出系统文档目录".into());
        }
        current = canonical;
    }
    Ok(info_for(current))
}
const MAX_PROJECT_NAME_CHARS: usize = 48;
const MAX_PROJECT_NAME_ATTEMPTS: u32 = 1000;

/// 仅允许在 `documents/CodeGhost` 内创建项目目录。抽出以 `documents` 为参数的版本，
/// 便于用真实临时目录做原生测试。
pub fn create_project_workspace_in(documents: &Path, name: &str) -> Result<WorkspaceInfo, String> {
    validate_project_name(name)?;
    let documents = documents
        .canonicalize()
        .map_err(|error| format!("无法定位文档目录：{error}"))?;
    if !documents.is_dir() {
        return Err("文档目录不可用".to_string());
    }
    let base = documents.join(PROJECT_BASE_DIR);
    match std::fs::create_dir(&base) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if !base.is_dir() {
                return Err(format!("{} 已存在且不是目录", base.display()));
            }
        }
        Err(error) => return Err(format!("无法创建项目根目录：{error}")),
    }
    // 先 canonicalize 再确认 base 仍落在文档目录内，拒绝用链接/junction 把根目录指向外部。
    let base = base
        .canonicalize()
        .map_err(|error| format!("无法定位项目根目录：{error}"))?;
    if !base.starts_with(&documents) {
        return Err("拒绝在文档目录之外创建项目".to_string());
    }
    let created = create_unique_project_dir(&base, name)?;
    let canonical = created
        .canonicalize()
        .map_err(|error| format!("无法定位项目目录：{error}"))?;
    if canonical.parent() != Some(base.as_path()) {
        return Err("拒绝创建越出项目根目录的路径".to_string());
    }
    Ok(info_for(canonical))
}

/// 用 create_dir 原子抢占项目目录名，已存在（文件或目录）一律跳过，
/// 从 `name (2)` 递增到 `name (1000)`，绝不复用他人已有内容。
fn create_unique_project_dir(base: &Path, name: &str) -> Result<PathBuf, String> {
    for attempt in 1..=MAX_PROJECT_NAME_ATTEMPTS {
        let candidate = if attempt == 1 {
            base.join(name)
        } else {
            base.join(format!("{name} ({attempt})"))
        };
        match std::fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("无法创建项目目录：{error}")),
        }
    }
    Err(format!("同名项目过多，无法创建 {name}"))
}

/// 严格校验项目名：拒绝空名、超长、控制字符、Windows 非法字符、
/// 首尾点或空格，以及带扩展名的 Windows 保留名（大小写无关）。
fn validate_project_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("项目名称不能为空".to_string());
    }
    if name.chars().count() > MAX_PROJECT_NAME_CHARS {
        return Err(format!("项目名称不能超过 {MAX_PROJECT_NAME_CHARS} 个字符"));
    }
    if name.chars().any(char::is_control) {
        return Err("项目名称不能包含控制字符".to_string());
    }
    if name.chars().any(|character| "<>:\"/\\|?*".contains(character)) {
        return Err("项目名称不能包含 < > : \" / \\ | ? * 字符".to_string());
    }
    let first = name.chars().next().unwrap_or(' ');
    let last = name.chars().last().unwrap_or(' ');
    if matches!(first, '.' | ' ') || matches!(last, '.' | ' ') {
        return Err("项目名称不能以点或空格开头或结尾".to_string());
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'));
    if reserved {
        return Err("项目名称不能使用 Windows 保留名".to_string());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct InstructionFile {
    pub path: String,
    pub content: String,
}

#[derive(Serialize)]
pub struct ProjectSkill {
    pub name: String,
    pub description: String,
    pub source: String,
    /// frontmatter 中的 version，便于用户判断技能是否过期。
    pub version: String,
    /// frontmatter 声明的 allowed-tools：只作为给模型的建议，不替代白名单与审批。
    pub allowed_tools: Vec<String>,
    /// skill 目录下可渐进披露的资源文件（references / assets / scripts）。
    pub resources: Vec<String>,
}

/// 读取技能目录内的一个资源文件，供渐进披露使用。
#[tauri::command]
pub fn read_skill_resource(
    workspace: State<'_, WorkspaceState>,
    name: String,
    resource: String,
    workspace_path: Option<String>,
) -> Result<String, String> {
    read_skill_resource_in_workspace(&workspace, name, resource, workspace_path)
}

pub fn read_skill_resource_in_workspace(workspace: &WorkspaceState, name: String, resource: String, workspace_path: Option<String>) -> Result<String, String> {
    if !is_safe_skill_name(&name) {
        return Err("技能名称只能包含字母、数字、下划线和连字符".to_string());
    }
    let root = workspace.root_for(workspace_path.as_deref())?;
    let normalized = resource.replace('\\', "/");
    let relative = Path::new(&normalized);
    if relative.is_absolute() || relative.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err("资源路径必须是技能目录内的相对路径".to_string());
    }
    for skill_root in PROJECT_SKILL_ROOTS {
        let skill_dir = root.join(skill_root).join(&name);
        let path = skill_dir.join(relative);
        if !path.is_file() {
            continue;
        }
        let resolved = path.canonicalize().map_err(|error| format!("无法读取技能资源: {error}"))?;
        let canonical_skill = skill_dir.canonicalize().map_err(|error| format!("无法定位技能目录: {error}"))?;
        if !canonical_skill.starts_with(&root) || !resolved.starts_with(&canonical_skill) {
            return Err("拒绝读取技能目录外的资源".to_string());
        }
        let content = std::fs::read_to_string(resolved).map_err(|error| format!("无法读取技能资源: {error}"))?;
        return Ok(content.chars().take(120_000).collect());
    }
    Err(format!("未找到技能资源：{name}/{resource}"))
}

const PROJECT_SKILL_ROOTS: [&str; 4] = [
    ".codeghost/skills",
    ".agents/skills",
    ".claude/skills",
    ".codex/skills",
];

const SCOPED_INSTRUCTION_CANDIDATES: [&str; 4] =
    ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".codeghost/rules.md"];
const MAX_SCOPED_INSTRUCTION_CHARS: usize = 12_000;
const MAX_SCOPED_INSTRUCTIONS_TOTAL_CHARS: usize = 48_000;

/// 读取约定的项目级规则文件。内容只作为系统提示的一部分，不执行文件中的命令。
#[tauri::command]
pub fn read_project_instructions(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
) -> Result<Vec<InstructionFile>, String> {
    read_project_instructions_in_workspace(&workspace, workspace_path)
}

pub fn read_project_instructions_in_workspace(workspace: &WorkspaceState, workspace_path: Option<String>) -> Result<Vec<InstructionFile>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let candidates = [
        "AGENTS.md",
        "CLAUDE.md",
        "GEMINI.md",
        ".github/copilot-instructions.md",
        ".codeghost/rules.md",
    ];
    let mut files = Vec::new();
    for relative in candidates {
        let path = root.join(relative);
        if !path.is_file() {
            continue;
        }
        let path = workspace.resolve_existing_for(workspace_path.as_deref(), relative)?;
        let content = std::fs::read_to_string(&path)
            .map_err(|error| format!("无法读取 {relative}: {error}"))?;
        files.push(InstructionFile {
            path: relative.to_string(),
            content: content.chars().take(24_000).collect(),
        });
    }
    Ok(files)
}

/// 读取目标路径所在子目录及其父目录的规则。根目录规则已在任务开始时注入，
/// 这里只返回从父级到子级的增量规则，供首次文件修改前安全回灌给模型。
#[tauri::command]
pub fn read_scoped_project_instructions(
    workspace: State<'_, WorkspaceState>,
    target_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> Result<Vec<InstructionFile>, String> {
    let workspace = workspace.for_execution(execution_mode);
    read_scoped_project_instructions_in_workspace(&workspace, target_path, workspace_path)
}

pub fn read_scoped_project_instructions_in_workspace(workspace: &WorkspaceState, target_path: String, workspace_path: Option<String>) -> Result<Vec<InstructionFile>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    if workspace.full_access && !workspace.resolve_for_write_for(workspace_path.as_deref(), &target_path)?.starts_with(&root) {
        return Ok(Vec::new());
    }
    read_scoped_instructions_for(&root, &target_path)
}

fn read_scoped_instructions_for(
    root: &Path,
    target_path: &str,
) -> Result<Vec<InstructionFile>, String> {
    let target = WorkspaceState::resolve_for_write_from(root, target_path, false)?;
    let target_dir = if target.is_dir() {
        target
    } else {
        target
            .parent()
            .ok_or_else(|| "目标路径没有父目录".to_string())?
            .to_path_buf()
    };
    let relative_dir = target_dir
        .strip_prefix(root)
        .map_err(|_| "目标目录不在任务工作区内".to_string())?;

    let mut directories = Vec::new();
    let mut current = root.to_path_buf();
    for component in relative_dir.components() {
        current.push(component.as_os_str());
        directories.push(current.clone());
    }

    let mut files = Vec::new();
    let mut seen = HashSet::new();
    let mut remaining = MAX_SCOPED_INSTRUCTIONS_TOTAL_CHARS;
    for directory in directories {
        for candidate in SCOPED_INSTRUCTION_CANDIDATES {
            let path = directory.join(candidate);
            if !path.is_file() {
                continue;
            }
            let canonical = path
                .canonicalize()
                .map_err(|error| format!("无法访问作用域规则 {}：{error}", path.display()))?;
            if !canonical.starts_with(root) {
                return Err(format!("拒绝读取工作区外的作用域规则：{}", path.display()));
            }
            if !seen.insert(canonical) || remaining == 0 {
                continue;
            }
            let content = std::fs::read_to_string(&path)
                .map_err(|error| format!("无法读取作用域规则 {}：{error}", path.display()))?;
            let limit = remaining.min(MAX_SCOPED_INSTRUCTION_CHARS);
            let content: String = content.chars().take(limit).collect();
            remaining = remaining.saturating_sub(content.chars().count());
            let relative = path
                .strip_prefix(root)
                .map_err(|_| "作用域规则不在任务工作区内".to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            files.push(InstructionFile {
                path: relative,
                content,
            });
        }
    }
    Ok(files)
}

#[tauri::command]
pub fn list_project_skills(
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
) -> Result<Vec<ProjectSkill>, String> {
    list_project_skills_in_workspace(&workspace, workspace_path)
}

pub fn list_project_skills_in_workspace(workspace: &WorkspaceState, workspace_path: Option<String>) -> Result<Vec<ProjectSkill>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    discover_project_skills(&root)
}

fn discover_project_skills(root: &Path) -> Result<Vec<ProjectSkill>, String> {
    let canonical_root = root.canonicalize().map_err(|error| error.to_string())?;
    let mut skills = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for skill_root in PROJECT_SKILL_ROOTS {
        let skills_dir = root.join(skill_root);
        if !skills_dir.is_dir() {
            continue;
        }
        for entry in std::fs::read_dir(skills_dir).map_err(|error| error.to_string())? {
            let Ok(entry) = entry else { continue };
            let skill_file = entry.path().join("SKILL.md");
            if !skill_file.is_file() {
                continue;
            }
            let resolved = skill_file.canonicalize().map_err(|error| error.to_string())?;
            if !resolved.starts_with(&canonical_root) { continue; }
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_safe_skill_name(&name) || !seen.insert(name.clone()) {
                continue;
            }
            let content = std::fs::read_to_string(skill_file).map_err(|error| error.to_string())?;
            let (meta, _) = parse_skill_frontmatter(&content);
            skills.push(ProjectSkill {
                description: meta.description,
                name,
                source: skill_root.to_string(),
                version: meta.version,
                allowed_tools: meta.allowed_tools,
                resources: list_skill_resources(&entry.path()),
            });
        }
    }
    skills.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(skills)
}

/// Skill 目录内可渐进披露的资源文件（相对 skill 目录的路径），按名称排序。
/// 只列一层子目录，避免把 node_modules 之类的深层目录整棵扫出来。
fn list_skill_resources(skill_dir: &Path) -> Vec<String> {
    const RESOURCE_ROOTS: [&str; 3] = ["references", "assets", "scripts"];
    let mut resources = Vec::new();
    for root in RESOURCE_ROOTS {
        let dir = skill_dir.join(root);
        if !dir.is_dir() {
            continue;
        }
        collect_resource_files(&dir, skill_dir, &mut resources, 0);
        if resources.len() >= 60 {
            break;
        }
    }
    resources.sort();
    resources.truncate(60);
    resources
}

fn collect_resource_files(dir: &Path, skill_dir: &Path, out: &mut Vec<String>, depth: usize) {
    if depth > 3 || out.len() >= 60 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_resource_files(&path, skill_dir, out, depth + 1);
            continue;
        }
        let Ok(relative) = path.strip_prefix(skill_dir) else { continue };
        let text = relative.to_string_lossy().replace('\\', "/");
        if text.len() <= 200 {
            out.push(text);
        }
        if out.len() >= 60 {
            return;
        }
    }
}

struct SkillMeta {
    description: String,
    version: String,
    allowed_tools: Vec<String>,
}

/// 解析 SKILL.md 的 YAML frontmatter。
/// 只认单行 `key: value` 与最简列表（`key:` 后跟 `- item`），不做通用 YAML——技能元信息本就简单，
/// 复杂结构留在正文里表达。解析失败时退化为「取首个非标题行」的兜底描述。
fn parse_skill_frontmatter(content: &str) -> (SkillMeta, String) {
    let mut meta = SkillMeta { description: String::new(), version: String::new(), allowed_tools: Vec::new() };
    let bom = if content.starts_with('\u{feff}') { '\u{feff}'.len_utf8() } else { 0 };
    let rest = &content[bom..];
    let mut body_start = 0usize;
    if rest.trim_start().starts_with("---") {
        // 用行号定位，避免手工累加字节数在 CRLF / 空行上出错。
        let lines: Vec<&str> = rest.lines().collect();
        let mut current_list: Option<&str> = None;
        let mut block_end: Option<usize> = None;
        for (index, raw) in lines.iter().enumerate().skip(1) {
            let line = raw.trim_end();
            if line.trim() == "---" {
                block_end = Some(index);
                break;
            }
            // 列表项可能带缩进（YAML 常见写法），先去掉行首空白再判定。
            if let Some(item) = line.trim_start().strip_prefix("- ") {
                if current_list == Some("allowed-tools") {
                    let value = item.trim().trim_matches(['\'', '"']);
                    if !value.is_empty() {
                        meta.allowed_tools.push(value.to_string());
                    }
                }
                continue;
            }
            current_list = None;
            let Some((key, value)) = line.split_once(':') else { continue };
            let key = key.trim();
            let value = value.trim();
            if value.is_empty() {
                if key == "allowed-tools" || key == "allowed_tools" {
                    current_list = Some("allowed-tools");
                } else if key == "resources" {
                    current_list = Some("resources");
                }
                continue;
            }
            let clean = value.trim_matches(['\'', '"']).to_string();
            match key {
                "description" => meta.description = clean.chars().take(240).collect(),
                "version" => meta.version = clean.chars().take(32).collect(),
                "allowed-tools" | "allowed_tools" => {
                    meta.allowed_tools = clean
                        .trim_matches(['[', ']'])
                        .split(',')
                        .map(|item| item.trim().trim_matches(['\'', '"']))
                        .filter(|item| !item.is_empty())
                        .map(str::to_string)
                        .collect();
                }
                _ => {}
            }
        }
        if let Some(end) = block_end {
            // 正文按原始字符串的行重新拼接，保留原先的换行风格。
            let body_lines: Vec<&str> = lines[end + 1..].to_vec();
            let body = body_lines.join("\n");
            body_start = rest.len() - body.len();
        }
    }
    // 逗号列表被误当单值时（`allowed-tools: Read Write`）再拆一次。
    if meta.allowed_tools.len() == 1 && meta.allowed_tools[0].contains(' ') {
        meta.allowed_tools = meta.allowed_tools[0]
            .split_whitespace()
            .map(str::to_string)
            .collect();
    }
    let body = rest.get(body_start..).unwrap_or("").trim_start_matches('\n').to_string();
    if meta.description.is_empty() {
        meta.description = fallback_skill_description(&body);
    }
    (meta, body)
}

fn fallback_skill_description(body: &str) -> String {
    body.lines()
        .map(str::trim)
        .find(|line| {
            !line.is_empty()
                && !line.starts_with('#')
                && !line.starts_with("---")
                && !line.starts_with("name:")
                && !line.starts_with("description:")
        })
        .unwrap_or("项目技能")
        .chars()
        .take(240)
        .collect()
}

#[tauri::command]
pub fn read_project_skill(
    workspace: State<'_, WorkspaceState>,
    name: String,
    workspace_path: Option<String>,
) -> Result<String, String> {
    read_project_skill_in_workspace(&workspace, name, workspace_path)
}

pub fn read_project_skill_in_workspace(workspace: &WorkspaceState, name: String, workspace_path: Option<String>) -> Result<String, String> {
    if !is_safe_skill_name(&name) {
        return Err("技能名称只能包含字母、数字、下划线和连字符".to_string());
    }
    let root = workspace.root_for(workspace_path.as_deref())?;
    for skill_root in PROJECT_SKILL_ROOTS {
        let path = root.join(skill_root).join(&name).join("SKILL.md");
        if path.is_file() {
            let resolved = path
                .canonicalize()
                .map_err(|error| format!("无法读取技能: {error}"))?;
            if !resolved.starts_with(&root) {
                return Err("拒绝读取工作区外的技能".to_string());
            }
            let content = std::fs::read_to_string(resolved)
                .map_err(|error| format!("无法读取技能: {error}"))?;
            return Ok(content.chars().take(48_000).collect());
        }
    }
    Err(format!("未找到项目 Skill：{name}"))
}

fn is_safe_skill_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-'))
}

#[tauri::command]
// 用户在应用内选择、粘贴或恢复项目即建立该目录的授权，不再弹原生重复确认。
pub fn set_workspace_root(
    workspace: State<'_, WorkspaceState>,
    path: String,
) -> Result<WorkspaceInfo, String> {
    workspace.set_root(&path)?;
    Ok(info_for(workspace.root()?))
}

#[tauri::command]
// 仍由原生规范化目录并加入精确根目录集合；不向模型工具暴露授权入口。
pub fn authorize_workspace(
    workspace: State<'_, WorkspaceState>,
    path: String,
) -> Result<WorkspaceInfo, String> {
    let canonical = workspace.authorize_root(&path)?;
    Ok(info_for(canonical))
}

/// 单次桌面进程内的显式参考授权，不更改当前任务根；不向模型工具开放。
#[tauri::command]
pub fn authorize_reference_workspace(workspace: State<'_, WorkspaceState>, path: String) -> Result<WorkspaceInfo, String> {
    workspace.authorize_reference_root(&path).map(reference_info)
}

#[tauri::command]
pub fn list_reference_workspaces(workspace: State<'_, WorkspaceState>) -> Result<Vec<WorkspaceInfo>, String> {
    let roots = workspace.reference_roots.lock().map_err(|_| "参考目录授权状态不可用")?;
    let mut paths: Vec<_> = roots.iter().cloned().collect(); paths.sort();
    Ok(paths.into_iter().map(reference_info).collect())
}

#[tauri::command]
pub fn revoke_reference_workspace(workspace: State<'_, WorkspaceState>, path: String) -> Result<(), String> {
    workspace.revoke_reference_root(&path)
}

fn reference_info(path: PathBuf) -> WorkspaceInfo {
    WorkspaceInfo {
        name: path.file_name().and_then(|name| name.to_str()).unwrap_or("reference").to_owned(),
        path: path.to_string_lossy().into_owned(), branch: None, has_git: false,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        create_project_workspace_in,
        discover_project_skills, is_safe_model_base_url, model_directory_endpoint,
        parse_skill_frontmatter, read_scoped_instructions_for, WorkspaceState,
    };
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn workspace_selection_ipc_needs_no_dialog_and_preserves_directory_boundaries() {
        let directory = tempfile::tempdir().unwrap();
        let initial = directory.path().join("initial");
        let selected = directory.path().join("selected");
        let outside = directory.path().join("outside");
        for path in [&initial, &selected, &outside] { fs::create_dir(path).unwrap(); }
        let state = WorkspaceState::new(initial.clone());
        // 不注册dialog插件：真实IPC必须直接完成，且不取消原生目录边界检查。
        let app = tauri::test::mock_builder().manage(state.clone())
            .invoke_handler(tauri::generate_handler![super::authorize_workspace, super::set_workspace_root])
            .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let call = |cmd: &str, path: &std::path::Path| tauri::test::get_ipc_response(&window, tauri::webview::InvokeRequest {
            cmd: cmd.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(serde_json::json!({"path":path})),
            headers: Default::default(), invoke_key: tauri::test::INVOKE_KEY.into(),
        });
        assert!(call("authorize_workspace", &selected).is_ok());
        assert_eq!(state.root().unwrap(), initial.canonicalize().unwrap());
        assert_eq!(state.root_for(selected.to_str()).unwrap(), selected.canonicalize().unwrap());
        assert!(state.root_for(outside.to_str()).is_err());
        assert!(state.resolve_existing_for(selected.to_str(), "../outside").is_err());
        assert!(call("set_workspace_root", &selected).is_ok());
        assert_eq!(state.root().unwrap(), selected.canonicalize().unwrap());
        let file = directory.path().join("not-a-directory"); fs::write(&file, "fixture").unwrap();
        for invalid in [file, directory.path().join("missing")] {
            assert!(call("authorize_workspace", &invalid).is_err());
            assert!(call("set_workspace_root", &invalid).is_err());
            assert!(state.root_for(invalid.to_str()).is_err());
        }
        assert_eq!(state.root().unwrap(), selected.canonicalize().unwrap());
    }

    #[test]
    fn cross_project_reads_require_authorization_without_expanding_write_or_command_scope() {
        let fixture = tempfile::tempdir().unwrap();
        let first = fixture.path().join("first");
        let second = fixture.path().join("second");
        let outside = fixture.path().join("outside");
        for root in [&first, &second, &outside] { fs::create_dir(root).unwrap(); }
        let file = second.join("sample.txt");
        fs::write(&file, "authorized reference").unwrap();
        let state = WorkspaceState::new(first.clone());
        assert!(state.resolve_read_for(None, &file.to_string_lossy()).is_err());
        state.authorize_reference_root(&second.to_string_lossy()).unwrap();
        assert!(state.root_for(second.to_str()).is_err(), "只读参考不能成为写入/命令任务根");
        let (read, root) = state.resolve_read_for(None, &file.to_string_lossy()).unwrap();
        assert_eq!(read, file.canonicalize().unwrap());
        assert_eq!(root, second.canonicalize().unwrap());
        assert_eq!(state.root().unwrap(), first.canonicalize().unwrap());
        assert!(state.resolve_existing_for(None, &file.to_string_lossy()).is_err());
        assert!(state.resolve_for_write_for(None, &file.to_string_lossy()).is_err());
        assert!(state.resolve_read_for(None, &outside.to_string_lossy()).is_err());
        assert!(state.resolve_read_for(Some(&outside.to_string_lossy()), &file.to_string_lossy()).is_err());
        assert!(state.resolve_read_for(None, "missing.txt").unwrap_err().contains("路径不存在"));
        assert!(state.for_execution(Some(crate::execution_mode::ExecutionMode::Plan))
            .resolve_read_for(None, &file.to_string_lossy()).is_ok());
        state.revoke_reference_root(&second.canonicalize().unwrap().to_string_lossy()).unwrap();
        assert!(state.resolve_read_for(None, &file.to_string_lossy()).is_err());
    }

    #[test]
    fn reference_authorization_limit_is_canonical_idempotent_and_revocable_after_removal() {
        let fixture = tempfile::tempdir().unwrap();
        let task = fixture.path().join("task"); fs::create_dir(&task).unwrap();
        let state = WorkspaceState::new(task.clone());
        let roots: Vec<_> = (0..17).map(|index| {
            let path = fixture.path().join(format!("reference-{index}")); fs::create_dir(&path).unwrap(); path
        }).collect();
        let mut authorized = Vec::new();
        for path in &roots[..16] { authorized.push(state.authorize_reference_root(&path.to_string_lossy()).unwrap()); }
        assert_eq!(state.reference_roots.lock().unwrap().len(), 16);
        assert_eq!(state.authorize_reference_root(&roots[0].join(".").to_string_lossy()).unwrap(), authorized[0]);
        assert!(state.authorize_reference_root(&roots[16].to_string_lossy()).unwrap_err().contains("16"));
        assert!(state.resolve_read_for(None, &roots[16].to_string_lossy()).is_err());
        assert_eq!(state.root().unwrap(), task.canonicalize().unwrap());
        fs::remove_dir(&roots[0]).unwrap();
        state.revoke_reference_root(&authorized[0].to_string_lossy()).unwrap();
        state.revoke_reference_root(&authorized[0].to_string_lossy()).unwrap();
        state.authorize_reference_root(&roots[16].to_string_lossy()).unwrap();
        assert_eq!(state.reference_roots.lock().unwrap().len(), 16);
        assert!(state.root_for(roots[16].to_str()).is_err());
    }

    #[test]
    fn reference_authorization_rejects_invalid_roots_and_internal_roots_do_not_grant_reads() {
        let fixture = tempfile::tempdir().unwrap();
        let task = fixture.path().join("task"); let internal = fixture.path().join("internal");
        for path in [&task, &internal] { fs::create_dir(path).unwrap(); }
        let state = WorkspaceState::new(task);
        let file = internal.join("file.txt"); fs::write(&file, "fixture").unwrap();
        state.authorize_root(&internal.to_string_lossy()).unwrap();
        assert!(state.resolve_read_for(None, &file.to_string_lossy()).is_err(), "内部任务授权不能自动升级为参考读取");
        assert!(state.resolve_read_for(internal.to_str(), "file.txt").is_ok());
        for invalid in ["relative/path".to_owned(), file.to_string_lossy().into_owned(),
            fixture.path().join("missing").to_string_lossy().into_owned(), "x".repeat(4097)] {
            assert!(state.authorize_reference_root(&invalid).is_err());
        }
        assert!(state.reference_roots.lock().unwrap().is_empty());
    }

    #[test]
    fn parses_skill_frontmatter_metadata() {
        let raw = "---\nname: pdf\ndescription: 处理 PDF\nversion: 2.1.0\nallowed-tools: Read, Write\n---\n\n# 正文\n内容";
        let (meta, body) = parse_skill_frontmatter(raw);
        assert_eq!(meta.description, "处理 PDF");
        assert_eq!(meta.version, "2.1.0");
        assert_eq!(meta.allowed_tools, vec!["Read".to_string(), "Write".to_string()]);
        assert!(body.starts_with("# 正文"));
        assert!(!body.contains("name: pdf"));
    }

    #[test]
    fn default_chat_workspace_is_reused_without_touching_existing_files() {
        let directory = tempfile::tempdir().unwrap();
        let first = super::default_chat_workspace_in(directory.path()).unwrap();
        let file = std::path::Path::new(&first.path).join("existing.txt");
        fs::write(&file, "fixture").unwrap();
        let next = super::default_chat_workspace_in(directory.path()).unwrap();
        assert_eq!(first.path, next.path);
        assert_eq!(fs::read_to_string(file).unwrap(), "fixture");
        let blocked = tempfile::tempdir().unwrap();
        fs::write(blocked.path().join("CodeGhost"), "not directory").unwrap();
        assert!(super::default_chat_workspace_in(blocked.path()).is_err());
    }

    #[test]
    fn parses_skill_frontmatter_without_block() {
        let (meta, body) = parse_skill_frontmatter("# 标题\n\n第一段说明。");
        assert_eq!(meta.description, "第一段说明。");
        assert!(meta.version.is_empty());
        assert!(meta.allowed_tools.is_empty());
        assert_eq!(body, "# 标题\n\n第一段说明。");
    }

    #[test]
    fn unclosed_frontmatter_falls_back_to_body() {
        let raw = "---\ndescription: 未闭合\n\n正文";
        let (meta, body) = parse_skill_frontmatter(raw);
        assert_eq!(body, raw);
        assert!(!meta.description.is_empty());
    }

    #[test]
    fn parses_yaml_list_style_allowed_tools() {
        let raw = "---\ndescription: 技能\nallowed-tools:\n  - Read\n  - Grep\n---\n正文";
        let (meta, _) = parse_skill_frontmatter(raw);
        assert_eq!(meta.allowed_tools, vec!["Read".to_string(), "Grep".to_string()]);
    }

    #[test]
    fn parses_skill_frontmatter_with_crlf() {
        let raw = "---\r\ndescription: CRLF 技能\r\nversion: 1.0\r\n---\r\n\r\n# 正文\r\n内容";
        let (meta, body) = parse_skill_frontmatter(raw);
        assert_eq!(meta.description, "CRLF 技能");
        assert_eq!(meta.version, "1.0");
        assert!(body.starts_with("# 正文"), "body was {body:?}");
    }

    #[test]
    #[cfg(windows)]
    fn windows_plain_and_verbatim_paths_share_lexical_boundary() {
        use std::path::Path;
        let root = Path::new(r"\\?\C:\fixture\repo");
        assert!(WorkspaceState::resolve_lexical(root, r"C:\fixture\repo\src\main.rs").is_ok());
        assert!(WorkspaceState::resolve_lexical(root, r"\\?\C:\fixture\repo\src\main.rs").is_ok());
        assert!(WorkspaceState::resolve_lexical(root, r"C:\fixture\repo-other\main.rs").is_err());
        assert!(WorkspaceState::resolve_lexical(root, r"C:\fixture\repo\..\outside.rs").is_err());
        let unc = Path::new(r"\\?\UNC\server\share\repo");
        assert!(WorkspaceState::resolve_lexical(unc, r"\\server\share\repo\main.rs").is_ok());
        assert!(WorkspaceState::resolve_lexical(unc, r"\\server\other\repo\main.rs").is_err());
    }

    #[test]
    fn confines_existing_and_new_paths_to_workspace() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("codeghost-workspace-{suffix}"));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src").join("main.rs"), "fn main() {}\n").unwrap();
        let state = WorkspaceState::new(root.clone());
        assert!(state.resolve_existing("src/main.rs").is_ok());
        assert!(state.resolve_for_write_for(None, "src/new.rs").is_ok());
        assert!(state.resolve_for_write_for(None, "../outside.rs").is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn task_workspace_is_resolved_without_switching_global_root() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let global = std::env::temp_dir().join(format!("codeghost-global-{suffix}"));
        let task = std::env::temp_dir().join(format!("codeghost-task-{suffix}"));
        fs::create_dir_all(global.join("src")).unwrap();
        fs::create_dir_all(task.join("src")).unwrap();
        fs::write(task.join("src").join("task.rs"), "fn task() {}\n").unwrap();
        let state = WorkspaceState::new(global.clone());

        let task_text = task.to_string_lossy().to_string();
        assert!(state.root_for(Some(&task_text)).is_err());
        state.set_root(&task_text).unwrap();
        state.set_root(&global.to_string_lossy()).unwrap();
        assert_eq!(
            state.root_for(Some(&task_text)).unwrap(),
            task.canonicalize().unwrap()
        );
        assert_eq!(
            state
                .resolve_existing_for(Some(&task_text), "src/task.rs")
                .unwrap(),
            task.join("src").join("task.rs").canonicalize().unwrap()
        );
        assert_eq!(state.root().unwrap(), global.canonicalize().unwrap());
        assert!(state
            .resolve_for_write_for(Some(&task_text), "../outside.rs")
            .is_err());

        let _ = fs::remove_dir_all(global);
        let _ = fs::remove_dir_all(task);
    }

    #[test]
    fn authorizing_workspace_does_not_switch_current_root() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let global = std::env::temp_dir().join(format!("codeghost-authorize-global-{suffix}"));
        let target = std::env::temp_dir().join(format!("codeghost-authorize-target-{suffix}"));
        fs::create_dir_all(&global).unwrap();
        fs::create_dir_all(&target).unwrap();
        let state = WorkspaceState::new(global.clone());
        let canonical_target = state.authorize_root(&target.to_string_lossy()).unwrap();
        assert_eq!(canonical_target, target.canonicalize().unwrap());
        assert_eq!(state.root().unwrap(), global.canonicalize().unwrap());
        assert_eq!(state.root_for(Some(&target.to_string_lossy())).unwrap(), canonical_target);
        assert!(state
            .authorize_root(&target.join("missing").to_string_lossy())
            .is_err());
        assert_eq!(state.root().unwrap(), global.canonicalize().unwrap());
        let _ = fs::remove_dir_all(global);
        let _ = fs::remove_dir_all(target);
    }

    #[test]
    fn model_directory_http_consent_is_bound_to_exact_origin() {
        let endpoint = "http://gateway.example.com:8080/v1";
        assert_eq!(super::model_directory_endpoint_with_transport("oneapi-fixture", "synthetic-key", Some(endpoint), Some("http://gateway.example.com:8080")).unwrap(), "http://gateway.example.com:8080/v1/models");
        for origin in [None, Some("http://gateway.example.com"), Some("http://other.example.com:8080")] {
            assert!(super::model_directory_endpoint_with_transport("oneapi-fixture", "synthetic-key", Some(endpoint), origin).is_err());
        }
        for suffix in ["?key=secret", "#fragment"] {
            assert!(!super::is_model_transport_allowed(&format!("{endpoint}{suffix}"), Some("http://gateway.example.com:8080")));
        }
    }

    #[test]
    fn model_directory_endpoint_never_uses_an_insecure_remote_url() {
        assert!(is_safe_model_base_url("https://gateway.example.com/v1"));
        assert!(is_safe_model_base_url("http://127.0.0.1:4000/v1"));
        assert!(!is_safe_model_base_url("http://gateway.example.com/v1"));
        assert!(!is_safe_model_base_url("file:///tmp/models"));
    }

    #[test]
    fn bailian_plan_keys_use_their_official_model_directories() {
        assert_eq!(
            model_directory_endpoint("qwen", "sk-sp-test", None).unwrap(),
            "https://coding.dashscope.aliyuncs.com/v1/models"
        );
        assert!(model_directory_endpoint("qwen", "sk-ws-test", None).is_err());
        assert_eq!(
            model_directory_endpoint("qwen", "sk-ws-test", Some("https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1")).unwrap(),
            "https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models"
        );
        assert!(model_directory_endpoint("qwen", "sk-ws-test", Some("https://ws-example.cn-beijing.maas.aliyuncs.com/apps/anthropic")).is_err());
        assert!(model_directory_endpoint("openai", "sk-sp-test", None).is_err());
    }

    #[test]
    fn discovers_compatible_skill_roots_with_codeghost_precedence() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("codeghost-skills-{suffix}"));
        fs::create_dir_all(root.join(".codeghost/skills/review")).unwrap();
        fs::create_dir_all(root.join(".claude/skills/review")).unwrap();
        fs::create_dir_all(root.join(".agents/skills/test")).unwrap();
        fs::write(
            root.join(".codeghost/skills/review/SKILL.md"),
            "# Review\nPrimary review workflow\n",
        )
        .unwrap();
        fs::write(
            root.join(".claude/skills/review/SKILL.md"),
            "# Review\nDuplicate\n",
        )
        .unwrap();
        fs::write(
            root.join(".agents/skills/test/SKILL.md"),
            "---\ndescription: Run focused tests\n---\n# Test\n",
        )
        .unwrap();
        let skills = discover_project_skills(&root).unwrap();
        assert_eq!(skills.len(), 2);
        assert_eq!(skills[0].name, "review");
        assert_eq!(skills[0].source, ".codeghost/skills");
        assert_eq!(skills[1].description, "Run focused tests");
        assert!(skills[0].resources.is_empty());
        assert_eq!(
            parse_skill_frontmatter("---\ndescription: 'Quoted value'\n---\n").0.description,
            "Quoted value"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn lists_skill_resources_for_progressive_disclosure() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("codeghost-skill-res-{suffix}"));
        let skill_dir = root.join(".codeghost/skills/pdf");
        fs::create_dir_all(skill_dir.join("references")).unwrap();
        fs::create_dir_all(skill_dir.join("scripts")).unwrap();
        fs::create_dir_all(skill_dir.join("unrelated")).unwrap();
        fs::write(skill_dir.join("SKILL.md"), "---\ndescription: PDF\n---\n正文\n").unwrap();
        fs::write(skill_dir.join("references/api.md"), "api").unwrap();
        fs::write(skill_dir.join("scripts/render.py"), "print()").unwrap();
        fs::write(skill_dir.join("unrelated/ignored.md"), "x").unwrap();
        let skills = discover_project_skills(&root).unwrap();
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].resources, vec!["references/api.md".to_string(), "scripts/render.py".to_string()]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn loads_scoped_rules_from_parent_to_child_without_repeating_root() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("codeghost-scoped-rules-{suffix}"));
        fs::create_dir_all(root.join("packages/api/src")).unwrap();
        fs::create_dir_all(root.join("packages/api/.codeghost")).unwrap();
        fs::write(root.join("AGENTS.md"), "root rule").unwrap();
        fs::write(root.join("packages/AGENTS.md"), "packages rule").unwrap();
        fs::write(root.join("packages/api/CLAUDE.md"), "api rule").unwrap();
        fs::write(
            root.join("packages/api/.codeghost/rules.md"),
            "codeghost api rule",
        )
        .unwrap();
        let canonical = root.canonicalize().unwrap();

        let rules = read_scoped_instructions_for(&canonical, "packages/api/src/new.ts").unwrap();
        assert_eq!(
            rules
                .iter()
                .map(|rule| rule.path.as_str())
                .collect::<Vec<_>>(),
            vec![
                "packages/AGENTS.md",
                "packages/api/CLAUDE.md",
                "packages/api/.codeghost/rules.md"
            ]
        );
        assert!(!rules.iter().any(|rule| rule.path == "AGENTS.md"));
        let _ = fs::remove_dir_all(root);
    }

    fn unique_temp_dir(prefix: &str) -> std::path::PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("codeghost-{prefix}-{suffix}"))
    }

    #[test]
    fn creates_project_with_chinese_name_under_codeghost() {
        let documents = unique_temp_dir("create-project-zh");
        fs::create_dir_all(&documents).unwrap();
        let info = create_project_workspace_in(&documents, "我的项目").unwrap();
        let expected = documents.join("CodeGhost 项目").join("我的项目");
        assert_eq!(info.name, "我的项目");
        assert_eq!(
            std::path::PathBuf::from(&info.path),
            expected.canonicalize().unwrap()
        );
        assert!(expected.is_dir());
        let _ = fs::remove_dir_all(&documents);
    }

    #[test]
    fn duplicate_name_keeps_existing_content_and_appends_suffix() {
        let documents = unique_temp_dir("create-project-dup");
        fs::create_dir_all(&documents).unwrap();
        let first = create_project_workspace_in(&documents, "proj").unwrap();
        let marker = std::path::PathBuf::from(&first.path).join("keep.txt");
        fs::write(&marker, "keep").unwrap();
        let second = create_project_workspace_in(&documents, "proj").unwrap();
        let expected = documents.join("CodeGhost 项目").join("proj (2)");
        assert_eq!(
            std::path::PathBuf::from(&second.path),
            expected.canonicalize().unwrap()
        );
        assert_eq!(fs::read_to_string(&marker).unwrap(), "keep");
        assert!(expected.is_dir());
        let _ = fs::remove_dir_all(&documents);
    }

    #[test]
    fn skips_existing_file_with_same_name() {
        let documents = unique_temp_dir("create-project-file");
        fs::create_dir_all(documents.join("CodeGhost 项目")).unwrap();
        fs::write(documents.join("CodeGhost 项目").join("proj"), "occupied").unwrap();
        let info = create_project_workspace_in(&documents, "proj").unwrap();
        let expected = documents.join("CodeGhost 项目").join("proj (2)");
        assert_eq!(
            std::path::PathBuf::from(&info.path),
            expected.canonicalize().unwrap()
        );
        assert_eq!(
            fs::read_to_string(documents.join("CodeGhost 项目").join("proj")).unwrap(),
            "occupied"
        );
        let _ = fs::remove_dir_all(&documents);
    }

    #[test]
    fn rejects_invalid_names_without_creating_base() {
        let documents = unique_temp_dir("create-project-invalid");
        fs::create_dir_all(&documents).unwrap();
        let long = "a".repeat(49);
        let invalid = [
            "", "  ", ".hidden", "trailing.", "trailing ", "a/b", "a\\b", "a:b", "a*b",
            "a?b", "a\"b", "a<b", "a>b", "a|b", "con", "CON", "com1", "LPT9.txt", "aux.md",
            "nul", "tab\tname", long.as_str(),
        ];
        for name in invalid {
            assert!(
                create_project_workspace_in(&documents, name).is_err(),
                "应拒绝 {name:?}"
            );
        }
        assert!(!documents.join("CodeGhost 项目").exists());
        let _ = fs::remove_dir_all(&documents);
    }

    #[test]
    fn concurrent_creation_yields_unique_directories() {
        let documents = unique_temp_dir("create-project-concurrent");
        fs::create_dir_all(&documents).unwrap();
        let mut handles = Vec::new();
        for _ in 0..16 {
            let documents = documents.clone();
            handles.push(std::thread::spawn(move || {
                create_project_workspace_in(&documents, "race").unwrap().path
            }));
        }
        let mut paths: Vec<String> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        paths.sort();
        paths.dedup();
        assert_eq!(paths.len(), 16);
        assert!(paths.iter().all(|path| std::path::Path::new(path).is_dir()));
        let _ = fs::remove_dir_all(&documents);
    }

    #[test]
    fn rejects_when_base_path_is_a_regular_file() {
        let documents = unique_temp_dir("create-project-basefile");
        fs::create_dir_all(&documents).unwrap();
        fs::write(documents.join("CodeGhost 项目"), "not a dir").unwrap();
        assert!(create_project_workspace_in(&documents, "proj").is_err());
        assert!(documents.join("CodeGhost 项目").is_file());
        let _ = fs::remove_dir_all(&documents);
    }

    #[test]
    fn rejects_link_escape_of_base_directory() {
        let documents = unique_temp_dir("create-project-link");
        let outside = unique_temp_dir("create-project-outside");
        fs::create_dir_all(&documents).unwrap();
        fs::create_dir_all(&outside).unwrap();
        if !link_base_to(&documents.join("CodeGhost 项目"), &outside) {
            eprintln!("BLOCKED: 当前环境无法创建链接，跳过链接逃逸用例");
            let _ = fs::remove_dir_all(&documents);
            let _ = fs::remove_dir_all(&outside);
            return;
        }
        assert!(create_project_workspace_in(&documents, "proj").is_err());
        assert!(!outside.join("proj").exists());
        let _ = fs::remove_dir_all(&documents);
        let _ = fs::remove_dir_all(&outside);
    }

    #[cfg(windows)]
    fn link_base_to(link: &std::path::Path, target: &std::path::Path) -> bool {
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    #[cfg(unix)]
    fn link_base_to(link: &std::path::Path, target: &std::path::Path) -> bool {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

fn model_directory_endpoint(
    provider_id: &str,
    api_key: &str,
    base_url: Option<&str>,
) -> Result<String, String> {
    model_directory_endpoint_with_transport(provider_id, api_key, base_url, None)
}

fn model_directory_endpoint_with_transport(
    provider_id: &str, api_key: &str, base_url: Option<&str>, insecure_http_origin: Option<&str>,
) -> Result<String, String> {
    if let Some(url) = base_url.filter(|value| !value.trim().is_empty()) {
        let url = url.trim();
        if !is_model_transport_allowed(url, insecure_http_origin) {
            return Err(
                "请使用 HTTP / HTTPS 地址；远程 HTTP 需要确认明文传输".to_string(),
            );
        }
        let base = url.trim_end_matches('/');
        if base.ends_with("/apps/anthropic") || base.ends_with("/apps/anthropic/v1") {
            return Err("百炼 Anthropic 兼容接口不提供模型目录，请使用 OpenAI 兼容地址或手动添加模型".to_string());
        }
        return Ok(format!("{base}/models"));
    }
    let normalized_key = api_key.trim().to_ascii_lowercase();
    if provider_id == "qwen" && normalized_key.starts_with("sk-ws-") {
        return Err("请填写与 API Key 配套的业务空间 Base URL，不能根据前缀推断套餐地址".to_string());
    }
    if normalized_key.starts_with("sk-sp-") {
        if provider_id != "qwen" {
            return Err("百炼密钥需要配置配套的 Base URL".to_string());
        }
        return Ok("https://coding.dashscope.aliyuncs.com/v1/models".to_string());
    }
    match provider_id {
        "anthropic" => Ok("https://api.anthropic.com/v1/models".to_string()),
        "openai" => Ok("https://api.openai.com/v1/models".to_string()),
        "deepseek" => Ok("https://api.deepseek.com/models".to_string()),
        "kimi" => Ok("https://api.moonshot.cn/v1/models".to_string()),
        "qwen" => Ok("https://dashscope.aliyuncs.com/compatible-mode/v1/models".to_string()),
        "zhipu" => Ok("https://open.bigmodel.cn/api/paas/v4/models".to_string()),
        "openrouter" => Ok("https://openrouter.ai/api/v1/models".to_string()),
        _ => Err("该厂商没有内置模型目录地址，请填写 Base URL".to_string()),
    }
}

#[tauri::command]
pub async fn discover_models(
    provider_id: String,
    api_key: String,
    base_url: Option<String>,
    headers: Option<Vec<String>>,
    insecure_http_origin: Option<String>,
) -> Result<Vec<String>, String> {
    Ok(discover_model_catalog(provider_id, api_key, base_url, headers, insecure_http_origin).await?
        .into_iter().map(|entry| entry.id).collect())
}

#[tauri::command]
pub async fn discover_model_catalog(
    provider_id: String,
    api_key: String,
    base_url: Option<String>,
    headers: Option<Vec<String>>,
    insecure_http_origin: Option<String>,
) -> Result<Vec<crate::model_catalog::ModelCatalogEntry>, String> {
    let api_key = api_key.trim();
    let endpoint = model_directory_endpoint_with_transport(
        &provider_id, api_key, base_url.as_deref(), insecure_http_origin.as_deref(),
    )?;
    crate::model_catalog_transport::validate_catalog_auth(&provider_id, api_key, &endpoint)?;
    crate::model_catalog_transport::fetch_model_catalog(
        &provider_id, api_key, &endpoint, headers.as_deref().unwrap_or_default(),
    ).await
}

fn is_safe_model_base_url(value: &str) -> bool {
    is_model_transport_allowed(value, None)
}

fn is_model_transport_allowed(value: &str, insecure_http_origin: Option<&str>) -> bool {
    let Ok(url) = url::Url::parse(value.trim()) else { return false; };
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    if url.scheme() == "https" { return url.host_str().is_some(); }
    if url.scheme() != "http" { return false; }
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]" | "::1"))
        || insecure_http_origin == Some(url.origin().ascii_serialization().as_str())
}
