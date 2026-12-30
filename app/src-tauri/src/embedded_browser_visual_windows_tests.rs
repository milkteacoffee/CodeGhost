use super::*;
use crate::embedded_browser::{BrowserBounds, BrowserSnapshot};

fn active_session() -> BrowserSession {
    BrowserSession {
        generation: 1,
        navigation_id: 1,
        snapshot: BrowserSnapshot {
            owner: "agent-visual-test".into(),
            url: "https://example.test/".into(),
            visible: true,
            phase: BrowserPhase::Interactive,
            ..Default::default()
        },
        bounds: Some(BrowserBounds {
            x: 0,
            y: 0,
            width: 500,
            height: 600,
        }),
        last_layout: Instant::now(),
        protected_origin: None,
        controller: None,
        core: None,
        host: None,
        creation_started: true,
        activity: Default::default(),
    }
}

#[test]
fn rejects_large_images_and_oversized_dimensions() {
    assert!(check_size(4096, 2048).is_ok());
    for (width, height) in [
        (79, 60),
        (80, 59),
        (4096, 2049),
        (4097, 60),
        (u32::MAX, u32::MAX),
    ] {
        assert!(check_size(width, height).is_err());
    }
}

#[test]
fn page_token_changes_on_same_url_reload_or_recreation() {
    let mut session = active_session();
    let before = Page::current(&session).unwrap();
    session.snapshot.phase = BrowserPhase::Ready;
    assert!(Page::current(&session).unwrap() == before);
    session.navigation_id += 1;
    assert!(Page::current(&session).unwrap() != before);
    session.navigation_id -= 1;
    session.generation += 1;
    assert!(Page::current(&session).unwrap() != before);
}

#[test]
fn requires_a_live_layout_and_active_page() {
    let mut session = active_session();
    for phase in [
        BrowserPhase::Loading,
        BrowserPhase::Creating,
        BrowserPhase::Stopped,
        BrowserPhase::Error,
        BrowserPhase::Idle,
    ] {
        session.snapshot.phase = phase;
        assert!(Page::current(&session).is_err());
    }
    session.snapshot.phase = BrowserPhase::Interactive;
    session.snapshot.visible = false;
    assert!(Page::current(&session).is_ok());
    session.snapshot.owner = "user-tab".into();
    assert!(Page::current(&session).is_err());
    session.snapshot.owner = "agent-visual-test".into();
    session.last_layout -= Duration::from_secs(4);
    assert!(Page::current(&session).is_err());
    session.last_layout = Instant::now();
    session.bounds = None;
    assert!(Page::current(&session).is_err());
}
