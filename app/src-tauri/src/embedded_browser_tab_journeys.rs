use super::{ask, support::evaluate_for, until, AppHandle, BrowserAction, BrowserPhase, SESSION};
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
use windows::core::Interface;

pub(super) fn suspended(app: &AppHandle, owner: &str) -> bool {
    let owner = owner.to_owned();
    let (sender, receiver) = mpsc::channel();
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |_| {
            let browser =
                SESSION.with_borrow(|tabs| tabs.get(&owner).and_then(|tab| tab.core.clone()));
            let mut suspended = Default::default();
            let result = browser
                .and_then(|core| core.cast::<ICoreWebView2_3>().ok())
                .and_then(|core| unsafe { core.IsSuspended(&mut suspended).ok() })
                .map(|_| suspended.as_bool());
            let _ = sender.send(result);
        })
        .unwrap();
    receiver
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap()
}

pub(super) fn check_tabs(app: &AppHandle, owner: &str, origin: &str) {
    let second = "native-tab-two";
    let third = "native-tab-three";
    let agent = "agent-tab-restricted";
    ask(app, owner, BrowserAction::Layout, None, true);
    evaluate_for(
        app,
        owner,
        "document.body.style.minHeight='400vh';scrollTo(0,310)",
    );
    for tab in [second, third, agent] {
        ask(
            app,
            tab,
            BrowserAction::Navigate,
            Some(format!("{origin}/one")),
            false,
        );
    }
    for tab in [second, third, agent] {
        until(app, tab, |snapshot| {
            snapshot.phase == BrowserPhase::Ready && snapshot.title == "Website One"
        });
    }
    assert!(ask(app, owner, BrowserAction::Layout, None, true).visible);
    let deadline = Instant::now() + Duration::from_secs(6);
    while !suspended(app, second) {
        assert!(
            Instant::now() < deadline,
            "第四页打开后，最久未使用的后台页未挂起"
        );
        ask(app, owner, BrowserAction::Layout, None, true);
        thread::sleep(Duration::from_millis(80));
    }
    ask(app, second, BrowserAction::Layout, None, true);
    assert!(!suspended(app, second));
    assert!(!ask(app, owner, BrowserAction::Snapshot, None, false).visible);
    assert_eq!(evaluate_for(app, second, "scrollY"), 0);
    assert!(!ask(app, second, BrowserAction::Snapshot, None, false).can_go_back);
    ask(app, owner, BrowserAction::Layout, None, true);
    assert!(!ask(app, second, BrowserAction::Snapshot, None, false).visible);
    let first = ask(app, owner, BrowserAction::Snapshot, None, false);
    assert!(first.can_go_back && first.title == "Website Two");
    assert_eq!(evaluate_for(app, owner, "scrollY > 0"), true);
    evaluate_for(app, owner, "document.body.style.minHeight='';scrollTo(0,0)");
    for tab in [second, third] {
        ask(app, tab, BrowserAction::Close, None, false);
        assert_eq!(
            ask(app, tab, BrowserAction::Snapshot, None, false).phase,
            BrowserPhase::Idle
        );
    }
    assert!(ask(app, owner, BrowserAction::Snapshot, None, false).visible);
    ask(
        app,
        agent,
        BrowserAction::Navigate,
        Some(format!("{origin}/outside-origin")),
        false,
    );
    let denied = until(app, agent, |snapshot| {
        snapshot
            .notice
            .as_deref()
            .is_some_and(|notice| notice.contains("已阻止") || notice.contains("加载失败"))
    });
    assert!(denied.url.starts_with(&format!("{origin}/")));
    ask(app, agent, BrowserAction::Close, None, false);
    ask(app, owner, BrowserAction::Layout, None, false);
    println!("NATIVE_TABS_OK: four tabs, visibility, independent history and scroll, suspend and resume, close, origin lock");
}
