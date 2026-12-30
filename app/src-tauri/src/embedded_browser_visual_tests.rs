use super::VisualRequest;
use serde_json::{json, Value};

fn accepted(value: Value) -> bool {
    serde_json::from_value::<VisualRequest>(value)
        .is_ok_and(|request| request.check(Some("http://localhost:5173")).is_ok())
}

#[test]
fn restricts_operations_to_observe_and_fixed_vertical_scroll() {
    let mut request =
        json!({"owner":"agent-test-owner", "url":"https://example.com/", "action":"observe"});
    assert!(accepted(request.clone()));
    request["direction"] = json!("up");
    assert!(!accepted(request.clone()));
    request["action"] = json!("scroll");
    assert!(accepted(request.clone()));
    request["direction"] = json!("down");
    assert!(accepted(request.clone()));
    for extra in ["script", "selector", "x", "y", "distance", "window"] {
        let mut injected = request.clone();
        injected[extra] = json!("custom");
        assert!(!accepted(injected));
    }
    request["direction"] = json!("left");
    assert!(!accepted(request.clone()));
    request.as_object_mut().unwrap().remove("direction");
    assert!(!accepted(request.clone()));
    request["action"] = json!("click");
    assert!(!accepted(request));
}

#[test]
fn requires_valid_owner_and_exact_website_address() {
    let mut request = json!({"owner":"agent-test-owner", "action":"observe"});
    assert!(!accepted(request.clone()));
    for url in [
        "",
        "file:///local",
        "http://tauri.localhost/",
        "http://localhost:5173/",
    ] {
        request["url"] = json!(url);
        assert!(!accepted(request.clone()));
    }
    request["url"] = json!("https://example.com/");
    for owner in [
        "x",
        "user-test-owner",
        "agent",
        "fake-agent-owner",
        "agent-../user",
    ] {
        request["owner"] = json!(owner);
        assert!(!accepted(request.clone()));
    }
}
