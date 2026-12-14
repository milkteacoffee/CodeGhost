use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

static ROAM_EPOCH: AtomicU64 = AtomicU64::new(0);

fn horizontal_step(position: i32, left: i32, width: u32, pet_width: u32, step: i32) -> (i32, i32) {
    let lower = i64::from(left);
    let upper = (lower + i64::from(width.saturating_sub(pet_width))).min(i64::from(i32::MAX));
    let next = (i64::from(position) + i64::from(step)).clamp(lower, upper);
    let direction = if next <= lower { step.abs() } else if next >= upper { -step.abs() } else { step };
    (next as i32, direction)
}

fn stop_roaming() {
    ROAM_EPOCH.fetch_add(1, Ordering::Relaxed);
}

fn edge_step(position: (i32, i32), origin: (i32, i32), extent: (u32, u32), pet: (u32, u32), target: u8, step: i32) -> ((i32, i32), bool, &'static str) {
    let right = (i64::from(origin.0) + i64::from(extent.0.saturating_sub(pet.0))).min(i64::from(i32::MAX)) as i32;
    let bottom = (i64::from(origin.1) + i64::from(extent.1.saturating_sub(pet.1))).min(i64::from(i32::MAX)) as i32;
    let destination = match target % 4 { 0 => (right, bottom), 1 => (right, origin.1), 2 => origin, _ => (origin.0, bottom) };
    let mut next = (position.0.clamp(origin.0, right), position.1.clamp(origin.1, bottom));
    let magnitude = step.clamp(1, 8);
    let movement = if next.0 != destination.0 {
        let direction = if next.0 < destination.0 { magnitude } else { -magnitude };
        next.0 = horizontal_step(next.0, origin.0, extent.0, pet.0, direction).0;
        if (i64::from(next.0) - i64::from(destination.0)).abs() < i64::from(magnitude) { next.0 = destination.0; }
        "walk"
    } else {
        let direction = if next.1 < destination.1 { magnitude } else { -magnitude };
        next.1 = horizontal_step(next.1, origin.1, extent.1, pet.1, direction).0;
        if (i64::from(next.1) - i64::from(destination.1)).abs() < i64::from(magnitude) { next.1 = destination.1; }
        "climb"
    };
    (next, next == destination, movement)
}

fn start_roaming(window: WebviewWindow) -> Result<(), String> {
    let monitor = window.current_monitor().map_err(|error| error.to_string())?
        .ok_or("当前显示器不可用")?;
    let mut area = *monitor.work_area();
    let mut size = window.outer_size().map_err(|error| error.to_string())?;
    if area.size.width < size.width || area.size.height < size.height {
        return Err("桌面活动空间不足，请继续手动拖动".into());
    }
    let mut position = window.outer_position().map_err(|error| error.to_string())?;
    let epoch = ROAM_EPOCH.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    let mut step = (2.5 * monitor.scale_factor()).round().clamp(1.0, 8.0) as i32;
    tauri::async_runtime::spawn_blocking(move || {
        let mut ticks: u32 = 0;
        let mut target: u8 = 0;
        let mut rest: u32 = 0;
        let mut last_movement = "";
        loop {
            std::thread::sleep(Duration::from_millis(33));
            if ROAM_EPOCH.load(Ordering::Relaxed) != epoch { return; }
            if ticks % 30 == 0 {
                if window.app_handle().get_webview_window("main").is_none()
                    || !window.is_visible().unwrap_or(false) { break; }
                match window.current_monitor() {
                    Ok(Some(current)) => {
                        area = *current.work_area();
                        let magnitude = (2.5 * current.scale_factor()).round().clamp(1.0, 8.0) as i32;
                        step = if step < 0 { -magnitude } else { magnitude };
                    }
                    _ => break,
                }
                match window.outer_size() {
                    Ok(current) => size = current,
                    Err(_) => break,
                }
                if area.size.width < size.width || area.size.height < size.height { break; }
            }
            if rest > 0 { rest -= 1; ticks = ticks.wrapping_add(1); continue; }
            let (next, arrived, movement) = edge_step((position.x, position.y), (area.position.x, area.position.y), (area.size.width, area.size.height), (size.width, size.height), target, step);
            position.x = next.0; position.y = next.1;
            let pose = if arrived { if target == 0 || target == 3 { "perch" } else { "cling" } } else { movement };
            if last_movement != pose { let _ = window.emit("companion:locomotion", pose); last_movement = pose; }
            if arrived { target = (target + 1) % 4; rest = 120; }
            if ROAM_EPOCH.load(Ordering::Relaxed) != epoch { return; }
            if window.set_position(position).is_err() { break; }
            ticks = ticks.wrapping_add(1);
        }
        if ROAM_EPOCH.load(Ordering::Relaxed) == epoch {
            stop_roaming();
            let _ = window.emit("companion:roam-stopped", ());
        }
    });
    Ok(())
}

