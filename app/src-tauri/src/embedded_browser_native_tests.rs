use super::*;
use std::{
    sync::{atomic::Ordering, Arc, Mutex},
    thread,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
#[path = "embedded_browser_restore_tests.rs"]
mod restore;
#[path = "embedded_browser_native_test_support.rs"]
mod support;
#[path = "embedded_browser_tab_journeys.rs"]
mod tab_journeys;
#[path = "embedded_browser_visual_journeys.rs"]
mod visual;
use support::{
    ask, assert_native_surface_visible, capture, evaluate, external_failure_without_launch,
    fixture_server, public_website_check, until,
};

fn journeys(app: &AppHandle, origin: &str) {
    let owner = "native-synthetic-owner";
    let main_deadline = Instant::now() + Duration::from_secs(10);
    let main_ready = format!(
        "document.readyState === 'complete' && location.href === {}",
        serde_json::to_string(&format!("{origin}/host")).unwrap()
    );
    while evaluate(app, &main_ready, false) != true {
        assert!(Instant::now() < main_deadline);
        thread::sleep(Duration::from_millis(50));
    }
    evaluate(
        app,
        "document.cookie='mainOnly=synthetic';localStorage.setItem('mainOnly','synthetic')",
        false,
    );
    assert_eq!(
        evaluate(
            app,
            "[document.cookie,localStorage.getItem('mainOnly')]",
            false
        ),
        serde_json::json!(["mainOnly=synthetic", "synthetic"])
    );
    ask(
        app,
        owner,
        BrowserAction::Navigate,
        Some(format!("{origin}/one")),
        false,
    );
    until(app, owner, |view| {
        view.phase == BrowserPhase::Ready && view.title == "Website One"
    });
    assert_eq!(evaluate(app, "[typeof window.__TAURI_INTERNALS__,typeof window.__TAURI__,document.cookie,localStorage.getItem('mainOnly')]", true),
        serde_json::json!(["undefined", "undefined", "", null]));
    evaluate(
        app,
        "document.cookie='guestOnly=synthetic';localStorage.setItem('guestOnly','synthetic')",
        true,
    );
    ask(
        app,
        owner,
        BrowserAction::Navigate,
        Some(format!("{origin}/two")),
        false,
    );
    until(app, owner, |view| {
        view.phase == BrowserPhase::Ready && view.title == "Website Two" && view.can_go_back
    });
    ask(app, owner, BrowserAction::Back, None, false);
    until(app, owner, |view| {
        view.phase == BrowserPhase::Ready && view.title == "Website One" && view.can_go_forward
    });
    ask(app, owner, BrowserAction::Forward, None, false);
    until(app, owner, |view| {
        view.phase == BrowserPhase::Ready && view.title == "Website Two"
    });
    evaluate(app, "window.beforeReload=true", true);
    ask(app, owner, BrowserAction::Reload, None, false);
    until(app, owner, |view| {
        view.phase == BrowserPhase::Ready
            && evaluate(
                app,
                "window.beforeReload === undefined && document.readyState === 'complete'",
                true,
            ) == true
    });
    ask(app, owner, BrowserAction::Layout, None, true);
    assert!(ask(app, owner, BrowserAction::Snapshot, None, false).visible);
    app.get_webview_window("main")
        .unwrap()
        .with_webview(|_| hide())
        .unwrap();
    until(app, owner, |view| !view.visible);
    ask(app, owner, BrowserAction::Layout, None, true);
    external_failure_without_launch(app, owner);
    ask(app, "stale-native-owner", BrowserAction::Close, None, false);
    assert_eq!(
        ask(app, owner, BrowserAction::Snapshot, None, false).title,
        "Website Two"
    );
    ask(app, owner, BrowserAction::Layout, None, false);
    assert!(!ask(app, owner, BrowserAction::Snapshot, None, false).visible);
    tab_journeys::check_tabs(app, owner, origin);
    restore::check_window_restore(app, owner);
    visual::journeys(app, owner, &format!("{origin}/two"));
    evaluate(app, &format!("window.open('{origin}/one');true"), true);
    let popup = until(app, owner, |view| view.popup_url.is_some());
    assert_eq!(popup.popup_url, Some(format!("{origin}/one")));
    evaluate(app, "(()=>{const anchor=document.createElement('a');anchor.href='/download';document.body.append(anchor);anchor.click();return true})()", true);
    until(app, owner, |view| {
        view.notice
            .as_deref()
            .is_some_and(|value| value.contains("不自动下载"))
    });
    app.get_webview_window("main").unwrap().show().unwrap();
    ask(app, owner, BrowserAction::Layout, None, true);
    assert_native_surface_visible(app);
    capture(app);
    evaluate(app, "window.permissionResult=0;navigator.geolocation.getCurrentPosition(()=>{window.permissionResult=99},failure=>{window.permissionResult=failure.code});true", true);
    let permission_deadline = Instant::now() + Duration::from_secs(5);
    while evaluate(app, "window.permissionResult", true) == 0 {
        assert!(Instant::now() < permission_deadline, "定位权限没有拒绝");
        thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(evaluate(app, "window.permissionResult", true), 1);
    app.get_webview_window("main").unwrap().hide().unwrap();
    let main = app.get_webview_window("main").unwrap();
    for mut invalid in [
        BrowserRequest {
            owner: owner.into(),
            action: BrowserAction::Navigate,
            url: Some("file:///C:/Windows/not-a-real-test-file".into()),
            bounds: None,
            visible: false,
        },
        BrowserRequest {
            owner: owner.into(),
            action: BrowserAction::Layout,
            url: None,
            bounds: None,
            visible: true,
        },
    ] {
        assert!(
            tauri::async_runtime::block_on(crate::embedded_browser::embedded_browser_command(
                main.clone(),
                invalid.clone()
            ))
            .is_err()
        );
        invalid.owner = "bad".into();
        assert!(
            tauri::async_runtime::block_on(crate::embedded_browser::embedded_browser_command(
                main.clone(),
                invalid
            ))
            .is_err()
        );
    }
    main.with_webview(move |_| unsafe {
        let core = SESSION
            .with_borrow(|slot| slot.get(owner).and_then(|session| session.core.clone()))
            .unwrap();
        core.Navigate(&HSTRING::from("file:///C:/Windows/not-a-real-test-file"))
            .unwrap();
    })
    .unwrap();
    until(app, owner, |view| {
        view.notice
            .as_deref()
            .is_some_and(|value| value.contains("已阻止"))
    });
    ask(
        app,
        owner,
        BrowserAction::Navigate,
        Some(format!("{origin}/broken")),
        false,
    );
    until(app, owner, |view| view.phase == BrowserPhase::Error);
    ask(
        app,
        owner,
        BrowserAction::Navigate,
        Some(format!("{origin}/one")),
        false,
    );
    until(app, owner, |view| view.phase == BrowserPhase::Ready);
    evaluate(app, "(()=>{const frame=document.createElement('iframe');frame.src='http://tauri.localhost/';document.body.append(frame);return true})()", true);
    until(app, owner, |view| {
        view.notice
            .as_deref()
            .is_some_and(|value| value.contains("框架"))
    });
    ask(app, owner, BrowserAction::Stop, None, false);
    assert_eq!(
        ask(app, owner, BrowserAction::Snapshot, None, false).phase,
        BrowserPhase::Stopped
    );
    ask(app, owner, BrowserAction::Layout, None, true);
    thread::sleep(Duration::from_secs(4));
    assert!(!ask(app, owner, BrowserAction::Snapshot, None, false).visible);
    ask(app, owner, BrowserAction::Close, None, false);
    assert_eq!(
        ask(app, owner, BrowserAction::Snapshot, None, false).phase,
        BrowserPhase::Idle
    );
    let next = "native-second-owner";
    ask(
        app,
        next,
        BrowserAction::Navigate,
        Some(format!("{origin}/slow-document")),
        false,
    );
    until(app, next, |view| view.phase == BrowserPhase::Interactive);
    assert_eq!(
        evaluate(app, "document.querySelector('h1').textContent", true),
        "Slow Website"
    );
    assert_eq!(evaluate(app, "document.readyState", true), "interactive");
    until(app, next, |view| view.phase == BrowserPhase::Ready);
    ask(
        app,
        next,
        BrowserAction::Navigate,
        Some(format!("{origin}/one")),
        false,
    );
    until(app, next, |view| view.phase == BrowserPhase::Ready);
    assert_eq!(
        evaluate(
            app,
            "[document.cookie,localStorage.getItem('guestOnly')]",
            true
        ),
        serde_json::json!(["", null])
    );
    assert_eq!(
        evaluate(
            app,
            "[document.cookie,localStorage.getItem('mainOnly')]",
            false
        ),
        serde_json::json!(["mainOnly=synthetic", "synthetic"])
    );
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |_| unsafe {
            let core = SESSION
                .with_borrow(|slot| slot.get(next).and_then(|session| session.core.clone()))
                .unwrap();
            core.CallDevToolsProtocolMethod(
                &HSTRING::from("Page.crash"),
                &HSTRING::from("{}"),
                &webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    |_, _| Ok(()),
                )),
            )
            .unwrap();
        })
        .unwrap();
    until(app, next, |view| {
        view.phase == BrowserPhase::Error
            && view
                .notice
                .as_deref()
                .is_some_and(|value| value.contains("进程已退出"))
    });
    assert_eq!(evaluate(app, "document.title", false), "Website One");
    ask(app, next, BrowserAction::Close, None, false);
    ask(
        app,
        "native-late-owner",
        BrowserAction::Navigate,
        Some(format!("{origin}/two")),
        false,
    );
    ask(app, "native-late-owner", BrowserAction::Close, None, false);
    thread::sleep(Duration::from_secs(1));
    assert_eq!(
        ask(
            app,
            "native-late-owner",
            BrowserAction::Snapshot,
            None,
            false
        )
        .phase,
        BrowserPhase::Idle
    );
    public_website_check(app);
    println!("NATIVE_WEBSITE_JOURNEYS_OK: IPC隔离/主会话隔离/真实导航/历史/刷新/停止/弹窗/下载/权限/失败恢复/实际宿主命中/慢资源文档可交互/遮挡/心跳/关闭清理/迟到创建");
}

