use crate::{indexer::IndexState, read_lease::ReadLease, task_safety, workspace::WorkspaceState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::VecDeque, fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, process::Stdio,
    sync::{Mutex, OnceLock}, time::{Duration, Instant}};

const MAX_HANDLES: usize = 2048;
const MAX_WORKSPACES: usize = 2;
pub(crate) mod cache_state;
static IDENTITIES: OnceLock<Mutex<VecDeque<Identity>>> = OnceLock::new();
static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct IdentityRequest {
    pub workspace_path: String,
    pub kind: String,
    pub repo_path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IdentityObservation {
    version: u8,
    workspace: String,
    fingerprint: Option<String>,
    mode: &'static str,
    enumerated: bool,
    handles: usize,
    dependency_commands: usize,
    lease_revision: u64,
    fallback_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    index: Option<serde_json::Value>,
}

struct Identity {
    root: PathBuf,
    root_identity: String,
    kind: String,
    environment: String,
    anchors: Vec<(PathBuf, String)>,
    leases: Vec<ReadLease>,
    watched_paths: Vec<PathBuf>,
    missing: Vec<MissingDependency>,
    token: u64,
    lease_revision: u64,
    at: Instant,
}

struct MissingDependency {
    path: PathBuf,
    parent: PathBuf,
    parent_identity: String,
    lease: ReadLease,
}

impl MissingDependency {
    fn capture(path: &Path) -> Result<Self, String> {
        let mut parent = path.parent().ok_or("外部只读配置路径无父目录")?;
        while !parent.exists() { parent = parent.parent().ok_or("无法定位只读配置目录")?; }
        let parent_identity = task_safety::root_identity(parent)?;
        let lease = ReadLease::acquire(parent)?;
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err("外部配置路径已变化，使用实时查询".into()),
        }
        if !lease.valid() || task_safety::root_identity(parent)? != parent_identity {
            return Err("外部配置目录在核对期间已变化".into());
        }
        Ok(Self { path: path.to_path_buf(), parent: parent.to_path_buf(), parent_identity, lease })
    }

    fn valid(&self) -> bool {
        self.lease.valid() && task_safety::root_identity(&self.parent).as_ref() == Ok(&self.parent_identity)
    }
}

fn environment() -> String {
    let values: Vec<_> = ["PATH", "HOME", "USERPROFILE", "XDG_CONFIG_HOME", "PROGRAMDATA", "SYSTEMROOT"]
        .into_iter().map(|key| (key, std::env::var_os(key))).collect();
    format!("{:?}", values)
}

fn dependency_identity(path: &Path) -> Result<String, String> {
    if fs::symlink_metadata(path).map_err(cache_state::io_error)?.is_dir() {
        return task_safety::root_identity(path);
    }
    task_safety::root_identity(path.parent().ok_or("外部依赖没有父目录")?)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000);
    }
    let file = options.open(path).map_err(cache_state::io_error)?;
    let metadata = file.metadata().map_err(cache_state::io_error)?;
    if crate::source_files::is_link(&metadata) || !metadata.is_file() { return Err("外部依赖不是普通只读文件".into()); }
    Ok(format!("{}|{}", path.display(), crate::refactor_fs::identity(&file)?.0))
}

impl Identity {
    fn base_valid(&self) -> bool {
        self.at.elapsed() < Duration::from_secs(300) && self.environment == environment()
            && self.anchors.iter().all(|(path, identity)| dependency_identity(path).as_ref() == Ok(identity))
            && self.leases.iter().all(ReadLease::valid)
    }

    fn valid(&self) -> bool {
        self.base_valid() && self.missing.iter().all(MissingDependency::valid)
    }

