use std::path::PathBuf;

#[cfg(windows)]
pub fn app_paths(filename: &str) -> Vec<PathBuf> {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY, RRF_SUBKEY_WOW6464KEY};
    if !matches!(filename, "msedge.exe" | "chrome.exe") { return Vec::new(); }
    let key: Vec<u16> = format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{filename}").encode_utf16().chain(Some(0)).collect();
    let mut paths = Vec::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY] {
            let mut buffer = [0_u16; 4096];
            let mut bytes = (buffer.len() * 2) as u32;
            let status = unsafe { RegGetValueW(root, key.as_ptr(), std::ptr::null(), RRF_RT_REG_SZ | view,
                std::ptr::null_mut(), buffer.as_mut_ptr().cast(), &mut bytes) };
            if status != ERROR_SUCCESS || bytes < 2 || bytes as usize > buffer.len() * 2 || bytes % 2 != 0 { continue; }
            let length = bytes as usize / 2;
            if buffer[length - 1] != 0 { continue; }
            if let Ok(value) = String::from_utf16(&buffer[..length - 1]) { paths.push(PathBuf::from(value)); }
        }
    }
    paths
}

#[cfg(not(windows))]
pub fn app_paths(_filename: &str) -> Vec<PathBuf> { Vec::new() }
