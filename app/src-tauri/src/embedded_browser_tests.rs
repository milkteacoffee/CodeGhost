use super::*;

#[test]
fn accepts_http_https_and_local_preview() {
    for input in [
        "https://example.com/path?q=1#part",
        "http://localhost:3000/",
        "http://127.0.0.1:8765/",
        "http://[::1]:8080/",
        "https://例子.测试/",
    ] {
        assert!(
            website_url(input, Some("http://127.0.0.1:5173")).is_ok(),
            "{input}"
        );
    }
}

#[test]
fn blocks_local_files_system_protocols_and_credentials() {
    for input in [
        "file:///C:/Windows/test.txt",
        "javascript:alert(1)",
        "data:text/html,test",
        "tauri://localhost/",
        "ipc://localhost/",
        "codeghost://login",
        "https://user:password@example.com",
        "https://user@example.com",
        "https://",
        "http://example.com/\\test",
    ] {
        assert!(website_url(input, None).is_err(), "{input}");
    }
}

#[test]
fn blocks_platform_hosts_subdomains_and_development_origin() {
    for input in [
        "http://tauri.localhost/",
        "https://ipc.localhost/",
        "http://sub.tauri.localhost/",
        "http://tauri.localhost./",
        "http://127.0.0.1:5173/secrets",
    ] {
        assert!(
            website_url(input, Some("http://127.0.0.1:5173")).is_err(),
            "{input}"
        );
    }
    assert!(website_url("http://127.0.0.1:5174/", Some("http://127.0.0.1:5173")).is_ok());
}

#[test]
fn rejects_oversize_whitespace_and_controls() {
    for input in [
        "",
        " https://example.com",
        "https://example.com/a b",
        "https://example.com/\n",
        "https://example.com/\0",
    ] {
        assert!(website_url(input, None).is_err(), "{input:?}");
    }
    assert!(website_url(
        &format!("https://example.com/{}", "a".repeat(MAX_URL_LENGTH)),
        None
    )
    .is_err());
}

#[test]
fn requires_bounded_owner_and_action_payload() {
    let mut request = BrowserRequest {
        owner: "test-owner-1".into(),
        action: BrowserAction::Navigate,
        url: Some("https://example.com".into()),
        bounds: None,
        visible: false,
    };
    assert!(check_request(&mut request, None).is_ok());
    assert_eq!(request.url.as_deref(), Some("https://example.com/"));
    request.action = BrowserAction::Back;
    assert!(check_request(&mut request, None).is_err());
    request.url = None;
    assert!(check_request(&mut request, None).is_ok());
    for owner in ["", "short", "invalid/owner", "中文非法标识"] {
        request.owner = owner.into();
        assert!(check_request(&mut request, None).is_err());
    }
}

#[test]
fn bounds_never_overflow_or_escape_window() {
    let mut bounds = BrowserBounds {
        x: 900,
        y: 100,
        width: 300,
        height: 600,
    };
    assert!(bounds.fits(1280, 800));
    for (x, y, width, height) in [
        (-1, 0, 300, 600),
        (0, -1, 300, 600),
        (900, 100, 400, 600),
        (900, 300, 300, 600),
        (0, 0, 79, 600),
        (0, 0, 300, 59),
        (i32::MAX, 0, i32::MAX, 600),
    ] {
        bounds = BrowserBounds {
            x,
            y,
            width,
            height,
        };
        assert!(!bounds.fits(1280, 800));
    }
}

#[test]
fn stale_layout_hides_only_until_the_next_valid_rectangle() {
    let layout = BrowserRequest {
        owner: "restore-test".into(),
        action: BrowserAction::Layout,
        url: None,
        bounds: Some(BrowserBounds {
            x: 900,
            y: 100,
            width: 300,
            height: 600,
        }),
        visible: true,
    };
    for (width, height, minimized) in [(0, 0, true), (1280, 800, true), (1180, 680, false)] {
        let mut frame = layout.clone();
        frame.fit_window(width, height, minimized).unwrap();
        assert!(!frame.visible && frame.bounds.is_none());
        assert_eq!(frame.owner, layout.owner);
        assert_eq!(frame.action, BrowserAction::Layout);
    }
    let mut restored = layout.clone();
    restored.fit_window(1200, 700, false).unwrap();
    assert!(restored.visible && restored.bounds.is_some());

    let mut invalid = layout;
    invalid.action = BrowserAction::Navigate;
    assert!(invalid.fit_window(1180, 680, false).is_err());
    invalid.action = BrowserAction::Layout;
    invalid.bounds.as_mut().unwrap().x = -1;
    assert!(invalid.fit_window(0, 0, true).is_err());
    invalid.bounds = None;
    assert!(invalid.fit_window(0, 0, true).is_err());
    invalid.visible = false;
    invalid.fit_window(0, 0, true).unwrap();
}

#[test]
fn request_rejects_unknown_fields_and_actions() {
    for input in [
        r#"{"owner":"test-owner-1","action":"eval"}"#,
        r#"{"owner":"test-owner-1","action":"navigate","script":"alert(1)"}"#,
        r#"{"owner":"test-owner-1","action":"layout","bounds":{"x":0,"y":0,"width":-1,"height":1,"extra":true}}"#,
    ] {
        assert!(serde_json::from_str::<BrowserRequest>(input).is_err());
    }
}