    fn refresh(&mut self) -> bool {
        if !self.base_valid() { return false; }
        for dependency in &mut self.missing {
            if dependency.valid() { continue; }
            let Ok(current) = MissingDependency::capture(&dependency.path) else { return false; };
            *dependency = current;
            self.lease_revision = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        self.valid()
    }

    fn add(&mut self, path: &Path) -> Result<(), String> {
        if self.leases.len() + self.missing.len() >= MAX_HANDLES { return Err("项目超过2048个变化句柄上限，使用实时查询".into()); }
        self.leases.push(ReadLease::acquire(path)?);
        self.watched_paths.push(path.to_path_buf());
        Ok(())
    }

    fn external(&mut self, path: &Path) -> Result<(), String> {
        if path.exists() {
            self.add(path)?;
            self.anchors.push((path.to_path_buf(), dependency_identity(path)?));
        } else {
            if self.leases.len() + self.missing.len() >= MAX_HANDLES { return Err("外部配置变化句柄达到上限".into()); }
            self.missing.push(MissingDependency::capture(path)?);
        }
        Ok(())
    }
}

fn git_output(repo: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut output = tempfile::tempfile().map_err(|_| "无法准备有界依赖探针")?;
    let mut child = crate::git_tools::readonly_git_command(repo).args(args).stdin(Stdio::null()).stderr(Stdio::null())
        .stdout(Stdio::from(output.try_clone().map_err(|_| "无法准备依赖探针输出")?)).spawn()
        .map_err(|_| "无法核对 Git 的外部依赖，使用实时查询")?;
    let observed = (|| {
    let deadline = Instant::now() + Duration::from_secs(2);
    let status = loop {
        let size = match output.metadata() {
            Ok(metadata) => metadata.len(),
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("依赖探针不可读".into()); }
        };
        if Instant::now() >= deadline || size > 131072 {
            let _ = child.kill(); let _ = child.wait();
            return Err("Git 依赖探针超时或超限，使用实时查询".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("无法等待依赖探针".into()); }
        }
    };
    if !status.success() {
        return Err("Git 依赖探测失败或版本不支持，使用实时查询".into());
    }
    output.seek(SeekFrom::Start(0)).map_err(|_| "依赖探针无法回读")?;
    let mut bytes = Vec::new();
    output.take(131073).read_to_end(&mut bytes).map_err(|_| "依赖探针无法回读")?;
    if bytes.len() > 131072 { return Err("Git 依赖探针超限".into()); }
    Ok(bytes)
    })();
    if observed.is_err() { let _ = child.kill(); let _ = child.wait(); }
    observed
}

fn git_paths(repo: &Path, variable: &str) -> Result<Vec<PathBuf>, String> {
    let text = String::from_utf8(git_output(repo, &["var", variable])?).map_err(|_| "Git 依赖路径无法完整表示")?;
    text.lines().filter(|line| !line.is_empty()).map(|line| {
        let path = PathBuf::from(line);
        if !path.is_absolute() || line.chars().any(char::is_control) { return Err("Git 依赖路径不明确，使用实时查询".into()); }
        Ok(path)
    }).collect()
}

fn attributes(path: &Path) -> Result<(), String> {
    if !path.exists() { return Ok(()); }
    let mut bytes = Vec::new();
    fs::File::open(path).map_err(|_| "无法核对属性依赖")?.take(65537).read_to_end(&mut bytes)
        .map_err(|_| "无法核对属性依赖")?;
    if bytes.len() > 65536 || bytes.windows(6).any(|bytes| bytes == b"filter") {
        return Err("属性可能启用外部内容过滤或超限，使用实时查询".into());
    }
    Ok(())
}

fn dependencies(identity: &mut Identity, commands: &mut usize) -> Result<(), String> {
    let mut paths = Vec::new();
    for variable in ["GIT_CONFIG_SYSTEM", "GIT_CONFIG_GLOBAL", "GIT_ATTR_SYSTEM", "GIT_ATTR_GLOBAL"] {
        *commands += 1;
        paths.extend(git_paths(&identity.root, variable)?);
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).ok_or("无法确定全局忽略文件路径")?;
    let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(home).join(".config"));
    paths.push(config.join("git/ignore"));
    let executable = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .map(|directory| directory.join(if cfg!(windows) { "git.exe" } else { "git" }))
        .find(|path| path.is_file()).ok_or("无法核对 Git 可执行文件身份")?;
    paths.push(executable);
    *commands += 1;
    let output = git_output(&identity.root, &["config", "--null", "--show-origin", "--name-only", "--no-includes", "--list"])?;
    let fields: Vec<_> = output.split(|byte| *byte == 0).filter(|field| !field.is_empty()).collect();
    if fields.len() % 2 != 0 { return Err("Git 配置来源协议不完整，使用实时查询".into()); }
    for pair in fields.chunks(2) {
        let origin = std::str::from_utf8(pair[0]).map_err(|_| "Git 配置来源无法表示")?;
        let key = std::str::from_utf8(pair[1]).map_err(|_| "Git 配置名称无法表示")?.to_ascii_lowercase();
        if key.starts_with("include") || matches!(key.as_str(),
            "core.excludesfile" | "core.attributesfile" | "core.worktree" | "extensions.worktreeconfig") {
            return Err("Git 有外部过滤、包含或路径依赖，使用实时查询".into());
        }
        if let Some(origin) = origin.strip_prefix("file:") {
            let path = PathBuf::from(origin);
            let path = if path.is_absolute() { path } else { identity.root.join(path) };
            if !path.starts_with(&identity.root) && !paths.iter().any(|guarded| guarded == &path) {
                return Err("Git 配置来源不在已保护路径中，使用实时查询".into());
            }
        } else if !origin.starts_with("command line:") { return Err("Git 配置来源不明确，使用实时查询".into()); }
    }
    for path in &paths { identity.external(path)?; if path.file_name().is_some_and(|name| name == "attributes" || name == "gitattributes") { attributes(path)?; } }
    if identity.kind == "index" {
        let root = identity.root.clone();
        let mut ancestor = root.parent();
        while let Some(parent) = ancestor {
            for file in [".gitignore", ".ignore"] { identity.external(&parent.join(file))?; }
            ancestor = parent.parent();
        }
    }
    Ok(())
}

