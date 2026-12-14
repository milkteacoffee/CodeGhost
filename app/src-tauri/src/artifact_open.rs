//! Explicit, workspace-bound artifact actions. No app discovery, shell command
//! strings, file-content reads, or automatic execution of source/scripts.
use crate::workspace::WorkspaceState;
use std::path::{Path, PathBuf};
use tauri::State;

const INVALID_FILE: &str = "只能操作本轮已授权工作区内现有的普通文件";
const SENSITIVE_FILE: &str = "敏感配置或凭据文件不能从成果卡片交给外部应用";
const CHOOSE_APPLICATION: &str = "此文件需要由用户选择应用查看，不能直接运行";
const EXECUTABLE_FILE: &str = "成果卡片不会运行程序、安装包或快捷方式，请在文件夹中定位文件";
const NATIVE_FAILED: &str = "Windows 未能完成文件操作，请检查文件和应用后重试";

#[derive(Clone, Copy)]
enum Action {
    Default,
    OpenWith,
    Reveal,
}

fn validate_local_path(input: &str) -> Result<(), String> {
    if input.is_empty() || input != input.trim() || input.chars().any(char::is_control) {
        return Err(INVALID_FILE.into());
    }
    let slashed = input.replace('\\', "/");
    // Accept the canonical local-disk representation returned by WorkspaceState,
    // but never UNC, device namespaces, URLs, drive-relative paths or ADS.
    let value = slashed.strip_prefix("//?/").unwrap_or(&slashed);
    let bytes = value.as_bytes();
    let disk_absolute =
        bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/';
    if slashed.starts_with("//") && !(slashed.starts_with("//?/") && disk_absolute) {
        return Err(INVALID_FILE.into());
    }
    let tail = if disk_absolute { &value[3..] } else { value };
    if tail.chars().any(|c| ":*?\"<>|".contains(c)) {
        return Err(INVALID_FILE.into());
    }
    for part in tail.split('/') {
        let lower = part.to_ascii_lowercase();
        let stem = lower.split('.').next().unwrap_or("");
        if part == ".."
            || (part != "." && part.ends_with(['.', ' ']))
            || matches!(stem, "con" | "prn" | "aux" | "nul")
            || (stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.as_bytes()[3].is_ascii_digit())
        {
            return Err(INVALID_FILE.into());
        }
    }
    Ok(())
}

/// Mirror portable-security.mjs's filename guard, including its example .env
/// exception, and prevent handing credential-store configurations to other apps.
fn sensitive_path(path: &str) -> bool {
    let slashed = path.replace('\\', "/").to_ascii_lowercase();
    let parts: Vec<_> = slashed.split('/').collect();
    parts.iter().enumerate().any(|(index, part)| {
        let example_env = matches!(*part, ".env.example" | ".env.sample" | ".env.template");
        if (*part == ".env" || part.starts_with(".env.")) && !example_env {
            return true;
        }
        let (stem, extension) = part.rsplit_once('.').unwrap_or((part, ""));
        if matches!(stem, "credential" | "credentials")
            && matches!(extension, "json" | "yaml" | "yml" | "toml" | "txt")
            || matches!(stem, "secret" | "secrets")
                && matches!(extension, "json" | "yaml" | "yml" | "toml")
            || !stem.is_empty() && matches!(extension, "pem" | "p12" | "pfx" | "key")
        {
            return true;
        }
        matches!(
            *part,
            ".ssh"
                | ".aws"
                | ".azure"
                | ".gnupg"
                | ".kube"
                | ".npmrc"
                | ".pypirc"
                | ".netrc"
                | ".git-credentials"
                | "credentials"
                | "secrets.json"
                | "auth.json"
                | "tokens.json"
        ) || matches!(
            *part,
            "config" | "config.json" | "application_default_credentials.json" | "access_tokens.db"
        ) && index > 0
            && matches!(parts[index - 1], ".git" | ".docker" | "gcloud")
    })
}

fn resolve_artifact(
    workspace: &WorkspaceState,
    workspace_path: &str,
    input: &str,
) -> Result<PathBuf, String> {
    validate_local_path(workspace_path)?;
    validate_local_path(input)?;
    if !Path::new(workspace_path).is_absolute() {
        return Err(INVALID_FILE.into());
    }
    if sensitive_path(input) {
        return Err(SENSITIVE_FILE.into());
    }
    // Some(explicit workspace) is required: never fall back to the current tab.
    let path = workspace
        .resolve_existing_for(Some(workspace_path), input)
        .map_err(|_| INVALID_FILE.to_string())?;
    validate_local_path(&path.to_string_lossy())?;
    if sensitive_path(&path.to_string_lossy()) {
        return Err(SENSITIVE_FILE.into());
    }
    if !std::fs::metadata(&path)
        .map_err(|_| INVALID_FILE.to_string())?
        .is_file()
    {
        return Err(INVALID_FILE.into());
    }
    Ok(path)
}

