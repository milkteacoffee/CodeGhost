use super::{
    ask, assert_native_surface_visible, support::evaluate_for, tab_journeys::suspended, until,
    AppHandle, BrowserAction, BrowserPhase,
};
use std::{
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, PhysicalSize};

pub(super) fn check_window_restore(app: &AppHandle, owner: &str) {
    let main = app.get_webview_window("main").unwrap();
    main.show().unwrap();
    let normal_size = main.inner_size().unwrap();
    let initial = ask(app, owner, BrowserAction::Layout, None, true);
    assert!(initial.visible && initial.can_go_back);
    assert_native_surface_visible(app);
    let evaluate = |script| evaluate_for(app, owner, script);
    evaluate(
        r#"(() => {
            const draft = document.createElement('input');
            draft.id = 'restore-draft';
            draft.value = '未提交的草稿';
            document.body.append(draft);
            document.body.style.minHeight = '400vh';
            scrollTo(0, 310);
        })()"#,
    );
    let page = || {
        evaluate(
            "[performance.timeOrigin, document.querySelector('#restore-draft')?.value, scrollY]",
        )
    };
    let before = page();
    assert_eq!(before[1], "未提交的草稿");
    assert!(before[2].as_f64().unwrap() > 0.0);
    let restore = || {
        let restored = ask(app, owner, BrowserAction::Layout, None, true);
        assert!(restored.visible && restored.can_go_back);
        assert_eq!(restored.phase, BrowserPhase::Ready);
        assert_eq!(restored.url, initial.url);
        assert_eq!(restored.title, initial.title);
        assert!(!suspended(app, owner));
        assert_native_surface_visible(app);
        assert_eq!(page(), before, "恢复后必须保留原文档、输入和滚动位置");
    };

    // Replay the previous heartbeat after the window has already shrunk.
    main.set_size(PhysicalSize::new(840, 590)).unwrap();
    until(app, owner, |view| {
        !view.visible && main.inner_size().unwrap().width < 1100
    });
    let stale = ask(app, owner, BrowserAction::Layout, None, true);
    assert!(!stale.visible && stale.phase == BrowserPhase::Ready);
    main.set_size(normal_size).unwrap();
    until(app, owner, |_| main.inner_size().unwrap() == normal_size);
    restore();

    // Snapshot queries do not renew the layout heartbeat. Let the watchdog hide the page.
    until(app, owner, |view| !view.visible);
    restore();

    // A late visible heartbeat must not revive the surface while the window is minimized.
    main.minimize().unwrap();
    until(app, owner, |view| {
        !view.visible && main.is_minimized().unwrap()
    });
    assert!(!ask(app, owner, BrowserAction::Layout, None, true).visible);
    let deadline = Instant::now() + Duration::from_secs(40);
    while !suspended(app, owner) {
        assert!(Instant::now() < deadline, "最小化空闲后网页未挂起");
        thread::sleep(Duration::from_millis(250));
    }
    main.unminimize().unwrap();
    until(app, owner, |_| {
        !main.is_minimized().unwrap() && main.inner_size().unwrap() == normal_size
    });
    restore();
    main.maximize().unwrap();
    until(app, owner, |view| {
        !view.visible && main.is_maximized().unwrap()
    });
    restore();
    main.unmaximize().unwrap();
    until(app, owner, |view| {
        !view.visible && !main.is_maximized().unwrap() && main.inner_size().unwrap() == normal_size
    });
    restore();

    evaluate("document.querySelector('#restore-draft').remove();document.body.style.minHeight='';scrollTo(0,0)");
    ask(app, owner, BrowserAction::Layout, None, false);
    main.hide().unwrap();
    println!("NATIVE_RESTORE_OK: stale layout, missed heartbeat, idle suspend, minimize, restore, maximize, history, draft, scroll");
}