fn build(root: PathBuf, root_identity: String, kind: String, commands: &mut usize) -> Result<Identity, String> {
    let mut identity = Identity { root: root.clone(), root_identity, kind: kind.clone(), environment: environment(),
        anchors: Vec::new(), leases: Vec::new(), watched_paths: Vec::new(), missing: Vec::new(), token: SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed), lease_revision: 0, at: Instant::now() };
    dependencies(&mut identity, commands)?;
    let mut pending = vec![root.clone()];
    while let Some(path) = pending.pop() {
        if kind == "index" && path != root && crate::source_files::ignored_path(&path, &root)
            && !path.strip_prefix(&root).ok().is_some_and(|relative| relative.starts_with(".git")) { continue; }
        let metadata = fs::symlink_metadata(&path).map_err(|_| "项目在建立身份期间已变化")?;
        if crate::source_files::is_link(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
            return Err("项目包含链接或非常规路径，使用实时查询".into());
        }
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("");
        if name == "alternates" && metadata.len() > 0 || name == "commondir" || name == ".git" && metadata.is_file() {
            return Err("工作树或外部对象库不使用执行缓存".into());
        }
        identity.add(&path)?;
        if name == ".gitattributes" || name == "attributes" { attributes(&path)?; }
        if metadata.is_dir() {
            for entry in fs::read_dir(&path).map_err(|_| "项目遍历失败，使用实时查询")? {
                if pending.len() + identity.leases.len() + identity.missing.len() >= MAX_HANDLES { return Err("项目超过2048个变化句柄上限，使用实时查询".into()); }
                pending.push(entry.map_err(|_| "项目遍历失败，使用实时查询")?.path());
            }
        }
    }
    if !identity.refresh() {
        let broken: Vec<_> = identity.leases.iter().zip(&identity.watched_paths).filter(|(lease, _)| !lease.valid())
            .take(4).map(|(_, path)| path.strip_prefix(&identity.root).map(|path| path.display().to_string())
                .unwrap_or_else(|_| "外部依赖".into())).collect();
        return Err(format!("项目在建立身份期间已变化，使用实时查询；失效观察 {:?}", broken));
    }
    Ok(identity)
}

pub(crate) fn capture(workspace: &WorkspaceState, index: &IndexState, request: IdentityRequest) -> Result<IdentityObservation, String> {
    capture_with_cache(workspace, index, request, IDENTITIES.get_or_init(Default::default))
}

