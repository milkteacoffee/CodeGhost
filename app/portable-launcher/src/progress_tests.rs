use super::*;
use windows_sys::Win32::Graphics::Gdi::GdiFlush;
use windows_sys::Win32::{
    Graphics::Gdi::{
        DrawTextW, GetDC, GetObjectW, GetTextFaceW, GetTextMetricsW, ReleaseDC, SelectObject,
        DT_CALCRECT, DT_NOPREFIX, DT_WORDBREAK, HDC, HGDIOBJ, LOGFONTW, TEXTMETRICW, TMPF_TRUETYPE,
    },
    UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT,
        DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    },
};

struct DpiContext(DPI_AWARENESS_CONTEXT);

impl DpiContext {
    fn new() -> Self {
        let previous =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        assert!(!previous.is_null());
        Self(previous)
    }
}

impl Drop for DpiContext {
    fn drop(&mut self) {
        unsafe {
            SetThreadDpiAwarenessContext(self.0);
        }
    }
}

struct LabelContext {
    label: HWND,
    context: HDC,
    previous: HGDIOBJ,
}

impl LabelContext {
    fn new(label: HWND) -> Self {
        let context = unsafe { GetDC(label) };
        assert!(!context.is_null());
        let font = unsafe { SendMessageW(label, WM_GETFONT, 0, 0) } as HFONT;
        assert!(!font.is_null());
        let previous = unsafe { SelectObject(context, font) };
        Self {
            label,
            context,
            previous,
        }
    }
}

impl Drop for LabelContext {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.context, self.previous);
            ReleaseDC(self.label, self.context);
        }
    }
}

fn font_description(font: HFONT) -> LOGFONTW {
    let mut description: LOGFONTW = unsafe { std::mem::zeroed() };
    assert_eq!(
        unsafe {
            GetObjectW(
                font,
                std::mem::size_of::<LOGFONTW>() as i32,
                (&mut description as *mut LOGFONTW).cast(),
            )
        },
        std::mem::size_of::<LOGFONTW>() as i32
    );
    description
}

fn label_text(label: HWND) -> String {
    let mut text = [0u16; 256];
    let count = unsafe { GetWindowTextW(label, text.as_mut_ptr(), text.len() as i32) };
    String::from_utf16_lossy(&text[..count as usize])
}

fn font_object_size(font: HFONT) -> i32 {
    let mut description: LOGFONTW = unsafe { std::mem::zeroed() };
    unsafe {
        GetObjectW(
            font,
            std::mem::size_of::<LOGFONTW>() as i32,
            (&mut description as *mut LOGFONTW).cast(),
        )
    }
}

fn assert_text_fits(label: HWND, text: &str) {
    let context = LabelContext::new(label);
    let mut area: RECT = unsafe { std::mem::zeroed() };
    assert_ne!(unsafe { GetClientRect(label, &mut area) }, 0);
    let mut measured = area;
    assert!(
        unsafe {
            DrawTextW(
                context.context,
                wide(text).as_ptr(),
                -1,
                &mut measured,
                DT_CALCRECT | DT_NOPREFIX | DT_WORDBREAK,
            )
        } > 0
    );
    assert!(measured.right <= area.right, "文本宽度超出控件：{text}");
    assert!(measured.bottom <= area.bottom, "文本高度超出控件：{text}");
    let mut face = [0u16; 64];
    let count = unsafe { GetTextFaceW(context.context, face.len() as i32, face.as_mut_ptr()) };
    assert!(count > 0);
    let end = face.iter().position(|value| *value == 0).unwrap();
    let actual = String::from_utf16_lossy(&face[..end]);
    assert_eq!(actual, FONT_FACE);
    let mut metrics: TEXTMETRICW = unsafe { std::mem::zeroed() };
    assert_ne!(unsafe { GetTextMetricsW(context.context, &mut metrics) }, 0);
    assert_ne!(metrics.tmPitchAndFamily & TMPF_TRUETYPE, 0);
}

