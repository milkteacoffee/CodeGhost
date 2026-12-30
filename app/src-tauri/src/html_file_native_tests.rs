use super::*;
use std::{sync::mpsc, thread};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use webview2_com::CoTaskMemPWSTR;
use windows::core::PWSTR;

fn journey(app: &AppHandle) {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    server.set_nonblocking(true).unwrap();
    let owner = "01020304-1234-1234-1234-123456789012";
    let send = |owner: &str, request| {
        tauri::async_runtime::block_on(crate::html_file_runtime::html_file_preview(
            app.get_webview_window("main").unwrap(),
            owner.into(),
            request,
        ))
    };
    let bounds = BrowserBounds {
        x: 16,
        y: 30,
        width: 400,
        height: 350,
    };
    let html = format!(
        r#"<canvas></canvas><script>
        const ctx = document.querySelector('canvas').getContext('2d');
        ctx.fillRect(0,0,10,10);
        document.title = [ctx.getImageData(1,1,1,1).data[3], typeof window.__TAURI_INTERNALS__, location.href].join('|');
        fetch('http://{}/test').catch(() => document.title += '|blocked');
    </script>"#,
        server.local_addr().unwrap()
    );
    send(
        owner,
        PreviewAction::Start {
            html,
            bounds: bounds.clone(),
        },
    )
    .unwrap();
    let until = Instant::now() + Duration::from_secs(10);
    while send(
        owner,
        PreviewAction::Layout {
            bounds: Some(bounds.clone()),
        },
    )
    .unwrap()
        != "ready"
    {
        assert!(Instant::now() < until, "交互预览加载超时");
        thread::sleep(Duration::from_millis(100));
    }
    send("abcdefab-abcd-abcd-abcd-0123456789ab", PreviewAction::Close).unwrap();
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let title = ACTIVE.with_borrow(|slot| unsafe {
            let core = slot.as_ref()?.controller.as_ref()?.CoreWebView2().ok()?;
            let mut title = PWSTR::null();
            core.DocumentTitle(&mut title).ok()?;
            Some(CoTaskMemPWSTR::from(title).to_string())
        });
        let _ = tx.send(title);
    })
    .unwrap();
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap().as_deref(),
        Some("255|undefined|about:blank|blocked")
    );
    assert_eq!(
        server.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    send(owner, PreviewAction::Close).unwrap();
    assert!(send(
        owner,
        PreviewAction::Layout {
            bounds: Some(bounds)
        }
    )
    .is_err());
}

#[test]
#[ignore = "requires WebView2 and a Windows message loop"]
fn isolated_html_canvas() {
    let data = tempfile::tempdir().unwrap();
    let directory = data.path().join("preview-test");
    let (tx, rx) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .setup(move |app| {
            WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .inner_size(800.0, 600.0)
            .visible(false)
            .data_directory(directory)
            .build()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let result =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| journey(&handle)));
                let _ = tx.send(result);
                let end = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    close();
                    end.exit(0);
                });
            });
            Ok(())
        })
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    app.run_return(|_, _| {});
    if let Err(cause) = rx.recv().unwrap() {
        std::panic::resume_unwind(cause);
    }
}