fn capture_with_cache(workspace: &WorkspaceState, index: &IndexState, request: IdentityRequest,
    cache: &Mutex<VecDeque<Identity>>) -> Result<IdentityObservation, String> {
    if !matches!(request.kind.as_str(), "git" | "index") { return Err("未知执行缓存身份种类".into()); }
    let workspace_root = task_safety::authorized(workspace, &request.workspace_path)?;
    let root = if request.kind == "git" {
        workspace.resolve_existing_for(Some(&request.workspace_path), request.repo_path.as_deref().unwrap_or("."))?
    } else {
        if request.repo_path.is_some() { return Err("索引身份不接受仓库参数".into()); }
        workspace_root.clone()
    };
    if !root.is_dir() { return Err("缓存目标不是目录".into()); }
    let root_identity = task_safety::root_identity(&root)?;
    let workspace_identity = task_safety::root_identity(&workspace_root)?;
    if request.kind == "git" && !fs::symlink_metadata(root.join(".git")).is_ok_and(|metadata| metadata.is_dir()) {
        return Ok(IdentityObservation { version: 1, workspace: workspace_identity, fingerprint: None,
            mode: "live", enumerated: false, handles: 0, dependency_commands: 0, lease_revision: 0,
            fallback_reason: Some("Git 路径不是独立仓库根，祖先仓库或外置元数据使用实时查询".into()), index: None });
    }
    let mut observations = cache_state::lock(cache);
    let mut enumerated = false;
    observations.retain_mut(|identity| {
        let revision = identity.lease_revision;
        let valid = identity.refresh();
        if valid && identity.root == root && identity.kind == request.kind && revision != identity.lease_revision { enumerated = true; }
        valid
    });
    let mut dependency_commands = 0;
    if !observations.iter().any(|entry| entry.root == root && entry.root_identity == root_identity && entry.kind == request.kind) {
        enumerated = true;
        let mut built = build(root.clone(), root_identity.clone(), request.kind.clone(), &mut dependency_commands);
        if built.as_ref().err().is_some_and(|reason| reason.starts_with("项目在建立身份期间已变化")) {
            built = build(root.clone(), root_identity.clone(), request.kind.clone(), &mut dependency_commands);
        }
        match built {
            Ok(identity) => {
                while observations.len() >= MAX_WORKSPACES || observations.iter().map(|entry| entry.leases.len() + entry.missing.len()).sum::<usize>()
                    + identity.leases.len() + identity.missing.len() > MAX_HANDLES { observations.pop_front(); }
                observations.push_back(identity);
            }
            Err(reason) => return Ok(IdentityObservation { version: 1, workspace: workspace_identity, fingerprint: None,
                mode: "live", enumerated, handles: 0, dependency_commands, lease_revision: 0, fallback_reason: Some(reason), index: None }),
        }
    }
    let identity = observations.iter().find(|entry| entry.root == root && entry.kind == request.kind).ok_or("缓存身份不存在")?;
    let index_status = if request.kind == "index" {
        Some(index.with_index(&root, enumerated, |index| {
            if !index.query_cache_is_current() { return Err("索引监听或覆盖不完整，执行实时查询".into()); }
            serde_json::to_value(index.status()).map_err(cache_state::json_error)
        })?)
    } else { None };
    if task_safety::authorized(workspace, &request.workspace_path)? != workspace_root
        || task_safety::root_identity(&root)? != root_identity || !identity.valid() {
        return Ok(IdentityObservation { version: 1, workspace: workspace_identity, fingerprint: None,
            mode: "live", enumerated, handles: identity.leases.len() + identity.missing.len(), dependency_commands, lease_revision: identity.lease_revision, fallback_reason: Some("身份核对期间发生变化，使用实时查询".into()), index: None });
    }
    let mut stable_index = index_status.clone();
    if let Some(status) = stable_index.as_mut().and_then(serde_json::Value::as_object_mut) {
        status.remove("last_updated_ms"); status.remove("changed_files");
        // 只读查询会更新统计，不改变索引内容或版本。
        status.remove("symbol_query_cache_hits");
        status.remove("symbol_query_cache_misses");
    }
    let fingerprint = format!("{:x}", Sha256::digest(serde_json::to_vec(&(identity.token, &root_identity, stable_index)).map_err(cache_state::json_error)?));
    Ok(IdentityObservation { version: 1, workspace: workspace_identity, fingerprint: Some(fingerprint),
        mode: "lease", enumerated, handles: identity.leases.len() + identity.missing.len(), dependency_commands, lease_revision: identity.lease_revision, fallback_reason: None, index: index_status })
}

#[tauri::command]
pub(crate) fn capture_tool_identity(workspace: tauri::State<'_, WorkspaceState>, index: tauri::State<'_, IndexState>,
    request: IdentityRequest) -> Result<IdentityObservation, String> {
    capture(&workspace, &index, request)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "tool_identity/recovery_tests.rs"]
mod recovery_tests;
