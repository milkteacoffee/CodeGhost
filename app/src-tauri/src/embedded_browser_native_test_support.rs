use super::super::*;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
};
use tauri::Manager;
use webview2_com::{CapturePreviewCompletedHandler, ExecuteScriptCompletedHandler};

pub(super) fn external_failure_without_launch(app: &AppHandle, owner: &str) {
    struct RestoreSystemRoot(Option<std::ffi::OsString>);
    impl Drop for RestoreSystemRoot {
        fn drop(&mut self) {
            if let Some(value) = self.0.take() {
                std::env::set_var("SystemRoot", value);
            } else {
                std::env::remove_var("SystemRoot");
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../.dgb-local/embedded-browser-20261103/native-data");
    let empty = tempfile::tempdir_in(root).unwrap();
    let restore = RestoreSystemRoot(std::env::var_os("SystemRoot"));
    std::env::set_var("SystemRoot", empty.path());
    let request = BrowserRequest {
        owner: owner.into(),
        action: BrowserAction::External,
        url: Some("https://example.test/".into()),
        bounds: None,
        visible: false,
    };
    let result = tauri::async_runtime::block_on(crate::embedded_browser::embedded_browser_command(
        app.get_webview_window("main").unwrap(),
        request,
    ));
    drop(restore);
    assert!(
        result.is_err(),
        "没有系统启动器时不能启动或降级到其他浏览器"
    );
}

pub(super) fn capture(app: &AppHandle) {
    let Some(path) = std::env::var_os("CODEGHOST_NATIVE_BROWSER_SCREENSHOT") else {
        return;
    };
    capture_to(app, path);
}

fn capture_to(app: &AppHandle, path: std::ffi::OsString) {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |_| unsafe {
            use windows::Win32::System::Com::{
                StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STREAM_SEEK_SET,
            };
            let core = SESSION
                .with_borrow(|slot| {
                    slot.values()
                        .find(|tab| tab.snapshot.visible)
                        .and_then(|session| session.core.clone())
                })
                .unwrap();
            let stream = CreateStreamOnHGlobal(Default::default(), true).unwrap();
            let captured = stream.clone();
            core.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |error| {
                    error?;
                    let mut metadata = Default::default();
                    captured.Stat(&mut metadata, STATFLAG_NONAME)?;
                    let mut bytes = vec![0u8; metadata.cbSize as usize];
                    let mut read = 0;
                    captured.Seek(0, STREAM_SEEK_SET, None)?;
                    captured
                        .Read(
                            bytes.as_mut_ptr().cast(),
                            bytes.len() as u32,
                            Some(&mut read),
                        )
                        .ok()?;
                    bytes.truncate(read as usize);
                    let _ = sender.send(bytes);
                    Ok(())
                })),
            )
            .unwrap();
        })
        .unwrap();
    let bytes = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
    assert!(bytes.starts_with(b"\x89PNG"));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .unwrap();
    file.write_all(&bytes).unwrap();
}

pub(super) fn assert_native_surface_visible(app: &AppHandle) {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |platform| unsafe {
            use windows_sys::Win32::{
                Foundation::{POINT, RECT},
                UI::WindowsAndMessaging::{
                    ChildWindowFromPointEx, GetWindowRect, IsWindowVisible, CWP_SKIPINVISIBLE,
                },
            };
            let mut parent = HWND::default();
            platform.controller().ParentWindow(&mut parent).unwrap();
            let bounds = SESSION
                .with_borrow(|slot| {
                    slot.values()
                        .find(|tab| tab.snapshot.visible)
                        .and_then(|session| session.bounds.clone())
                })
                .unwrap();
            let target = ChildWindowFromPointEx(
                parent.0,
                POINT {
                    x: bounds.x + bounds.width / 2,
                    y: bounds.y + bounds.height / 2,
                },
                CWP_SKIPINVISIBLE,
            );
            let mut rectangle: RECT = std::mem::zeroed();
            let found = GetWindowRect(target, &mut rectangle) != 0;
            let visible = IsWindowVisible(target) != 0;
            let _ = sender.send((
                found,
                visible,
                rectangle.right - rectangle.left,
                rectangle.bottom - rectangle.top,
                bounds.width,
                bounds.height,
            ));
        })
        .unwrap();
    let result = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
    assert_eq!(
        result,
        (true, true, result.4, result.5, result.4, result.5),
        "浏览器内容必须在主窗口实际命中，不能只核对离屏CapturePreview：{result:?}"
    );
}

