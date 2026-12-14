use super::*;
use windows_sys::Win32::Graphics::Gdi::{DeleteObject, GetObjectW, BITMAP};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CopyImage, CreateWindowExW, DestroyWindow, GetIconInfo, ShowWindow, ICONINFO, IDI_APPLICATION,
    LR_SHARED, SW_HIDE, SW_MINIMIZE, SW_RESTORE,
};

struct TestWindow(HWND);

fn stock_icon(size: i32) -> Result<OwnedIcon, String> {
    let shared = unsafe {
        LoadImageW(
            std::ptr::null_mut(),
            IDI_APPLICATION,
            IMAGE_ICON,
            size,
            size,
            LR_SHARED,
        )
    };
    assert!(!shared.is_null());
    let copied = unsafe { CopyImage(shared, IMAGE_ICON, size, size, 0) };
    assert!(!copied.is_null());
    Ok(OwnedIcon(copied as isize))
}

fn icon_size(icon: isize) -> (i32, i32) {
    let mut info: ICONINFO = unsafe { std::mem::zeroed() };
    assert_ne!(unsafe { GetIconInfo(icon as HICON, &mut info) }, 0);
    let mut bitmap: BITMAP = unsafe { std::mem::zeroed() };
    let count = unsafe {
        GetObjectW(
            info.hbmColor,
            std::mem::size_of::<BITMAP>() as i32,
            (&mut bitmap as *mut BITMAP).cast(),
        )
    };
    unsafe {
        DeleteObject(info.hbmColor);
        DeleteObject(info.hbmMask);
    }
    assert_ne!(count, 0);
    (bitmap.bmWidth, bitmap.bmHeight)
}

impl TestWindow {
    fn new() -> Self {
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let window = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                0,
                0,
                0,
                160,
                100,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!window.is_null());
        Self(window)
    }

    fn icon(&self, kind: u32) -> isize {
        unsafe { SendMessageW(self.0, WM_GETICON, kind as usize, 0) }
    }
}

impl Drop for TestWindow {
    fn drop(&mut self) {
        unsafe { DestroyWindow(self.0) };
    }
}

#[test]
fn scales_small_and_taskbar_icons_without_changing_the_host_dpi() {
    for (scale, expected) in [
        (1.0, [16, 32]),
        (1.25, [20, 40]),
        (1.5, [24, 48]),
        (2.0, [32, 64]),
        (3.0, [48, 96]),
    ] {
        assert_eq!(dimensions(scale).unwrap(), expected);
    }
    for scale in [
        0.0,
        -1.0,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MAX,
        0.001,
    ] {
        assert!(dimensions(scale).is_err());
    }
}

#[test]
fn small_only_icon_does_not_supply_the_taskbar_icon() {
    let window = TestWindow::new();
    let small = stock_icon(16).unwrap();
    unsafe { SendMessageW(window.0, WM_SETICON, ICON_SMALL as usize, small.0) };
    assert_eq!(window.icon(ICON_SMALL), small.0);
    assert_eq!(window.icon(ICON_BIG), 0);
}

#[test]
fn sets_both_icons_and_retains_them_after_repeated_application_and_window_transitions() {
    let state = DesktopIcons::default();
    let window = TestWindow::new();
    for scale in [1.0, 1.25, 1.5, 2.0, 1.0] {
        state.apply_with(window.0, scale, stock_icon).unwrap();
        let small = window.icon(ICON_SMALL);
        let large = window.icon(ICON_BIG);
        assert_ne!(small, 0);
        assert_ne!(large, 0);
        let sizes = dimensions(scale).unwrap();
        assert_eq!(icon_size(small), (sizes[0], sizes[0]));
        assert_eq!(icon_size(large), (sizes[1], sizes[1]));
        for transition in [SW_MINIMIZE, SW_RESTORE, SW_HIDE] {
            unsafe { ShowWindow(window.0, transition) };
            assert_eq!(window.icon(ICON_SMALL), small);
            assert_eq!(window.icon(ICON_BIG), large);
        }
    }
}

