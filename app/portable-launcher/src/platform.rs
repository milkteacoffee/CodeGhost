use crate::{guard, Result};

#[cfg(windows)]
pub fn attach_parent_console() {
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::Console::{
            AttachConsole, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE,
            STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
        },
    };
    let identifiers = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE];
    let handles = identifiers.map(|identifier| unsafe { GetStdHandle(identifier) });
    if unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } != 0 {
        for (identifier, handle) in identifiers.into_iter().zip(handles) {
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                unsafe {
                    SetStdHandle(identifier, handle);
                }
            }
        }
    }
}

#[cfg(not(windows))]
pub fn attach_parent_console() {}

#[cfg(windows)]
pub fn cache_directory() -> Result<guard::Directory> {
    use std::{os::windows::ffi::OsStringExt, path::PathBuf};
    use windows_sys::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_LocalAppData, SHGetKnownFolderPath},
    };
    let mut pointer = std::ptr::null_mut();
    if unsafe {
        SHGetKnownFolderPath(
            &FOLDERID_LocalAppData,
            0,
            std::ptr::null_mut(),
            &mut pointer,
        )
    } < 0
        || pointer.is_null()
    {
        return Err("无法定位本用户的本地数据目录，不会改写系统目录".into());
    }
    let length = (0..32768).find(|offset| unsafe { *pointer.add(*offset) == 0 });
    let path = length.map(|count| {
        PathBuf::from(std::ffi::OsString::from_wide(unsafe {
            std::slice::from_raw_parts(pointer, count)
        }))
    });
    unsafe {
        CoTaskMemFree(pointer.cast());
    }
    guard::directory(
        &path.ok_or("本地用户目录长度无效")?,
        &["CodeGhost", "portable-releases"],
    )
}

#[cfg(not(windows))]
pub fn cache_directory() -> Result<guard::Directory> {
    Err("单文件免安装版仅支持Windows10/11 x64".into())
}

#[cfg(windows)]
pub use crate::progress::ProgressWindow;

#[cfg(windows)]
pub fn report(error: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let text: Vec<u16> = error.encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "CodeGhost 免安装版启动未完成"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[cfg(not(windows))]
pub struct ProgressWindow;
#[cfg(not(windows))]
impl ProgressWindow {
    pub fn new(_visible: bool) -> Result<Self> {
        Ok(Self)
    }
    pub fn update(&mut self, _phase: &str, _done: u64, _total: u64) -> Result<()> {
        Ok(())
    }
}
#[cfg(not(windows))]
pub fn report(error: &str) {
    eprintln!("{error}");
}

#[cfg(windows)]
pub fn confirm_retry(error: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDRETRY, MB_DEFBUTTON2, MB_ICONWARNING, MB_RETRYCANCEL,
    };
    let text: Vec<u16> = format!(
        "{error}\r\n\r\n点击“重试”重新检查并启动；旧启动器将退出并释放准备锁。不会删除聊天或项目文件。"
    )
    .encode_utf16()
    .chain(Some(0))
    .collect();
    let title: Vec<u16> = "CodeGhost · 启动未完成"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_RETRYCANCEL | MB_ICONWARNING | MB_DEFBUTTON2,
        ) == IDRETRY
    }
}

#[cfg(all(test, windows))]
#[path = "platform_recovery_tests.rs"]
mod recovery_tests;

#[cfg(not(windows))]
pub fn confirm_retry(error: &str) -> bool {
    report(error);
    false
}