pub(super) fn fixture_server() -> (String, Arc<AtomicBool>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let stopped = Arc::new(AtomicBool::new(false));
    let ending = stopped.clone();
    let worker = thread::Builder::new().name("website-fixture-http".into()).spawn(move || {
        while !ending.load(Ordering::Relaxed) {
            let Ok((mut stream, _)) = listener.accept() else { thread::sleep(Duration::from_millis(10)); continue; };
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            stream.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut buffer = [0; 8192]; let Ok(count) = stream.read(&mut buffer) else { continue; };
            let request = String::from_utf8_lossy(&buffer[..count]);
            let target = request.split_whitespace().nth(1).unwrap_or("/");
            if target == "/broken" { continue; }
            if target == "/outside-origin" {
                let _ = stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/outside\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }
            if target == "/delayed.svg" {
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(3));
                    let body = "<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'></svg>";
                    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: image/svg+xml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = stream.write_all(response.as_bytes());
                });
                continue;
            }
            let (headers, body) = if target == "/download" {
                ("Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=synthetic.txt\r\n", "synthetic-download".into())
            } else {
                let title = match target { "/two" => "Website Two", "/slow-document" => "Slow Website", _ => "Website One" };
                let resource = if target == "/slow-document" { "<img src='/delayed.svg' alt='slow resource'>" } else { "" };
                ("Content-Type: text/html; charset=utf-8\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n",
                    format!("<!doctype html><html><meta charset='UTF-8'><title>{title}</title><body><h1>{title}</h1><p>隔离原生浏览器验证</p><a href='/two'>Next page</a>{resource}</body></html>"))
            };
            let response = format!("HTTP/1.1 200 OK\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(response.as_bytes());
        }
    }).unwrap();
    (origin, stopped, worker)
}

pub(super) fn public_website_check(app: &AppHandle) {
    if std::env::var("CODEGHOST_NATIVE_BROWSER_PUBLIC_CHECK").as_deref() != Ok("1") {
        return;
    }
    let owner = "native-public-website-owner";
    app.get_webview_window("main").unwrap().show().unwrap();
    ask(
        app,
        owner,
        BrowserAction::Navigate,
        Some("https://www.baidu.com/".into()),
        false,
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let snapshot = ask(app, owner, BrowserAction::Layout, None, true);
        assert_ne!(
            snapshot.phase,
            BrowserPhase::Error,
            "公网网页加载失败：{snapshot:?}"
        );
        if matches!(
            snapshot.phase,
            BrowserPhase::Interactive | BrowserPhase::Ready
        ) {
            assert!(!snapshot.title.is_empty(), "真实公网标题必须存在");
            break;
        }
        assert!(Instant::now() < deadline, "公网网页未能显示：{snapshot:?}");
        thread::sleep(Duration::from_millis(100));
    }
    assert_native_surface_visible(app);
    let length = evaluate(app, "document.body.innerText.trim().length", true);
    assert!(
        length.as_u64().unwrap_or_default() > 20,
        "公网网页正文不能空白"
    );
    if let Some(path) = std::env::var_os("CODEGHOST_NATIVE_BROWSER_PUBLIC_SCREENSHOT") {
        capture_to(app, path);
    }
    ask(app, owner, BrowserAction::Close, None, false);
    app.get_webview_window("main").unwrap().hide().unwrap();
    println!("NATIVE_PUBLIC_WEBSITE_OK: Baidu HTTPS/文档正文/实际宿主命中；未提交搜索词或登录");
}

pub(super) fn ask(
    app: &AppHandle,
    owner: &str,
    action: BrowserAction,
    url: Option<String>,
    visible: bool,
) -> BrowserSnapshot {
    let main = app
        .get_webview_window("main")
        .expect("原生浏览器不能破坏主窗口身份");
    let request = BrowserRequest {
        owner: owner.into(),
        action,
        url,
        bounds: if visible {
            Some(BrowserBounds {
                x: 600,
                y: 150,
                width: 500,
                height: 550,
            })
        } else {
            None
        },
        visible,
    };
    tauri::async_runtime::block_on(crate::embedded_browser::embedded_browser_command(
        main, request,
    ))
    .unwrap()
}

pub(super) fn until(
    app: &AppHandle,
    owner: &str,
    condition: impl Fn(&BrowserSnapshot) -> bool,
) -> BrowserSnapshot {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let snapshot = ask(app, owner, BrowserAction::Snapshot, None, false);
        if condition(&snapshot) {
            return snapshot;
        }
        assert!(Instant::now() < deadline, "网页等待超时：{snapshot:?}");
        thread::sleep(Duration::from_millis(50));
    }
}

pub(super) fn evaluate_for(app: &AppHandle, owner: &str, script: &str) -> serde_json::Value {
    evaluate_page(app, script, true, Some(owner.to_owned()))
}

pub(super) fn evaluate(app: &AppHandle, script: &str, guest: bool) -> serde_json::Value {
    evaluate_page(app, script, guest, None)
}

fn evaluate_page(
    app: &AppHandle,
    script: &str,
    guest: bool,
    owner: Option<String>,
) -> serde_json::Value {
    let (sender, receiver) = std::sync::mpsc::channel();
    let script = script.to_string();
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |platform| unsafe {
            let core = if guest {
                SESSION
                    .with_borrow(|slot| {
                        let tab = match &owner {
                            Some(owner) => slot.get(owner),
                            None if slot.len() == 1 => slot.values().next(),
                            None => slot.values().find(|tab| tab.snapshot.visible),
                        };
                        tab.and_then(|session| session.core.clone())
                    })
                    .unwrap()
            } else {
                platform.controller().CoreWebView2().unwrap()
            };
            core.ExecuteScript(
                &HSTRING::from(script),
                &ExecuteScriptCompletedHandler::create(Box::new(move |error, value| {
                    let _ = sender.send(error.map(|_| value));
                    Ok(())
                })),
            )
            .unwrap();
        })
        .unwrap();
    serde_json::from_str(
        &receiver
            .recv_timeout(Duration::from_secs(8))
            .unwrap()
            .unwrap(),
    )
    .unwrap()
}