#[test]
#[ignore = "需要 Windows Evergreen WebView2；显式运行隔离原生浏览器验收"]
fn real_webview2_isolated_website_journeys() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../.dgb-local/embedded-browser-20261103/native-data");
    std::fs::create_dir_all(&root).unwrap();
    let data = tempfile::tempdir_in(root).unwrap();
    let (origin, stopped, server) = fixture_server();
    let website = origin.clone();
    let directory = data.path().join("isolated-webview-data");
    let outcome = Arc::new(Mutex::new(None));
    let result = outcome.clone();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().build.dev_url = Some("http://127.0.0.1:9/".parse().unwrap());
    let app = tauri::Builder::default()
        .any_thread()
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
                )
            {
                hide();
            }
        })
        .setup(move |app| {
            WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(format!("{website}/host").parse().unwrap()),
            )
            .inner_size(1280.0, 800.0)
            .visible(false)
            .data_directory(directory.clone())
            .build()?;
            let handle = app.handle().clone();
            let website = website.clone();
            let result = result.clone();
            thread::Builder::new()
                .name("website-native-journeys".into())
                .spawn(move || {
                    let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        journeys(&handle, &website)
                    }));
                    let message = checked.map_err(|failure| {
                        failure
                            .downcast_ref::<String>()
                            .cloned()
                            .or_else(|| {
                                failure
                                    .downcast_ref::<&str>()
                                    .map(|value| value.to_string())
                            })
                            .unwrap_or_else(|| "原生验收异常".into())
                    });
                    *result.lock().unwrap() = Some(message);
                    let cleanup = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        close();
                        cleanup.exit(0);
                    });
                })?;
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    stopped.store(true, Ordering::Relaxed);
    server.join().unwrap();
    let result = outcome.lock().unwrap().take().expect("原生验收未运行");
    assert!(result.is_ok(), "{result:?}");
}
