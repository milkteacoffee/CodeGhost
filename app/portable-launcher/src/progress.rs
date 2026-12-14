use crate::Result;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_CLASS_ALREADY_EXISTS, HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Gdi::{
        CreateFontW, DeleteObject, GetSysColorBrush, UpdateWindow, CLEARTYPE_QUALITY,
        CLIP_DEFAULT_PRECIS, COLOR_BTNFACE, DEFAULT_CHARSET, DEFAULT_PITCH, FF_DONTCARE, FW_NORMAL,
        HFONT, OUT_TT_PRECIS,
    },
    System::{LibraryLoader::GetModuleHandleW, SystemServices::SS_NOPREFIX},
    UI::{
        HiDpi::{AdjustWindowRectExForDpi, GetDpiForSystem, GetDpiForWindow},
        WindowsAndMessaging::*,
    },
};

const BASE_DPI: u32 = 96;
const CLIENT_WIDTH: i32 = 520;
const CLIENT_HEIGHT: i32 = 142;
const PADDING: i32 = 24;
const STATUS_TOP: i32 = 20;
const STATUS_HEIGHT: i32 = 32;
const DETAIL_TOP: i32 = 64;
const DETAIL_HEIGHT: i32 = 56;
const STATUS_POINTS: i32 = 12;
const DETAIL_POINTS: i32 = 11;
const FONT_FACE: &str = "Microsoft YaHei UI";
const CLASS_NAME: &str = "CodeGhostPortableProgress";
const WINDOW_STYLE: WINDOW_STYLE = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
const INITIAL_STATUS: &str = "正在启动 CodeGhost，请稍候…";
const DETAIL_TEXT: &str = "首次、更新或文件异常时准备；正常启动核验并复用。\r\n关闭可取消启动；不安装组件，不修改系统环境。";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn normalized_dpi(dpi: u32) -> u32 {
    if dpi == 0 {
        BASE_DPI
    } else {
        dpi
    }
}

fn scale(value: i32, dpi: u32) -> i32 {
    ((i64::from(value) * i64::from(normalized_dpi(dpi)) + i64::from(BASE_DPI / 2))
        / i64::from(BASE_DPI)) as i32
}

struct Font(HFONT);

impl Font {
    fn new(points: i32, dpi: u32) -> Result<Self> {
        let height = (i64::from(points) * i64::from(normalized_dpi(dpi)) + 36) / 72;
        let handle = unsafe {
            CreateFontW(
                -(height as i32),
                0,
                0,
                0,
                FW_NORMAL as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET.into(),
                OUT_TT_PRECIS.into(),
                CLIP_DEFAULT_PRECIS.into(),
                CLEARTYPE_QUALITY.into(),
                u32::from(DEFAULT_PITCH | FF_DONTCARE),
                wide(FONT_FACE).as_ptr(),
            )
        };
        if handle.is_null() {
            return Err("无法创建准备窗口字体，请检查系统图形资源".into());
        }
        Ok(Self(handle))
    }
}

impl Drop for Font {
    fn drop(&mut self) {
        unsafe {
            DeleteObject(self.0);
        }
    }
}

struct Typography {
    status: Font,
    detail: Font,
}

impl Typography {
    fn new(dpi: u32) -> Result<Self> {
        Ok(Self {
            status: Font::new(STATUS_POINTS, dpi)?,
            detail: Font::new(DETAIL_POINTS, dpi)?,
        })
    }
}

struct Content {
    status: HWND,
    detail: HWND,
    fonts: Typography,
    error: Option<String>,
}

impl Content {
    fn new(window: HWND, dpi: u32) -> Result<Self> {
        let content = Self {
            status: create_label(window, INITIAL_STATUS)?,
            detail: create_label(window, DETAIL_TEXT)?,
            fonts: Typography::new(dpi)?,
            error: None,
        };
        content.layout(dpi);
        Ok(content)
    }

    fn layout(&self, dpi: u32) {
        let width = scale(CLIENT_WIDTH - PADDING * 2, dpi);
        for (label, font, top, height) in [
            (self.status, &self.fonts.status, STATUS_TOP, STATUS_HEIGHT),
            (self.detail, &self.fonts.detail, DETAIL_TOP, DETAIL_HEIGHT),
        ] {
            unsafe {
                SendMessageW(label, WM_SETFONT, font.0 as usize, 1);
                MoveWindow(
                    label,
                    scale(PADDING, dpi),
                    scale(top, dpi),
                    width,
                    scale(height, dpi),
                    1,
                );
            }
        }
    }

    fn change_dpi(&mut self, dpi: u32) -> Result<()> {
        let previous = std::mem::replace(&mut self.fonts, Typography::new(dpi)?);
        self.layout(dpi);
        drop(previous);
        Ok(())
    }
}

fn create_label(window: HWND, text: &str) -> Result<HWND> {
    let label = unsafe {
        CreateWindowExW(
            0,
            wide("STATIC").as_ptr(),
            wide(text).as_ptr(),
            WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            0,
            0,
            0,
            0,
            window,
            std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()),
            std::ptr::null(),
        )
    };
    if label.is_null() {
        return Err("无法创建准备窗口文本控件".into());
    }
    Ok(label)
}

