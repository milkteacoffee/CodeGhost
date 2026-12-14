use super::*;
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::{
        EnumThreadWindows, GetClassNameW, PostMessageW, ShowWindow, IDCANCEL, IDRETRY, SW_HIDE,
        WM_COMMAND,
    },
};

unsafe extern "system" fn answer_dialog(window: HWND, parameter: LPARAM) -> i32 {
    let mut class = [0u16; 32];
    let count = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
    if String::from_utf16_lossy(&class[..count as usize]) == "#32770" {
        ShowWindow(window, SW_HIDE);
        PostMessageW(window, WM_COMMAND, parameter as usize, 0);
    }
    1
}

#[test]
fn native_startup_failure_dialog_supports_retry_and_cancel() {
    for (answer, expected) in [(IDRETRY, true), (IDCANCEL, false)] {
        let (thread_sender, thread_receiver) = mpsc::sync_channel(1);
        let (result_sender, result_receiver) = mpsc::sync_channel(1);
        let worker = thread::spawn(move || {
            thread_sender.send(unsafe { GetCurrentThreadId() }).unwrap();
            result_sender
                .send(confirm_retry("独立测试：运行目录检查超时"))
                .unwrap();
        });
        let identifier = thread_receiver
            .recv_timeout(Duration::from_secs(2))
            .unwrap();
        let started = Instant::now();
        let result = loop {
            unsafe {
                EnumThreadWindows(identifier, Some(answer_dialog), answer as LPARAM);
            }
            if let Ok(result) = result_receiver.try_recv() {
                break result;
            }
            assert!(
                started.elapsed() < Duration::from_secs(2),
                "独立原生重试窗口未响应"
            );
            thread::sleep(Duration::from_millis(10));
        };
        worker.join().unwrap();
        assert_eq!(result, expected);
    }
}
