use crate::runtime_manifest::{self, RuntimeManifest};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static RUNTIME: OnceLock<PortableRuntime> = OnceLock::new();

fn io_error(error: std::io::Error) -> String { error.to_string() }

pub struct PortableRuntime {
    root: PathBuf,
    system_webview: bool,
    _handles: Vec<File>,
}

fn ordinary(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 { return false; }
    }
    !metadata.file_type().is_symlink() && (metadata.is_file() || metadata.is_dir())
}

fn locked(path: &Path, directory: bool) -> Result<File, String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| format!("无法读取便携文件：{error}"))?;
    if !ordinary(&metadata) || metadata.is_dir() != directory { return Err("便携运行时含链接或类型不符的路径".into()); }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(if directory { 3 } else { 1 }).custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
    }
    let file = options.open(path).map_err(|error| format!("无法锁定便携运行时：{error}"))?;
    let opened = file.metadata().map_err(io_error)?;
    if !ordinary(&opened) || opened.is_dir() != directory { return Err("便携运行时路径在读取时已变化".into()); }
    Ok(file)
}

fn digest(file: &mut File) -> Result<String, String> {
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let count = file.read(&mut buffer).map_err(io_error)?;
        if count == 0 { break; }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn x64_executable(file: &mut File) -> Result<(), String> {
    file.seek(SeekFrom::Start(0)).map_err(io_error)?;
    let mut header = [0u8; 64];
    file.read_exact(&mut header).map_err(|_| "运行工具不是有效的 Windows EXE")?;
    if &header[..2] != b"MZ" { return Err("运行工具缺少 Windows EXE 标识".into()); }
    let offset = u32::from_le_bytes(header[60..64].try_into().unwrap()) as u64;
    if offset > 1_000_000 { return Err("运行工具 PE 偏移无效".into()); }
    file.seek(SeekFrom::Start(offset)).map_err(io_error)?;
    let mut pe = [0u8; 6];
    file.read_exact(&mut pe).map_err(|_| "运行工具 PE 信息不完整")?;
    if pe != [b'P', b'E', 0, 0, 0x64, 0x86] { return Err("运行工具并非 Windows x64".into()); }
    Ok(())
}

fn collect(root: &Path, relative: &str, files: &mut HashSet<String>, handles: &mut Vec<File>) -> Result<(), String> {
    let path = root.join(relative);
    handles.push(locked(&path, true)?);
    for entry in fs::read_dir(&path).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let name = entry.file_name().into_string().map_err(|_| "便携文件名无法完整表示")?;
        let child = format!("{relative}/{name}");
        if !runtime_manifest::valid_path(&child) { return Err("便携目录含不安全路径".into()); }
        let metadata = fs::symlink_metadata(entry.path()).map_err(io_error)?;
        if !ordinary(&metadata) { return Err("便携目录含链接或特殊文件".into()); }
        if metadata.is_dir() { collect(root, &child, files, handles)?; }
        else if !files.insert(child) || files.len() > runtime_manifest::MAX_RUNTIME_FILES { return Err("便携目录文件数量或身份无效".into()); }
    }
    Ok(())
}

