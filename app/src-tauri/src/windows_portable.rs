pub const MIN_WEBVIEW_MAJOR: u32 = 125;
const POLICY_CATEGORIES: [&str; 5] = ["BrowserExecutableFolder", "AdditionalBrowserArguments",
    "UserDataFolder", "ReleaseChannelPreference", "ReleaseChannels"];

pub fn validate_windows(major: u32, minor: u32, build: u32) -> Result<(), String> {
    if major != 10 || minor != 0 || build < 10240 {
        return Err("此免安装包仅面向 Windows 10 / Windows 11 x64".into());
    }
    Ok(())
}

pub fn validate_webview(version: &str) -> Result<(), String> {
    let parts: Vec<_> = version.split('.').collect();
    if version.len() > 64 || parts.len() != 4 || parts.iter().any(|part|
        part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) || part.parse::<u32>().is_err()) {
        return Err("未检测到有效的微软 Evergreen WebView2 Runtime；不使用 Edge 浏览器或预览通道。可改用完整离线免安装包，无需安装组件".into());
    }
    if parts[0].parse::<u32>().map_err(|_| "WebView2 版本无效")? < MIN_WEBVIEW_MAJOR {
        return Err(format!("系统 WebView2 Runtime 版本过旧，标准包要求 {MIN_WEBVIEW_MAJOR}.0.0.0 或更高版本；可改用完整离线免安装包，无需安装组件"));
    }
    Ok(())
}

pub fn validate_policies(mut present: impl FnMut(&str, &str) -> Result<bool, String>, executable: &str) -> Result<(), String> {
    for category in POLICY_CATEGORIES {
        for application in ["*", "com.codeghost.dev", executable] {
            if present(category, application)? {
                return Err("检测到影响 CodeGhost 的 WebView2 自定义策略；为避免加载其他运行时，标准免安装包已停止启动。不会修改系统策略，请使用完整离线免安装包或由管理员核实策略".into());
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
pub fn check_windows() -> Result<(), String> {
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    #[link(name = "ntdll")]
    extern "system" { fn RtlGetVersion(info: *mut OSVERSIONINFOW) -> i32; }
    let mut info: OSVERSIONINFOW = unsafe { std::mem::zeroed() };
    info.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
    if unsafe { RtlGetVersion(&mut info) } < 0 { return Err("无法核实 Windows 版本".into()); }
    validate_windows(info.dwMajorVersion, info.dwMinorVersion, info.dwBuildNumber)
}

#[cfg(not(windows))]
pub fn check_windows() -> Result<(), String> { Err("此免安装包仅面向 Windows 10 / Windows 11 x64".into()) }

#[cfg(windows)]
fn policy_present(category: &str, application: &str) -> Result<bool, String> {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW,
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE, KEY_WOW64_32KEY, KEY_WOW64_64KEY};
    let path: Vec<_> = format!("Software\\Policies\\Microsoft\\Edge\\WebView2\\{category}").encode_utf16().chain(Some(0)).collect();
    let name: Vec<_> = application.encode_utf16().chain(Some(0)).collect();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let mut key = std::ptr::null_mut();
            let status = unsafe { RegOpenKeyExW(root, path.as_ptr(), 0, KEY_QUERY_VALUE | view, &mut key) };
            if [ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND].contains(&status) { continue; }
            if status != ERROR_SUCCESS { return Err("无法核实 WebView2 系统策略；不会绕过访问限制".into()); }
            let mut size = 0;
            let status = unsafe { RegQueryValueExW(key, name.as_ptr(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };
            unsafe { RegCloseKey(key); }
            if [ERROR_SUCCESS, ERROR_MORE_DATA].contains(&status) { return Ok(true); }
            if status != ERROR_FILE_NOT_FOUND { return Err("无法核实 WebView2 应用策略".into()); }
        }
    }
    Ok(false)
}

#[cfg(not(windows))]
fn policy_present(_category: &str, _application: &str) -> Result<bool, String> { Err("系统 WebView2 仅支持 Windows".into()) }

pub fn check_system_webview(version_provider: impl FnOnce() -> Result<String, String>) -> Result<String, String> {
    check_windows()?;
    let executable = std::env::current_exe().map_err(|_| "无法定位当前程序")?;
    let name = executable.file_name().and_then(|value| value.to_str()).ok_or("无法核实当前程序名称")?;
    validate_policies(policy_present, name)?;
    let version = version_provider().map_err(|_| "本机缺少可用的微软 WebView2 Runtime。标准包不会自动安装或下载组件；请改用完整离线免安装包")?;
    validate_webview(&version)?;
    Ok(version)
}

#[cfg(test)]
#[path = "windows_portable_tests.rs"]
mod tests;
