use tauri::{LogicalSize, PhysicalPosition, WebviewWindow};

const INITIAL_WIDTH: f64 = 1120.0;
const INITIAL_HEIGHT: f64 = 720.0;
const MINIMUM_WIDTH: f64 = 960.0;
const MINIMUM_HEIGHT: f64 = 600.0;
const WORK_AREA_RATIO: f64 = 0.86;

#[derive(Debug, PartialEq)]
struct InitialBounds {
    width: f64,
    height: f64,
    minimum_width: f64,
    minimum_height: f64,
    left: i32,
    top: i32,
}

fn initial_bounds(position: (i32, i32), size: (u32, u32), scale: f64) -> Option<InitialBounds> {
    let (left, top) = position;
    let (width, height) = size;
    if width == 0 || height == 0 || !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let logical_width = f64::from(width) / scale;
    let logical_height = f64::from(height) / scale;
    let window_width = INITIAL_WIDTH.min(logical_width * WORK_AREA_RATIO);
    let window_height = INITIAL_HEIGHT.min(logical_height * WORK_AREA_RATIO);
    Some(InitialBounds {
        width: window_width,
        height: window_height,
        minimum_width: MINIMUM_WIDTH.min(window_width),
        minimum_height: MINIMUM_HEIGHT.min(window_height),
        left: left.saturating_add(((f64::from(width) - window_width * scale) / 2.0).round() as i32),
        top: top.saturating_add(((f64::from(height) - window_height * scale) / 2.0).round() as i32),
    })
}

pub fn show_initial(window: &WebviewWindow) -> tauri::Result<()> {
    let monitor = match window.current_monitor()? {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor()?,
    };
    if let Some(monitor) = monitor {
        let work = monitor.work_area();
        if let Some(bounds) = initial_bounds(
            (work.position.x, work.position.y),
            (work.size.width, work.size.height),
            monitor.scale_factor(),
        ) {
            window.set_min_size(Some(LogicalSize::new(
                bounds.minimum_width,
                bounds.minimum_height,
            )))?;
            window.set_size(LogicalSize::new(bounds.width, bounds.height))?;
            window.set_position(PhysicalPosition::new(bounds.left, bounds.top))?;
        }
    }
    window.set_fullscreen(false)?;
    window.unmaximize()?;
    window.show()?;
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
            window.hwnd()?.0 as _,
            windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_dpi_keeps_a_centered_normal_window_inside_the_work_area() {
        for (width, height, scale) in [
            (1920, 1040, 1.0),
            (1920, 1040, 1.25),
            (1920, 1040, 1.5),
            (2560, 1400, 2.0),
            (1366, 728, 1.25),
            (1280, 680, 1.0),
        ] {
            for (left, top) in [(0, 40), (-2560, -100), (1920, 0)] {
                let bounds = initial_bounds((left, top), (width, height), scale).unwrap();
                assert!(bounds.width <= 1120.0 && bounds.height <= 720.0);
                assert!(
                    bounds.minimum_width <= bounds.width && bounds.minimum_height <= bounds.height
                );
                assert!(bounds.left > left && bounds.top > top);
                assert!(
                    f64::from(bounds.left) + bounds.width * scale
                        < f64::from(left) + f64::from(width)
                );
                assert!(
                    f64::from(bounds.top) + bounds.height * scale
                        < f64::from(top) + f64::from(height)
                );
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn isolated_native_window_starts_normal_and_can_minimize_after_initial_sizing() {
        use std::sync::{Arc, Mutex};
        use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
        let evidence = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../.dgb-local/startup-update-20261111/native-window");
        std::fs::create_dir_all(&evidence).unwrap();
        let data = tempfile::tempdir_in(evidence).unwrap();
        let directory = data.path().to_path_buf();
        let result = Arc::new(Mutex::new(None));
        let checked = Arc::clone(&result);
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().build.dev_url = Some("http://127.0.0.1:9/".parse().unwrap());
        let app = tauri::Builder::default().any_thread().setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
                .inner_size(1280.0, 800.0).visible(false).decorations(false).data_directory(directory).build()?;
            show_initial(&window)?;
            let handle = app.handle().clone();
            let checked = Arc::clone(&checked);
            std::thread::spawn(move || {
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    let main = handle.get_webview_window("main").unwrap();
                    let monitor = main.current_monitor().unwrap().unwrap();
                    let work = monitor.work_area();
                    let size = main.outer_size().unwrap();
                    let position = main.outer_position().unwrap();
                    assert!(!main.is_maximized().unwrap() && !main.is_fullscreen().unwrap());
                    assert!(main.is_visible().unwrap());
                    assert!(size.width < work.size.width && size.height < work.size.height);
                    assert!(position.x >= work.position.x && position.y >= work.position.y);
                    main.minimize().unwrap();
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    assert!(main.is_minimized().unwrap());
                    main.unminimize().unwrap();
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    assert!(!main.is_maximized().unwrap());
                    assert_eq!(main.outer_size().unwrap(), size);
                    println!("NATIVE_DEFAULT_WINDOW width={} height={} scale={} minimized_restore=true isolated_data=true", size.width, size.height, monitor.scale_factor());
                })).map_err(|_| "原生窗口尺寸或最小化检查失败".to_owned());
                *checked.lock().unwrap() = Some(outcome);
                handle.exit(0);
            });
            Ok(())
        }).build(context).unwrap();
        app.run_return(|_, _| {});
        assert!(result
            .lock()
            .unwrap()
            .take()
            .expect("窗口检查未运行")
            .is_ok());
    }

    #[test]
    fn invalid_monitor_data_does_not_produce_invalid_dimensions() {
        for (width, height, scale) in [
            (0, 100, 1.0),
            (100, 0, 1.0),
            (100, 100, 0.0),
            (100, 100, -1.0),
            (100, 100, f64::NAN),
            (100, 100, f64::INFINITY),
        ] {
            assert!(initial_bounds((0, 0), (width, height), scale).is_none());
        }
        let bounds = initial_bounds((0, 0), (3840, 2120), 1.0).unwrap();
        assert_eq!((bounds.width, bounds.height), (1120.0, 720.0));
    }
}