pub fn verify(root: &Path, expected: &str) -> Result<PortableRuntime, String> {
    if !root.is_absolute() || !runtime_manifest::valid_hash(expected) { return Err("便携构建没有有效的运行时信任锚".into()); }
    #[cfg(windows)]
    if root.components().any(|component| matches!(component, std::path::Component::Prefix(prefix)
        if !matches!(prefix.kind(), std::path::Prefix::Disk(..) | std::path::Prefix::VerbatimDisk(..)))
        || matches!(component, std::path::Component::ParentDir | std::path::Component::CurDir)) {
        return Err("完整便携包必须位于本地磁盘，不支持网络或设备路径".into());
    }
    let mut handles = Vec::new();
    for ancestor in root.ancestors() { handles.push(locked(ancestor, true)?); }
    let mut manifest_file = locked(&root.join("portable-runtime.json"), false)?;
    if manifest_file.metadata().map_err(io_error)?.len() > runtime_manifest::MAX_MANIFEST_BYTES { return Err("便携清单体积无效".into()); }
    if digest(&mut manifest_file)? != expected { return Err("便携运行时清单与当前主程序不匹配".into()); }
    manifest_file.seek(SeekFrom::Start(0)).map_err(io_error)?;
    let manifest: RuntimeManifest = serde_json::from_reader(&mut manifest_file).map_err(|_| "便携运行时清单无法解析")?;
    runtime_manifest::validate(&manifest)?;
    handles.push(manifest_file);
    let mut actual = HashSet::new();
    collect(root, "runtimes", &mut actual, &mut handles)?;
    let expected_paths: HashSet<_> = manifest.files.iter().map(|file| file.path.clone()).collect();
    if actual != expected_paths { return Err("便携运行时存在缺失或额外文件".into()); }
    for entry in manifest.files {
        let mut file = locked(&root.join(&entry.path), false)?;
        if file.metadata().map_err(io_error)?.len() != entry.bytes || digest(&mut file)? != entry.sha256 {
            return Err(format!("便携运行时文件校验失败：{}", entry.path));
        }
        if matches!(entry.path.as_str(), "runtimes/node/node.exe" | "runtimes/webview2/msedgewebview2.exe") { x64_executable(&mut file)?; }
        handles.push(file);
    }
    Ok(PortableRuntime { root: root.to_path_buf(), system_webview: manifest.schema_version == 2, _handles: handles })
}

impl PortableRuntime {
    pub fn invocation(&self, program: &OsStr, args: &[String]) -> Option<(PathBuf, Vec<String>)> {
        let name = program.to_str()?.to_ascii_lowercase();
        let (entry, prefix): (&str, &[&str]) = match name.as_str() {
            "node" | "node.exe" => ("node/node.exe", &[]),
            "npm" | "npm.cmd" => ("node/node.exe", &["runtimes/node/node_modules/npm/bin/npm-cli.js"]),
            "npx" | "npx.cmd" => ("node/node.exe", &["runtimes/node/node_modules/npm/bin/npx-cli.js"]),
            _ => return None,
        };
        let mut resolved: Vec<_> = prefix.iter().map(|path| self.root.join(path).to_string_lossy().into_owned()).collect();
        resolved.extend_from_slice(args);
        Some((self.root.join("runtimes").join(entry), resolved))
    }
    pub fn environment(&self, existing_path: Option<&OsStr>) -> Result<Vec<(&'static str, OsString)>, String> {
        let mut paths = vec![self.root.join("runtimes/node")];
        if let Some(existing) = existing_path { paths.extend(std::env::split_paths(existing)); }
        let path = std::env::join_paths(paths).map_err(|_| "便携运行工具 PATH 无法完整表示")?;
        let mut environment = vec![("PATH", path)];
        if self.system_webview { environment.push(("WEBVIEW2_RELEASE_CHANNELS", "0".into())); }
        else { environment.push(("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", self.root.join("runtimes/webview2").into_os_string())); }
        Ok(environment)
    }
}

pub fn invocation(program: &OsStr, args: &[String]) -> Option<(PathBuf, Vec<String>)> { RUNTIME.get()?.invocation(program, args) }

pub fn initialize() -> Result<(), String> {
    let Some(expected) = option_env!("CODEGHOST_RUNTIME_MANIFEST_SHA256") else { return Ok(()); };
    if !cfg!(all(windows, target_arch = "x86_64")) { return Err("免安装包仅支持 Windows 10 / Windows 11 x64".into()); }
    crate::windows_portable::check_windows()?;
    let executable = std::env::current_exe().map_err(io_error)?;
    let root = executable.parent().ok_or("无法定位主程序目录")?;
    let runtime = verify(root, expected)?;
    if !runtime.system_webview { grant_webview_access(&root.join("runtimes/webview2"))?; }
    let environment = runtime.environment(std::env::var_os("PATH").as_deref())?;
    for name in inherited_overrides(std::env::vars_os().map(|(name, _)| name)) { std::env::remove_var(name); }
    for (name, value) in environment { std::env::set_var(name, value); }
    RUNTIME.set(runtime).map_err(|_| "便携运行时不能重复初始化".into())
}