#[test]
fn logical_sizes_round_consistently_and_zero_dpi_falls_back() {
    for (dpi, pixels) in [
        (0, 24),
        (96, 24),
        (120, 30),
        (144, 36),
        (192, 48),
        (288, 72),
    ] {
        assert_eq!(scale(PADDING, dpi), pixels);
        assert_eq!(scale(0, dpi), 0);
    }
    assert_eq!(scale(1, 120), 1);
    assert_eq!(scale(1, 144), 2);
    assert_eq!(
        wide("模型 & 准备"),
        "模型 & 准备\0".encode_utf16().collect::<Vec<_>>()
    );
    assert_eq!(window_size(0).unwrap(), window_size(BASE_DPI).unwrap());
}

#[test]
fn fonts_are_normal_weight_outlines_with_cleartype_at_each_scale() {
    for (dpi, status_height, detail_height) in
        [(96, 16, 15), (120, 20, 18), (144, 24, 22), (192, 32, 29)]
    {
        let fonts = Typography::new(dpi).unwrap();
        for (font, height) in [
            (&fonts.status, status_height),
            (&fonts.detail, detail_height),
        ] {
            let description = font_description(font.0);
            assert_eq!(description.lfHeight, -height);
            assert_eq!(description.lfWeight, FW_NORMAL as i32);
            assert_eq!(description.lfQuality, CLEARTYPE_QUALITY);
            assert_eq!(description.lfOutPrecision, OUT_TT_PRECIS);
            assert_eq!(description.lfCharSet, DEFAULT_CHARSET);
            let end = description
                .lfFaceName
                .iter()
                .position(|value| *value == 0)
                .unwrap();
            assert_eq!(
                String::from_utf16_lossy(&description.lfFaceName[..end]),
                FONT_FACE
            );
        }
    }
}

#[test]
fn headless_prepare_does_not_create_windows_or_fonts() {
    let mut prepared = ProgressWindow::new(false).unwrap();
    assert!(prepared.window.is_null());
    assert!(prepared.content.is_none());
    prepared.update("静默校验", 1, 2).unwrap();
    assert!(prepared.last.is_empty());
}

#[test]
fn native_chinese_text_fits_at_100_125_150_200_and_300_percent() {
    let _context = DpiContext::new();
    let prepared = ProgressWindow::create_hidden().unwrap();
    assert_eq!(unsafe { IsWindowVisible(prepared.window) }, 0);
    for dpi in [96, 120, 144, 192, 288] {
        let (width, height) = window_size(dpi).unwrap();
        let mut bounds: RECT = unsafe { std::mem::zeroed() };
        assert_ne!(unsafe { GetWindowRect(prepared.window, &mut bounds) }, 0);
        bounds.right = bounds.left + width;
        bounds.bottom = bounds.top + height;
        unsafe {
            SendMessageW(
                prepared.window,
                WM_DPICHANGED,
                dpi as usize | ((dpi as usize) << 16),
                (&bounds as *const RECT) as isize,
            );
        }
        let content = prepared.content.as_ref().unwrap();
        for text in [
            INITIAL_STATUS,
            "正在准备运行文件 · 94%",
            "正在校验缓存文件 · 100%",
        ] {
            assert_text_fits(content.status, text);
        }
        assert_text_fits(content.detail, DETAIL_TEXT);
        assert_eq!(label_text(content.detail), DETAIL_TEXT);
        assert!(content.error.is_none());
        let description = font_description(content.fonts.status.0);
        assert_eq!(
            description.lfHeight,
            -(((STATUS_POINTS as u32 * dpi + 36) / 72) as i32)
        );
        let mut actual: RECT = unsafe { std::mem::zeroed() };
        assert_ne!(unsafe { GetWindowRect(prepared.window, &mut actual) }, 0);
        assert_eq!(
            (actual.right - actual.left, actual.bottom - actual.top),
            (width, height)
        );
    }
}

