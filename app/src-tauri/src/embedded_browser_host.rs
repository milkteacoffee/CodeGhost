use crate::embedded_browser::BrowserBounds;
use windows::{core::Error, Win32::Foundation::HWND};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_CLASS_ALREADY_EXISTS},
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, SetWindowPos, ShowWindow,
        HWND_TOP, SWP_NOACTIVATE, SW_HIDE, SW_SHOWNA, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN,
        WS_CLIPSIBLINGS,
    },
};

pub(crate) struct WebsiteHost {
    pub window: HWND,
}

impl WebsiteHost {
    pub fn new(parent: HWND) -> windows::core::Result<Self> {
        let class: Vec<u16> = "CodeGhostWebsiteSurface\0".encode_utf16().collect();
        unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let definition = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            if RegisterClassW(&definition) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(Error::from_win32());
            }
            let window = CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                parent.0,
                std::ptr::null_mut(),
                instance,
                std::ptr::null(),
            );
            if window.is_null() {
                return Err(Error::from_win32());
            }
            Ok(Self {
                window: HWND(window),
            })
        }
    }

    pub fn hide(&self) {
        unsafe { ShowWindow(self.window.0, SW_HIDE) };
    }

    pub fn layout(&self, bounds: &BrowserBounds, visible: bool) -> windows::core::Result<()> {
        if !visible {
            self.hide();
        }
        unsafe {
            if SetWindowPos(
                self.window.0,
                HWND_TOP,
                bounds.x,
                bounds.y,
                bounds.width,
                bounds.height,
                SWP_NOACTIVATE,
            ) == 0
            {
                let error = Error::from_win32();
                self.hide();
                return Err(error);
            }
            if visible {
                ShowWindow(self.window.0, SW_SHOWNA);
            }
        }
        Ok(())
    }
}

impl Drop for WebsiteHost {
    fn drop(&mut self) {
        unsafe { DestroyWindow(self.window.0) };
    }
}
