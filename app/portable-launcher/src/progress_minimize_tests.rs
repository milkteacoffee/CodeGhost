use super::*;
use std::time::Duration;

#[test]
fn title_bar_and_system_menu_offer_minimize_without_resizing() {
    let prepared = ProgressWindow::create_hidden().unwrap();
    let style = unsafe { GetWindowLongW(prepared.window, GWL_STYLE) } as u32;
    assert_ne!(style & WS_MINIMIZEBOX, 0);
    assert_ne!(style & WS_SYSMENU, 0);
    assert_eq!(style & (WS_MAXIMIZEBOX | WS_THICKFRAME), 0);
    let menu = unsafe { GetSystemMenu(prepared.window, 0) };
    assert!(!menu.is_null());
    let state = unsafe { GetMenuState(menu, SC_MINIMIZE, MF_BYCOMMAND) };
    assert_ne!(state, u32::MAX);
    assert_eq!(state & (MF_DISABLED | MF_GRAYED), 0);
}

#[test]
fn repeated_minimize_and_restore_preserve_window_and_latest_progress() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    let window = prepared.window;
    for done in 1..=3 {
        unsafe {
            SendMessageW(window, WM_SYSCOMMAND, SC_MINIMIZE as usize, 0);
        }
        assert_ne!(unsafe { IsIconic(window) }, 0);
        prepared.update("正在校验缓存", done, 3).unwrap();
        assert_ne!(unsafe { IsIconic(window) }, 0);
        assert_ne!(unsafe { IsWindow(window) }, 0);
        unsafe {
            SendMessageW(window, WM_SYSCOMMAND, SC_RESTORE as usize, 0);
        }
        prepared.update("正在校验缓存", done, 3).unwrap();
        assert_eq!(unsafe { IsIconic(window) }, 0);
        assert_eq!(prepared.window, window);
        assert_eq!(prepared.last, format!("正在校验缓存 · {}%", done * 100 / 3));
    }
    let mut text = [0u16; 64];
    let copied = unsafe {
        GetWindowTextW(
            prepared.content.as_ref().unwrap().status,
            text.as_mut_ptr(),
            text.len() as i32,
        )
    };
    assert_eq!(
        String::from_utf16_lossy(&text[..copied as usize]),
        "正在校验缓存 · 100%"
    );
}

#[test]
fn minimized_window_keeps_background_preparation_running_without_reopening() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    unsafe {
        SendMessageW(prepared.window, WM_SYSCOMMAND, SC_MINIMIZE as usize, 0);
    }
    let result = crate::startup::wait(
        |progress| {
            progress("后台核验", 1, 2)?;
            std::thread::sleep(Duration::from_millis(40));
            progress("后台核验", 2, 2)?;
            Ok(42)
        },
        &mut |frame| {
            prepared.update(&frame.status.phase, frame.status.done, frame.status.total)?;
            assert_ne!(unsafe { IsIconic(prepared.window) }, 0);
            Ok(())
        },
        Duration::from_secs(2),
    );
    assert_eq!(result.unwrap(), 42);
    assert_eq!(prepared.last, "后台核验 · 100%");
}

#[test]
fn minimized_preparation_can_exceed_idle_budget_while_making_real_progress() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    unsafe {
        SendMessageW(prepared.window, WM_SYSCOMMAND, SC_MINIMIZE as usize, 0);
    }
    let result = crate::startup::wait_with_limits(
        |progress| {
            for done in 0..8 {
                progress("后台准备", done, 8)?;
                std::thread::sleep(Duration::from_millis(40));
            }
            Ok(42)
        },
        &mut |frame| {
            prepared.update(&frame.status.phase, frame.status.done, frame.status.total)?;
            assert_ne!(unsafe { IsIconic(prepared.window) }, 0);
            Ok(())
        },
        Duration::from_millis(150),
        Duration::from_secs(2),
    );
    assert_eq!(result.unwrap(), 42);
    assert_ne!(unsafe { IsIconic(prepared.window) }, 0);
}

#[test]
fn closing_minimized_window_still_cancels_startup() {
    let mut prepared = ProgressWindow::create_hidden().unwrap();
    unsafe {
        SendMessageW(prepared.window, WM_SYSCOMMAND, SC_MINIMIZE as usize, 0);
    }
    assert_ne!(unsafe { IsIconic(prepared.window) }, 0);
    unsafe {
        SendMessageW(prepared.window, WM_SYSCOMMAND, SC_CLOSE as usize, 0);
    }
    assert_eq!(unsafe { IsWindow(prepared.window) }, 0);
    assert!(prepared
        .update("不得继续启动", 0, 0)
        .unwrap_err()
        .contains("已取消"));
}

#[test]
fn minimized_window_accepts_timely_work_after_message_handling_delay() {
    use std::sync::mpsc;

    let mut prepared = ProgressWindow::create_hidden().unwrap();
    let window = prepared.window;
    let (release, blocked) = mpsc::sync_channel(1);
    let (completed, completion) = mpsc::sync_channel(1);
    let mut delayed = false;
    assert_ne!(
        unsafe { PostMessageW(window, WM_SYSCOMMAND, SC_MINIMIZE as usize, 0) },
        0
    );
    let result = crate::startup::wait(
        move |progress| {
            blocked.recv_timeout(Duration::from_secs(2)).unwrap();
            progress("后台核验完成", 2, 2)?;
            completed.send(()).unwrap();
            Ok(42)
        },
        &mut |frame| {
            prepared.update(&frame.status.phase, frame.status.done, frame.status.total)?;
            assert_ne!(unsafe { IsIconic(window) }, 0);
            assert_eq!(prepared.window, window);
            if !delayed {
                delayed = true;
                release.send(()).unwrap();
                completion.recv_timeout(Duration::from_secs(2)).unwrap();
                std::thread::sleep(Duration::from_millis(450));
            }
            Ok(())
        },
        Duration::from_millis(300),
    );
    assert_eq!(result.unwrap(), 42);
    assert_eq!(prepared.last, "后台核验完成 · 100%");
}