#[test]
fn progress_changes_only_the_heading_and_keeps_cancellation_guidance() {
    let _context = DpiContext::new();
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    prepared.update("正在准备运行文件", 94, 100).unwrap();
    let content = prepared.content.as_ref().unwrap();
    assert_eq!(label_text(content.status), "正在准备运行文件 · 94%");
    assert_eq!(label_text(content.detail), DETAIL_TEXT);
    prepared.update("正在准备运行文件", 94, 100).unwrap();
    assert_eq!(prepared.last, "正在准备运行文件 · 94%");
    prepared.update("正在校验缓存", 0, 0).unwrap();
    assert_eq!(
        label_text(prepared.content.as_ref().unwrap().status),
        "正在校验缓存"
    );
    prepared.update("正在校验 & 准备", 1, 1).unwrap();
    let content = prepared.content.as_ref().unwrap();
    assert_eq!(label_text(content.status), "正在校验 & 准备 · 100%");
    assert_ne!(
        unsafe { GetWindowLongW(content.status, GWL_STYLE) } as u32 & SS_NOPREFIX,
        0
    );
}

#[test]
fn dpi_change_releases_old_fonts_and_window_drop_clears_native_resources() {
    let _context = DpiContext::new();
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    for dpi in [120, 144, 192, 96] {
        let content = prepared.content.as_mut().unwrap();
        let previous = [content.fonts.status.0, content.fonts.detail.0];
        content.change_dpi(dpi).unwrap();
        assert_ne!(unsafe { GdiFlush() }, 0);
        for font in previous {
            assert_eq!(
                font_object_size(font),
                0,
                "旧字体仍在使用：DPI={dpi}, old={font:?}, current={:?}",
                [content.fonts.status.0, content.fonts.detail.0]
            );
        }
        assert_eq!(
            unsafe { SendMessageW(content.status, WM_GETFONT, 0, 0) } as HFONT,
            content.fonts.status.0
        );
    }
    let content = prepared.content.as_ref().unwrap();
    let handles = [content.fonts.status.0, content.fonts.detail.0];
    let windows = [prepared.window, content.status, content.detail];
    drop(prepared);
    assert_ne!(unsafe { GdiFlush() }, 0);
    for window in windows {
        assert_eq!(unsafe { IsWindow(window) }, 0);
    }
    for font in handles {
        assert_eq!(font_object_size(font), 0);
    }
}

#[test]
fn creation_errors_and_dpi_errors_are_not_silently_ignored() {
    assert!(create_label(std::ptr::null_mut(), "无父窗口")
        .unwrap_err()
        .contains("文本控件"));
    let _context = DpiContext::new();
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    prepared.content.as_mut().unwrap().error = Some("字体资源测试失败".into());
    assert_eq!(
        prepared.update("准备", 1, 2).unwrap_err(),
        "字体资源测试失败"
    );
    prepared.content.as_mut().unwrap().error = None;
    let content = prepared.content.take().unwrap();
    assert_eq!(
        prepared.update("准备", 1, 2).unwrap_err(),
        "准备窗口内容不可用"
    );
    prepared.content = Some(content);
    unsafe {
        SendMessageW(prepared.window, WM_DPICHANGED, 0, 0);
    }
    prepared.update("准备", 1, 2).unwrap();
}

#[test]
fn close_message_cancels_prepare_and_clears_the_userdata_pointer() {
    let _context = DpiContext::new();
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    assert_ne!(
        unsafe { GetWindowLongPtrW(prepared.window, GWLP_USERDATA) },
        0
    );
    unsafe {
        PostMessageW(prepared.window, WM_CLOSE, 0, 0);
    }
    assert!(prepared
        .update("准备", 1, 2)
        .unwrap_err()
        .contains("已取消"));
    assert_eq!(unsafe { IsWindow(prepared.window) }, 0);
}