#[test]
fn partial_load_failure_and_poisoned_state_preserve_the_current_icons() {
    let state = DesktopIcons::default();
    let window = TestWindow::new();
    state.apply_with(window.0, 1.0, stock_icon).unwrap();
    let before = [window.icon(ICON_SMALL), window.icon(ICON_BIG)];
    assert!(state
        .apply_with(window.0, 1.0, |size| {
            if size == 32 {
                Err("Synthetic large icon load failure".into())
            } else {
                stock_icon(size)
            }
        })
        .is_err());
    assert_eq!([window.icon(ICON_SMALL), window.icon(ICON_BIG)], before);
    let _ = std::panic::catch_unwind(|| {
        let _guard = state.0.lock().unwrap();
        panic!("Synthetic poisoned icon lock");
    });
    assert!(state.apply_with(window.0, 1.0, stock_icon).is_err());
    assert_eq!([window.icon(ICON_SMALL), window.icon(ICON_BIG)], before);
}

#[test]
#[ignore = "需要本轮新生成的图标资源并启动隔离 WebView2 窗口"]
fn real_tauri_window_retains_embedded_brand_in_both_icon_slots() {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../.dgb-local/windows-icon-20261103/native-data");
    std::fs::create_dir_all(&root).unwrap();
    let data = tempfile::tempdir_in(&root).unwrap();
    let directory = data.path().join("webview");
    let generated: tauri::Context<tauri::Wry> = tauri::generate_context!(test = true);
    let embedded = generated.default_window_icon().unwrap();
    let icon = tauri::image::Image::new_owned(
        embedded.rgba().to_vec(),
        embedded.width(),
        embedded.height(),
    );
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.set_default_window_icon(Some(icon));
    context.config_mut().build.dev_url = Some("http://127.0.0.1:9/".parse().unwrap());
    let app = tauri::Builder::default().any_thread().setup(move |app| {
        let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
            .visible(false).data_directory(directory.clone()).build()?;
        let handle = window.hwnd()?.0 as HWND;
        let before_small = unsafe { SendMessageW(handle, WM_GETICON, ICON_SMALL as usize, 0) };
        let before_large = unsafe { SendMessageW(handle, WM_GETICON, ICON_BIG as usize, 0) };
        assert_ne!(before_small, 0);
        assert_eq!(before_large, 0, "确认原生 Tauri 小图标不自动补齐任务栏大图标");
        let state = DesktopIcons::default();
        for scale in [1.0, 1.25, 1.5, 2.0, 1.0] {
            state.apply(handle, scale)?;
            let sizes = dimensions(scale)?;
            for (kind, size) in [(ICON_SMALL, sizes[0]), (ICON_BIG, sizes[1])] {
                let icon = unsafe { SendMessageW(handle, WM_GETICON, kind as usize, 0) };
                assert_eq!(icon_size(icon), (size, size));
            }
        }
        app.manage(state);
        println!("NATIVE_ICON_PROBE {}", serde_json::json!({"realTauriWindow":true,"isolatedWebview":true,
            "beforeSmallPresent":true,"beforeLargePresent":false,"bothIconsPresentAfter":true,
            "verifiedScales":[1.0,1.25,1.5,2.0,1.0],"systemDpiChanged":false,"productPackage":false}));
        app.handle().exit(0);
        Ok(())
    }).build(context).unwrap();
    app.run_return(|_, _| {});
}

#[test]
fn invalid_window_scale_and_missing_resource_fail_without_removing_existing_icons() {
    let state = DesktopIcons::default();
    assert!(state.apply(std::ptr::null_mut(), 1.0).is_err());
    let window = TestWindow::new();
    state.apply_with(window.0, 1.0, stock_icon).unwrap();
    let before = [window.icon(ICON_SMALL), window.icon(ICON_BIG)];
    assert!(state.apply_with(window.0, 0.0, stock_icon).is_err());
    let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
    assert!(state
        .apply_resource(window.0, instance, 65535usize as *const u16, 1.0)
        .is_err());
    assert_eq!([window.icon(ICON_SMALL), window.icon(ICON_BIG)], before);
}