fn validate_action(path: &Path, action: Action) -> Result<(), String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(action, Action::Reveal) {
        return Ok(());
    }
    if matches!(
        extension.as_str(),
        "exe"
            | "com"
            | "scr"
            | "cpl"
            | "dll"
            | "sys"
            | "msi"
            | "msp"
            | "mst"
            | "msix"
            | "msixbundle"
            | "appx"
            | "appxbundle"
            | "application"
            | "appref-ms"
            | "lnk"
            | "url"
            | "website"
            | "jar"
            | "class"
    ) {
        return Err(EXECUTABLE_FILE.into());
    }
    // Open With only executes after a deliberate choice in the Windows dialog.
    if matches!(action, Action::OpenWith) {
        return Ok(());
    }
    // Keep artifactOpen.ts in sync. In particular Java, JS, scripts, HTML and SVG
    // cannot use an association that might run code or active content directly.
    if matches!(
        extension.as_str(),
        "pdf"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "odt"
            | "ods"
            | "odp"
            | "rtf"
            | "txt"
            | "md"
            | "markdown"
            | "log"
            | "csv"
            | "tsv"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "bmp"
            | "ico"
            | "avif"
            | "heic"
            | "tif"
            | "tiff"
            | "mp3"
            | "wav"
            | "m4a"
            | "ogg"
            | "flac"
            | "aac"
            | "wma"
            | "mp4"
            | "webm"
            | "mov"
            | "mkv"
            | "avi"
            | "wmv"
    ) {
        Ok(())
    } else {
        Err(CHOOSE_APPLICATION.into())
    }
}

async fn act(
    workspace: &WorkspaceState,
    workspace_path: &str,
    input: &str,
    action: Action,
) -> Result<&'static str, String> {
    let path = resolve_artifact(workspace, workspace_path, input)?;
    validate_action(&path, action)?;
    #[cfg(windows)]
    {
        // A fresh STA thread owns each shell dialog. Waiting happens off Tauri's
        // UI thread; cancelling Open With is a normal outcome, not an error.
        tauri::async_runtime::spawn_blocking(move || {
            std::thread::spawn(move || windows::perform(&path, action))
                .join()
                .map_err(|_| NATIVE_FAILED.to_string())?
        })
        .await
        .map_err(|_| NATIVE_FAILED.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("当前文件应用操作仅支持 Windows".into())
    }
}

#[tauri::command]
pub async fn open_artifact_file(
    workspace: State<'_, WorkspaceState>,
    workspace_path: String,
    path: String,
) -> Result<&'static str, String> {
    act(&workspace, &workspace_path, &path, Action::Default).await
}

/// 文件浏览器完成目录授权后复用原生文档打开器，仍拒绝敏感文件和可执行格式。
pub(crate) async fn open_browser_document(path: PathBuf) -> Result<(), String> {
    validate_local_path(&path.to_string_lossy())?;
    if sensitive_path(&path.to_string_lossy()) { return Err(SENSITIVE_FILE.into()); }
    validate_action(&path, Action::Default)?;
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            std::thread::spawn(move || windows::perform(&path, Action::Default))
                .join().map_err(|_| NATIVE_FAILED.to_string())?
        }).await.map_err(|_| NATIVE_FAILED.to_string())??;
        Ok(())
    }
    #[cfg(not(windows))]
    { let _ = path; Err("当前文档应用操作仅支持Windows，请使用系统文件管理器打开".into()) }
}

fn web_file_target(workspace: &WorkspaceState, workspace_path: &str, input: &str) -> Result<String, String> {
    let path = resolve_artifact(workspace, workspace_path, input)?;
    if !matches!(path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase().as_str(), "html" | "htm") {
        return Err("仅支持在浏览器中打开项目内的 HTML 网页".into());
    }
    url::Url::from_file_path(path).map(|url| url.to_string()).map_err(|_| INVALID_FILE.into())
}

#[tauri::command]
pub async fn open_artifact_web(workspace: State<'_, WorkspaceState>, workspace_path: String, path: String, browser: String, browser_path: Option<String>) -> Result<(), String> {
    let target = web_file_target(&workspace, &workspace_path, &path)?;
    let root = workspace.root_for(Some(&workspace_path))?;
    #[cfg(windows)]
    return crate::browsers::open(&browser, &target, browser_path.as_deref(), &[root]);
    #[cfg(not(windows))]
    { let _ = (browser, target, browser_path, root); Err("当前网页浏览器操作仅支持 Windows".into()) }
}

#[tauri::command]
pub async fn open_artifact_with(
    workspace: State<'_, WorkspaceState>,
    workspace_path: String,
    path: String,
) -> Result<&'static str, String> {
    act(&workspace, &workspace_path, &path, Action::OpenWith).await
}