#[test]
fn visible_prepare_window_uses_the_same_fonts_and_client_layout() {
    let _context = DpiContext::new();
    let prepared = ProgressWindow::new(true).unwrap();
    assert_ne!(unsafe { IsWindowVisible(prepared.window) }, 0);
    let dpi = unsafe { GetDpiForWindow(prepared.window) };
    let mut client: RECT = unsafe { std::mem::zeroed() };
    assert_ne!(unsafe { GetClientRect(prepared.window, &mut client) }, 0);
    assert_eq!(client.right, scale(CLIENT_WIDTH, dpi));
    assert_eq!(client.bottom, scale(CLIENT_HEIGHT, dpi));
    unsafe {
        ShowWindow(prepared.window, SW_HIDE);
    }
    let content = prepared.content.as_ref().unwrap();
    assert_text_fits(content.status, INITIAL_STATUS);
    assert_text_fits(content.detail, DETAIL_TEXT);
}

#[test]
fn preparation_on_the_window_thread_blocks_native_messages_between_callbacks() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    let handle = prepared.window as usize;
    let (started, ready) = std::sync::mpsc::sync_channel(1);
    let probe = std::thread::spawn(move || {
        started.send(()).unwrap();
        let mut result = 0;
        unsafe {
            SendMessageTimeoutW(
                handle as HWND,
                WM_NULL,
                0,
                0,
                SMTO_ABORTIFHUNG | SMTO_BLOCK,
                100,
                &mut result,
            )
        }
    });
    ready
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(250));
    assert_eq!(probe.join().unwrap(), 0);
    prepared.update("合成阻塞结束", 0, 0).unwrap();
    println!("baseline: native WM_NULL timed out after 100ms during a 250ms callback gap; synthetic stall only");
}

#[test]
fn background_preparation_keeps_native_messages_responsive_without_progress_callbacks() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    let handle = prepared.window as usize;
    let probe = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(30));
        let started = std::time::Instant::now();
        let mut result = 0;
        let responded = unsafe {
            SendMessageTimeoutW(
                handle as HWND,
                WM_NULL,
                0,
                0,
                SMTO_ABORTIFHUNG | SMTO_BLOCK,
                150,
                &mut result,
            )
        };
        (responded, started.elapsed())
    });
    crate::startup::wait(
        |_| {
            std::thread::sleep(std::time::Duration::from_millis(300));
            Ok(())
        },
        &mut |frame| prepared.update(&frame.status.phase, frame.status.done, frame.status.total),
        std::time::Duration::from_secs(2),
    )
    .unwrap();
    let (responded, elapsed) = probe.join().unwrap();
    assert_ne!(responded, 0);
    assert!(elapsed < std::time::Duration::from_millis(150));
    println!("background: native WM_NULL responded in {elapsed:?} during a 300ms synthetic preparation stall");
}

#[test]
fn closing_native_window_cancels_without_waiting_for_blocked_preparation() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    let handle = prepared.window as usize;
    let (release, blocked) = std::sync::mpsc::sync_channel(1);
    let (reported, report) = std::sync::mpsc::sync_channel(1);
    let probe = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(30));
        assert_ne!(unsafe { PostMessageW(handle as HWND, WM_CLOSE, 0, 0) }, 0);
    });
    let result = crate::startup::wait(
        move |progress| {
            blocked
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap();
            reported.send(progress("迟到读取", 1, 1)).unwrap();
            Ok(())
        },
        &mut |frame| prepared.update(&frame.status.phase, frame.status.done, frame.status.total),
        std::time::Duration::from_secs(2),
    );
    assert!(result.unwrap_err().contains("已取消"));
    assert_eq!(unsafe { IsWindow(prepared.window) }, 0);
    probe.join().unwrap();
    release.send(()).unwrap();
    assert!(report
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap()
        .unwrap_err()
        .contains("已取消"));
}