fn inherited_overrides(names: impl Iterator<Item = OsString>) -> Vec<OsString> {
    names.filter(|name| name.to_str().is_some_and(|value| {
        let upper = value.to_ascii_uppercase();
        upper.starts_with("WEBVIEW2_") || matches!(upper.as_str(), "NODE_OPTIONS" | "NODE_PATH")
    })).collect()
}

pub fn prepare_desktop(version_provider: impl FnOnce() -> Result<String, String>) -> Result<Option<String>, String> {
    if !RUNTIME.get().is_some_and(|runtime| runtime.system_webview) { return Ok(None); }
    crate::windows_portable::check_system_webview(version_provider).map(Some)
}

#[cfg(windows)]
fn grant_webview_access(path: &Path) -> Result<(), String> {
    let _directory = locked(path, true)?;
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = [0u16; 32768];
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if length == 0 || length >= buffer.len() { return Err("无法定位 Windows 系统工具".into()); }
    let system = PathBuf::from(String::from_utf16_lossy(&buffer[..length]));
    let mut command = std::process::Command::new(system.join("icacls.exe"));
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000);
    let output = command.arg(path).args(["/grant", "*S-1-15-2-1:(OI)(CI)(RX)", "/grant", "*S-1-15-2-2:(OI)(CI)(RX)", "/T", "/Q"])
        .stdin(std::process::Stdio::null()).output().map_err(|_| "无法准备 WebView2 读取权限")?;
    if !output.status.success() { return Err("WebView2 无法获得读取权限；请将完整下载包解压到本人可写的本地目录".into()); }
    Ok(())
}

#[cfg(not(windows))]
fn grant_webview_access(_path: &Path) -> Result<(), String> { Err("WebView2 仅支持 Windows".into()) }

pub fn descriptor() -> serde_json::Value {
    let portable = option_env!("CODEGHOST_RUNTIME_MANIFEST_SHA256").is_some();
    let system = option_env!("CODEGHOST_RUNTIME_PROFILE") == Some("windows-system");
    let platform = match std::env::consts::OS {
        "windows" => "windows-x64".to_string(),
        "macos" => format!("macos-{}", std::env::consts::ARCH),
        other => format!("{other}-{}", std::env::consts::ARCH),
    };
    serde_json::json!({"schemaVersion":1,"platform":platform,"portable":portable,"complete":portable && !system,
        "webviewMode":if cfg!(target_os = "macos") { "system-wkwebview" } else if system { "system-evergreen" } else if portable { "bundled-fixed" } else { "development" },
        "supportedWindows":if cfg!(windows) { vec!["10","11"] } else { Vec::<&str>::new() },
        "nativeCliRuntime":cfg!(feature = "native-cli-runtime"),
        "manifestSha256":option_env!("CODEGHOST_RUNTIME_MANIFEST_SHA256"),"releaseAccepted":false})
}

pub fn report_failure(error: &str, graphical: bool) {
    let text = format!("CodeGhost 启动检查未通过：{error}。免安装包必须完整解压，不要单独移动 EXE。本程序不会自动下载或安装组件。");
    eprintln!("{text}");
    #[cfg(windows)]
    if graphical {
        #[link(name = "user32")]
        extern "system" { fn MessageBoxW(window: *mut std::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32; }
        let message: Vec<_> = text.encode_utf16().chain(Some(0)).collect();
        let caption: Vec<_> = "CodeGhost 启动检查".encode_utf16().chain(Some(0)).collect();
        unsafe { MessageBoxW(std::ptr::null_mut(), message.as_ptr(), caption.as_ptr(), 0x10); }
    }
    #[cfg(not(windows))] let _ = graphical;
}

#[cfg(test)]
#[path = "portable_runtime_tests.rs"]
mod tests;
