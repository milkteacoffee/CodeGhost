use super::{ask, support::evaluate_for, until, AppHandle, BrowserAction};
use crate::embedded_browser::{
    embedded_browser_command, BrowserBounds, BrowserPhase, BrowserRequest,
};
use crate::embedded_browser_visual::embedded_browser_visual;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tauri::Manager;

fn layout_background(app: &AppHandle, owner: &str) {
    let snapshot = tauri::async_runtime::block_on(embedded_browser_command(
        app.get_webview_window("main").unwrap(),
        BrowserRequest {
            owner: owner.into(),
            action: BrowserAction::Layout,
            url: None,
            visible: false,
            bounds: Some(BrowserBounds {
                x: 600,
                y: 150,
                width: 500,
                height: 550,
            }),
        },
    ))
    .unwrap();
    assert!(!snapshot.visible);
}

fn capture(
    app: &AppHandle,
    owner: &str,
    url: &str,
    direction: Option<&str>,
) -> Result<Value, String> {
    let request = json!({
        "owner": owner, "url": url, "direction": direction,
        "action": if direction.is_some() { "scroll" } else { "observe" }
    });
    tauri::async_runtime::block_on(embedded_browser_visual(
        app.get_webview_window("main").unwrap(),
        serde_json::from_value(request).unwrap(),
    ))
    .map(|frame| serde_json::to_value(frame).unwrap())
}

fn check_frame(initial: &Value, url: &str) {
    assert_eq!(initial["url"], url);
    assert_eq!(initial["title"], "Website Two");
    let bytes = STANDARD
        .decode(initial["imageBase64"].as_str().unwrap())
        .unwrap();
    let mut reader = png::Decoder::new(bytes.as_slice()).read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut pixels).unwrap();
    let (width, height) = (reader.info().width, reader.info().height);
    assert_eq!(initial["width"], width);
    assert_eq!(initial["height"], height);
    assert_eq!(initial["diagnostics"]["overflowX"], true);
    assert_eq!(initial["diagnostics"]["brokenImages"], 0);
    assert!(initial["diagnostics"]["viewportWidth"].as_u64().unwrap() > 0);
    assert!(initial["diagnostics"]["viewportHeight"].as_u64().unwrap() > 0);
    println!("NATIVE_VISUAL_PNG: {width}x{height}");
    assert!(width.abs_diff(500) <= 2 && height.abs_diff(550) <= 2);
}

pub(super) fn journeys(app: &AppHandle, user: &str, url: &str) {
    let main = app.get_webview_window("main").unwrap();
    main.show().unwrap();
    let owner = "agent-native-visual";
    let other = "agent-native-parallel";
    let second_url = url.replace("/two", "/one");
    for (tab, address) in [(owner, url), (other, second_url.as_str())] {
        ask(
            app,
            tab,
            BrowserAction::Navigate,
            Some(address.into()),
            false,
        );
        until(app, tab, |view| view.phase == BrowserPhase::Ready);
    }
    ask(app, user, BrowserAction::Layout, None, true);
    // Even an on-screen user page and an unallocated agent viewport are private.
    assert!(capture(app, user, url, None).is_err());
    assert!(capture(app, owner, url, None).is_err());
    layout_background(app, owner);
    layout_background(app, other);
    let evaluate = |script| evaluate_for(app, owner, script);
    assert_eq!(
        evaluate("[document.cookie,localStorage.getItem('guestOnly')]"),
        json!(["", null])
    );
    evaluate("document.body.style.cssText='min-height:400vh;width:200vw;background:#deffee'");
    evaluate_for(app, other, "document.body.style.background='#eeccff'");
    assert!(capture(app, "agent-wrong-owner", url, Some("down")).is_err());
    assert!(capture(app, owner, &format!("{url}#old"), Some("down")).is_err());
    assert_eq!(evaluate("scrollY"), 0);
    let (initial, second) = std::thread::scope(|scope| {
        let first = scope.spawn(|| capture(app, owner, url, None));
        let second = capture(app, other, &second_url, None).unwrap();
        (first.join().unwrap().unwrap(), second)
    });
    check_frame(&initial, url);
    assert_eq!(second["title"], "Website One");
    assert_eq!(second["diagnostics"]["overflowX"], false);
    assert_ne!(second["imageBase64"], initial["imageBase64"]);
    assert!(ask(app, user, BrowserAction::Snapshot, None, false).visible);
    for tab in [owner, other] {
        assert!(!ask(app, tab, BrowserAction::Snapshot, None, false).visible);
    }
    ask(app, other, BrowserAction::Close, None, false);
    assert!(capture(app, other, &second_url, None).is_err());
    layout_background(app, owner);
    let down = capture(app, owner, url, Some("down")).unwrap();
    assert_ne!(down["imageBase64"], initial["imageBase64"]);
    assert_eq!(evaluate("scrollY > 0 && scrollY < innerHeight"), true);
    assert_eq!(evaluate_for(app, user, "scrollY"), 0);
    capture(app, owner, url, Some("up")).unwrap();
    assert_eq!(evaluate("scrollY"), 0);
    ask(app, owner, BrowserAction::Layout, None, true);
    assert!(capture(app, owner, url, None).is_ok());
    evaluate("addEventListener('scroll',()=>history.replaceState(null,'','#changed'),{once:true})");
    assert!(capture(app, owner, url, Some("down")).is_err());
    evaluate("history.replaceState(null,'',location.pathname);scrollTo(0,0)");
    until(app, owner, |view| view.url == url);
    ask(app, owner, BrowserAction::Layout, None, false);
    assert!(capture(app, owner, url, None).is_err());
    layout_background(app, owner);
    main.hide().unwrap();
    assert!(capture(app, owner, url, None).is_err());
    ask(app, owner, BrowserAction::Close, None, false);
    ask(app, user, BrowserAction::Layout, None, false);
    println!("NATIVE_VISUAL_OK: hidden parallel PNG, isolation, metrics, fixed scroll, owner, URL, stale result, visibility");
}