#[tauri::command]
pub async fn reveal_artifact_file(
    workspace: State<'_, WorkspaceState>,
    workspace_path: String,
    path: String,
) -> Result<&'static str, String> {
    act(&workspace, &workspace_path, &path, Action::Reveal).await
}

// Small, local Win32 ABI declarations avoid broadening windows-sys features or
// adding an app-launcher dependency. All pointers live through the synchronous
// API call; shell-owned PIDLs and this thread's COM apartment have RAII cleanup.
#[cfg(windows)]
mod windows {
    use super::{Action, Path, NATIVE_FAILED};
    use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr};

    #[repr(C)]
    struct OpenAsInfo {
        file: *const u16,
        class: *const u16,
        flags: u32,
    }

    #[repr(C)]
    struct ShellExecuteInfo {
        size: u32,
        mask: u32,
        window: *mut c_void,
        verb: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show: i32,
        instance: *mut c_void,
        id_list: *mut c_void,
        class: *const u16,
        class_key: *mut c_void,
        hot_key: u32,
        icon_or_monitor: *mut c_void,
        process: *mut c_void,
    }

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, flags: u32) -> i32;
        fn CoUninitialize();
        fn CoTaskMemFree(pointer: *mut c_void);
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteExW(info: *mut ShellExecuteInfo) -> i32;
        fn SHOpenWithDialog(window: *mut c_void, info: *const OpenAsInfo) -> i32;
        fn SHParseDisplayName(
            name: *const u16,
            context: *mut c_void,
            id_list: *mut *mut c_void,
            attributes: u32,
            attributes_out: *mut u32,
        ) -> i32;
        fn SHOpenFolderAndSelectItems(
            folder: *const c_void,
            count: u32,
            children: *const *const c_void,
            flags: u32,
        ) -> i32;
    }

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    struct ItemIdList(*mut c_void);
    impl Drop for ItemIdList {
        fn drop(&mut self) {
            unsafe { CoTaskMemFree(self.0) };
        }
    }

    pub(super) fn perform(path: &Path, action: Action) -> Result<&'static str, String> {
        // COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE.
        if unsafe { CoInitializeEx(ptr::null_mut(), 0x2 | 0x4) } < 0 {
            return Err(NATIVE_FAILED.into());
        }
        let _apartment = Apartment;
        let encoded: Vec<u16> = path.as_os_str().encode_wide().collect();
        // The shell expects an ordinary local-disk path. Boundary checks already
        // used the canonical path; remove only its verbatim-disk spelling.
        let shell_path = if encoded.starts_with(&[92, 92, 63, 92]) {
            &encoded[4..]
        } else {
            &encoded[..]
        };
        let wide: Vec<u16> = shell_path.iter().copied().chain([0]).collect();
        match action {
            Action::Default => {
                let verb: Vec<u16> = "open\0".encode_utf16().collect();
                let mut info: ShellExecuteInfo = unsafe { std::mem::zeroed() };
                info.size = std::mem::size_of::<ShellExecuteInfo>() as u32;
                // SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI. No parameters/command
                // string, no process handle, and no disabling zone checks.
                info.mask = 0x100 | 0x400;
                info.verb = verb.as_ptr();
                info.file = wide.as_ptr();
                info.show = 1; // SW_SHOWNORMAL
                if unsafe { ShellExecuteExW(&mut info) } == 0 {
                    return Err(NATIVE_FAILED.into());
                }
            }
            Action::OpenWith => {
                let info = OpenAsInfo {
                    file: wide.as_ptr(),
                    class: ptr::null(),
                    // OAIF_EXEC | OAIF_HIDE_REGISTRATION: Windows owns app
                    // selection; do not change the default association.
                    flags: 0x4 | 0x20,
                };
                let result = unsafe { SHOpenWithDialog(ptr::null_mut(), &info) };
                if matches!(result as u32, 0x800704c7 | 0x80004004) {
                    return Ok("cancelled");
                }
                if result < 0 {
                    return Err(NATIVE_FAILED.into());
                }
            }
            Action::Reveal => {
                let mut item = ptr::null_mut();
                let result = unsafe {
                    SHParseDisplayName(
                        wide.as_ptr(),
                        ptr::null_mut(),
                        &mut item,
                        0,
                        ptr::null_mut(),
                    )
                };
                let item = ItemIdList(item);
                if result < 0 || item.0.is_null() {
                    return Err(NATIVE_FAILED.into());
                }
                // A full file PIDL with zero child PIDLs selects that file in
                // its containing Explorer folder; it never invokes the file.
                if unsafe { SHOpenFolderAndSelectItems(item.0, 0, ptr::null(), 0) } < 0 {
                    return Err(NATIVE_FAILED.into());
                }
            }
        }
        Ok("opened")
    }
}

#[cfg(test)]
#[path = "artifact_open_tests.rs"]
mod tests;
