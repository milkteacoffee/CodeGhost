use super::{ask, evaluate, AppHandle, BrowserAction};
use crate::embedded_browser_visual::embedded_browser_visual;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use tauri::Manager;

pub(super) fn journeys(app: &AppHandle, owner: &str, url: &str) {
    let main = app.get_webview_window("main").unwrap();
    let run = |owner: &str, url: &str, direction: Option<&str>| {
        let request = json!({
            "owner": owner, "url": url, "direction": direction,
            "action": if direction.is_some() { "scroll" } else { "observe" }
        });
        tauri::async_runtime::block_on(embedded_browser_visual(
            main.clone(),
            serde_json::from_value(request).unwrap(),
        ))
        .map(|frame| serde_json::to_value(frame).unwrap())
    };
    main.show().unwrap();
    assert!(run(owner, url, None).is_err());
    ask(app, owner, BrowserAction::Layout, None, true);
    evaluate(app, "document.body.style.minHeight='400vh'", true);
    assert!(run("other-native-owner", url, Some("down")).is_err());
    assert!(run(owner, &format!("{url}#old"), Some("down")).is_err());
    assert_eq!(evaluate(app, "scrollY", true), 0);
    let initial = run(owner, url, None).unwrap();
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
    println!("NATIVE_VISUAL_PNG: {width}x{height}");
    assert!(width.abs_diff(500) <= 2 && height.abs_diff(550) <= 2);
    let down = run(owner, url, Some("down")).unwrap();
    assert_ne!(down["imageBase64"], initial["imageBase64"]);
    assert!(evaluate(app, "scrollY > 0 && scrollY < innerHeight", true)
        .as_bool()
        .unwrap());
    run(owner, url, Some("up")).unwrap();
    assert_eq!(evaluate(app, "scrollY", true), 0);
    evaluate(
        app,
        "addEventListener('scroll',()=>history.replaceState(null,'','#changed'),{once:true})",
        true,
    );
    assert!(run(owner, url, Some("down")).is_err());
    evaluate(app, "history.replaceState(null,'',location.pathname);document.body.style.minHeight='';scrollTo(0,0)", true);
    main.hide().unwrap();
    assert!(run(owner, url, None).is_err());
    ask(app, owner, BrowserAction::Layout, None, false);
    println!("NATIVE_VISUAL_OK: isolated PNG, fixed scroll, owner, URL, stale result, visibility");
}
