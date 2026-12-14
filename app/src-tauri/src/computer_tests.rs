//! 仅创建本测试自己的窗口；不枚举或输入用户业务应用，不调用模型。
#[cfg(windows)]
#[test]
fn computer_tests_native_window_observe_input_ticket_takeover_and_revoke() {
    use crate::{computer::{ComputerRequest, operate}, execution_mode::ExecutionMode, run_access::RunAccessRequest, workspace::WorkspaceState};
    use windows_sys::Win32::{Foundation::*, UI::{WindowsAndMessaging::*, Input::KeyboardAndMouse::*}};
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let thread = std::thread::spawn(move || unsafe {
        let wide = |value: &str| value.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
        let class = wide("STATIC"); let label = wide("CodeGhost isolated computer test");
        let hwnd = CreateWindowExW(0, class.as_ptr(), label.as_ptr(), WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            160, 160, 640, 420, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null());
        assert!(!hwnd.is_null());
        let edit_class = wide("EDIT"); let empty = wide("");
        let edit = CreateWindowExW(0, edit_class.as_ptr(), empty.as_ptr(), WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT as u32,
            24, 24, 400, 40, hwnd, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null());
        assert!(!edit.is_null());
        ShowWindow(hwnd, SW_SHOW); SetWindowPos(hwnd, HWND_TOPMOST, 160, 160, 640, 420, SWP_SHOWWINDOW);
        BringWindowToTop(hwnd); SetForegroundWindow(hwnd); SetFocus(edit);
        sender.send((hwnd as usize, edit as usize)).unwrap();
        let mut message: MSG = std::mem::zeroed();
        loop {
            while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message); DispatchMessageW(&message);
            }
            if IsWindow(hwnd) == 0 { break; }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    });
    let (hwnd, edit) = receiver.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
    struct WindowGuard(usize);
    impl Drop for WindowGuard { fn drop(&mut self) { unsafe { PostMessageW(self.0 as HWND, WM_CLOSE, 0, 0); } } }
    let guard = WindowGuard(hwnd);
    let root = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(root.path().into());
    let inventory = workspace.computer_inventory().unwrap();
    let target = inventory.windows.iter().find(|item| item.title == "CodeGhost isolated computer test").unwrap();
    assert!(operate(&workspace, Some(ExecutionMode::Fullauto), ComputerRequest::Observe).is_err());
    let request = RunAccessRequest { workspace_path: root.path().to_string_lossy().into_owned(), run_id: "computer-native-fixture".into(),
        execution_mode: ExecutionMode::Fullauto, access_scope: "machine".into(), read_only: false, computer: true, computer_target: Some(target.id.clone()) };
    let token = workspace.begin_run_access(&request).unwrap();
    let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
    let first = match operate(&workspace, Some(mode), ComputerRequest::Observe) {
        Ok(observed) => observed,
        Err(error) if error.contains("被其他窗口遮挡") => {
            // 生产保护必须真实阻止，不关闭隐私屏幕或改变校验来取得输入证据。
            let outcome = serde_json::json!({"status":"blocked","observation":"blocked","nativeInput":"not_run","reason":error,
                "protection":"目标被遮挡时未截图、未输入；停止撤销可用","runId":"computer-native-fixture"});
            if let Ok(path) = std::env::var("CODEGHOST_COMPUTER_EVIDENCE") {
                std::fs::write(std::path::Path::new(&path).with_extension("json"), serde_json::to_vec_pretty(&outcome).unwrap()).unwrap();
            }
            println!("{outcome}");
            workspace.revoke_run_access(&token).unwrap();
            assert!(operate(&workspace, Some(mode), ComputerRequest::Observe).is_err());
            drop(guard); thread.join().unwrap(); return;
        }
        Err(error) => panic!("电脑操作观察意外失败：{error}"),
    };
    assert!(first.width > 100 && first.height > 100 && !first.image_base64.is_empty());
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(&first.image_base64).unwrap();
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    if let Ok(path) = std::env::var("CODEGHOST_COMPUTER_EVIDENCE") { std::fs::write(path, &bytes).unwrap(); }
    let second = operate(&workspace, Some(mode), ComputerRequest::Click { observation_id: first.observation_id.clone(), x: 80, y: 42, right: false }).unwrap();
    assert!(operate(&workspace, Some(mode), ComputerRequest::Text { observation_id: first.observation_id, text: "must-not-replay".into() }).is_err());
    let second = operate(&workspace, Some(mode), ComputerRequest::Observe).unwrap_or(second);
    let third = operate(&workspace, Some(mode), ComputerRequest::Text { observation_id: second.observation_id, text: "CodeGhost 123".into() }).unwrap();
    let mut buffer = [0u16; 128];
    unsafe { SendMessageW(edit as HWND, WM_GETTEXT, buffer.len(), buffer.as_mut_ptr() as LPARAM); }
    assert_eq!(String::from_utf16_lossy(&buffer).trim_end_matches('\0'), "CodeGhost 123");
    assert_ne!(third.observation_id, "");
    workspace.revoke_run_access(&token).unwrap();
    assert!(operate(&workspace, Some(mode), ComputerRequest::Observe).is_err());
    assert!(!workspace.run_access_active(&token));
    let token = workspace.begin_run_access(&request).unwrap();
    let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
    let observed = operate(&workspace, Some(mode), ComputerRequest::Observe).unwrap();
    let key = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0x77, wScan: 0, dwFlags: 0, time: 0, dwExtraInfo: 0 } } };
    unsafe { SendInput(1, &key, std::mem::size_of::<INPUT>() as i32); }
    let mut release = key; unsafe { release.Anonymous.ki.dwFlags = KEYEVENTF_KEYUP; }
    std::thread::sleep(std::time::Duration::from_millis(70));
    unsafe { SendInput(1, &release, std::mem::size_of::<INPUT>() as i32); }
    assert!(!workspace.run_access_active(&token), "F8必须撤销当轮授权");
    assert!(operate(&workspace, Some(mode), ComputerRequest::Text { observation_id: observed.observation_id, text: "blocked".into() }).is_err());
    drop(guard); thread.join().unwrap();
}