// 固定本地页面、固定窗口属性；不向前端开放任意 URL / 任意窗口创建权限。
#[tauri::command]
pub async fn desktop_companion_action(window: WebviewWindow, action: String) -> Result<(), String> {
    let app = window.app_handle();
    match (window.label(), action.as_str()) {
        ("main", "open") => {
            if let Some(pet) = app.get_webview_window("companion") {
                return pet.show().map_err(|e| e.to_string());
            }
            // 精灵沿用默认 WebView2 数据目录，且与主窗口一样保留 --in-process-gpu 以避免白屏。
            // 该参数会让 WebView2 不落盘 Local Storage；会话与偏好改走 persistent_kv 原生文件。
            let pet = WebviewWindowBuilder::new(app, "companion", WebviewUrl::App("index.html?companion=desktop".into()))
                .title("CodeGhost 桌面精灵")
                .inner_size(220.0, 240.0)
                .decorations(false)
                .devtools(false)
                .shadow(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .focused(false);
            #[cfg(not(target_os = "macos"))]
            let pet = pet.transparent(true).background_color(tauri::webview::Color(0, 0, 0, 0));
            #[cfg(target_os = "macos")]
            let pet = pet.background_color(tauri::webview::Color(24, 28, 35, 255));
            #[cfg(windows)]
            let pet = pet.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI --disable-gpu --disable-gpu-compositing --in-process-gpu");
            let pet = pet.build().map_err(|e| e.to_string())?;
            #[cfg(windows)]
            crate::context_menu::install(&pet).map_err(|error| error.to_string())?;
            if let Some(monitor) = window.current_monitor().map_err(|e| e.to_string())? {
                let area = monitor.work_area();
                let size = pet.outer_size().map_err(|e| e.to_string())?;
                let x = area.position.x + area.size.width.saturating_sub(size.width + 24) as i32;
                let y = area.position.y + area.size.height.saturating_sub(size.height + 24) as i32;
                pet.set_position(tauri::PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        ("companion", "roam-start") => start_roaming(window.clone()),
        ("companion", "roam-stop") => { stop_roaming(); Ok(()) }
        ("companion", "drag") => { stop_roaming(); window.start_dragging().map_err(|e| e.to_string()) }
        ("companion", "return") => {
            stop_roaming();
            if let Some(main) = app.get_webview_window("main") {
                main.unminimize().map_err(|e| e.to_string())?;
                main.show().map_err(|e| e.to_string())?;
                main.set_focus().map_err(|e| e.to_string())?;
            }
            window.close().map_err(|e| e.to_string())
        }
        ("companion", "close") => { stop_roaming(); window.close().map_err(|e| e.to_string()) }
        _ => Err("不允许的桌面精灵操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::{horizontal_step, edge_step};

    #[test]
    fn edge_route_climbs_and_visits_all_corners_without_leaving_work_area() {
        let mut position = (-1200, 200);
        let mut target = 0;
        let mut corners = [false; 4];
        let mut climbed = false;
        for _ in 0..10000 {
            let (next, arrived, movement) = edge_step(position, (-1920, -200), (1920, 1080), (220, 240), target, 5);
            assert!((-1920..=-220).contains(&next.0));
            assert!((-200..=640).contains(&next.1));
            assert!((next.0 - position.0).abs() <= 5 && (next.1 - position.1).abs() <= 5);
            climbed |= movement == "climb" && next.1 != position.1;
            position = next;
            if arrived { corners[target as usize] = true; target = (target + 1) % 4; }
        }
        assert!(corners.into_iter().all(|visited| visited));
        assert!(climbed);
    }

    #[test]
    fn edge_route_clamps_extremes_degenerate_areas_and_outside_positions() {
        for target in 0..8 {
            let (next, _, _) = edge_step((i32::MIN, i32::MIN), (i32::MAX - 4, i32::MAX - 4), (u32::MAX, u32::MAX), (220, 240), target, i32::MAX);
            assert!(next.0 >= i32::MAX - 4 && next.1 >= i32::MAX - 4);
            let (next, arrived, _) = edge_step((100, 200), (-50, -70), (100, 100), (220, 240), target, -4);
            assert_eq!(next, (-50, -70));
            assert!(arrived);
        }
    }

    #[test]
    fn roaming_stays_inside_work_area_and_turns_at_edges() {
        assert_eq!(horizontal_step(99, 0, 320, 220, 3), (100, -3));
        assert_eq!(horizontal_step(1, 0, 320, 220, -3), (0, 3));
        assert_eq!(horizontal_step(50, 0, 320, 220, 3), (53, 3));
        assert_eq!(horizontal_step(-1600, -1920, 1920, 220, -3), (-1603, -3));
        assert_eq!(horizontal_step(50, -100, 100, 220, 3), (-100, 3));
        assert_eq!(horizontal_step(i32::MAX, i32::MAX - 4, u32::MAX, 220, 3), (i32::MAX, -3));
    }

    #[test]
    fn long_walk_is_bounded_for_both_directions() {
        let mut position = -1000;
        let mut step = 5;
        for _ in 0..10000 {
            (position, step) = horizontal_step(position, -1280, 1280, 330, step);
            assert!((-1280..=-330).contains(&position));
            assert_eq!(step.abs(), 5);
        }
    }
}