fn window_size(dpi: u32) -> Result<(i32, i32)> {
    let mut bounds = RECT {
        left: 0,
        top: 0,
        right: scale(CLIENT_WIDTH, dpi),
        bottom: scale(CLIENT_HEIGHT, dpi),
    };
    if unsafe { AdjustWindowRectExForDpi(&mut bounds, WINDOW_STYLE, 0, 0, normalized_dpi(dpi)) }
        == 0
    {
        return Err("无法计算准备窗口的显示尺寸".into());
    }
    Ok((bounds.right - bounds.left, bounds.bottom - bounds.top))
}

unsafe extern "system" fn window_proc(
    window: HWND,
    message: u32,
    word: WPARAM,
    parameter: LPARAM,
) -> LRESULT {
    if message == WM_DPICHANGED && parameter != 0 {
        let content = GetWindowLongPtrW(window, GWLP_USERDATA) as *mut Content;
        if !content.is_null() {
            (*content).error = (*content).change_dpi((word & 0xffff) as u32).err();
        }
        let bounds = &*(parameter as *const RECT);
        SetWindowPos(
            window,
            std::ptr::null_mut(),
            bounds.left,
            bounds.top,
            bounds.right - bounds.left,
            bounds.bottom - bounds.top,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
        return 0;
    }
    if message == WM_NCDESTROY {
        SetWindowLongPtrW(window, GWLP_USERDATA, 0);
    }
    DefWindowProcW(window, message, word, parameter)
}

fn create_window() -> Result<HWND> {
    let class = wide(CLASS_NAME);
    let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
    let descriptor = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: instance,
        lpszClassName: class.as_ptr(),
        hIcon: unsafe { LoadIconW(instance, 1usize as *const u16) },
        hCursor: unsafe { LoadCursorW(std::ptr::null_mut(), IDC_ARROW) },
        hbrBackground: unsafe { GetSysColorBrush(COLOR_BTNFACE) },
        ..unsafe { std::mem::zeroed() }
    };
    if unsafe { RegisterClassW(&descriptor) } == 0
        && unsafe { GetLastError() } != ERROR_CLASS_ALREADY_EXISTS
    {
        return Err("无法注册原生准备提示窗口".into());
    }
    let (width, height) = window_size(unsafe { GetDpiForSystem() })?;
    let window = unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            wide("CodeGhost · 正在启动").as_ptr(),
            WINDOW_STYLE,
            (GetSystemMetrics(SM_CXSCREEN) - width) / 2,
            (GetSystemMetrics(SM_CYSCREEN) - height) / 2,
            width,
            height,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        )
    };
    if window.is_null() {
        return Err("无法创建原生准备提示窗口".into());
    }
    Ok(window)
}

pub struct ProgressWindow {
    window: HWND,
    content: Option<Box<Content>>,
    last: String,
}

impl ProgressWindow {
    pub fn new(visible: bool) -> Result<Self> {
        if !visible {
            return Ok(Self {
                window: std::ptr::null_mut(),
                content: None,
                last: String::new(),
            });
        }
        let prepared = Self::create_hidden()?;
        unsafe {
            ShowWindow(prepared.window, SW_SHOW);
            UpdateWindow(prepared.window);
        }
        Ok(prepared)
    }

    fn create_hidden() -> Result<Self> {
        let mut prepared = Self {
            window: create_window()?,
            content: None,
            last: String::new(),
        };
        let dpi = unsafe { GetDpiForWindow(prepared.window) };
        let mut content = Box::new(Content::new(prepared.window, dpi)?);
        let (width, height) = window_size(dpi)?;
        unsafe {
            SetWindowLongPtrW(
                prepared.window,
                GWLP_USERDATA,
                (&mut *content as *mut Content) as isize,
            );
            SetWindowPos(
                prepared.window,
                std::ptr::null_mut(),
                0,
                0,
                width,
                height,
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        prepared.content = Some(content);
        Ok(prepared)
    }

    pub fn update(&mut self, phase: &str, done: u64, total: u64) -> Result<()> {
        if self.window.is_null() {
            return Ok(());
        }
        let mut message = unsafe { std::mem::zeroed() };
        unsafe {
            while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            if IsWindow(self.window) == 0 {
                return Err("便携运行准备已取消，未启动应用".into());
            }
        }
        let content = self.content.as_ref().ok_or("准备窗口内容不可用")?;
        if let Some(error) = &content.error {
            return Err(error.clone());
        }
        let text = if total == 0 {
            phase.to_owned()
        } else {
            format!("{phase} · {}%", done.saturating_mul(100) / total)
        };
        if text != self.last {
            unsafe {
                SetWindowTextW(content.status, wide(&text).as_ptr());
            }
            self.last = text;
        }
        Ok(())
    }
}

impl Drop for ProgressWindow {
    fn drop(&mut self) {
        if !self.window.is_null() {
            unsafe {
                DestroyWindow(self.window);
            }
        }
    }
}

#[cfg(test)]
#[path = "progress_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "progress_minimize_tests.rs"]
mod minimize_tests;
