use super::{change, change_current, layout_visible, BrowserPhase, BrowserSession, SESSION};
use crate::embedded_browser::website_url;
use crate::embedded_browser_visual::rendering;
use std::time::{Duration, Instant};
use url::{Host, Url};
use webview2_com::{Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler};
use windows::core::{Interface, Result};

pub(super) const MAX_TABS: usize = 12;
const ACTIVE_TABS: usize = 3;
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, Default, PartialEq)]
enum Scope {
    #[default]
    User,
    Public,
    Local(String),
}

impl Scope {
    fn for_address(
        owner: &str,
        raw: &str,
        protected: Option<&str>,
    ) -> std::result::Result<Self, String> {
        if !owner.starts_with("agent-") {
            return Ok(Self::User);
        }
        let url = website_url(raw, protected)?;
        if matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) {
            return Ok(Self::Local(url.origin().ascii_serialization()));
        }
        if is_public(&url) {
            Ok(Self::Public)
        } else {
            Err("Agent 仅可访问公开 HTTPS 网页或已授权的本地预览".into())
        }
    }

    fn allows(&self, url: &Url) -> bool {
        match self {
            Self::User => true,
            Self::Public => is_public(url),
            Self::Local(origin) => url.origin().ascii_serialization() == *origin,
        }
    }
}

fn is_public(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    match url.host() {
        Some(Host::Domain(domain)) => {
            let host = domain.trim_end_matches('.');
            host.contains('.')
                && ![
                    ".localhost",
                    ".local",
                    ".internal",
                    ".lan",
                    ".home",
                    ".corp",
                ]
                .iter()
                .any(|suffix| host.ends_with(suffix))
        }
        Some(Host::Ipv4(ip)) => crate::web_fetch::public_ip(ip.into()),
        Some(Host::Ipv6(ip)) => crate::web_fetch::public_ip(ip.into()),
        None => false,
    }
}

pub(crate) struct Activity {
    scope: Scope,
    last_active: Instant,
    suspending: bool,
    suspended: bool,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            scope: Scope::User,
            last_active: Instant::now(),
            suspending: false,
            suspended: false,
        }
    }
}

impl Activity {
    pub(super) fn new(
        owner: &str,
        raw: &str,
        protected: Option<&str>,
    ) -> std::result::Result<Self, String> {
        Ok(Self {
            scope: Scope::for_address(owner, raw, protected)?,
            ..Self::default()
        })
    }

    pub(super) fn profile(&self) -> &'static str {
        match self.scope {
            Scope::User => "CodeGhostWebsite",
            Scope::Public => "CodeGhostResearch",
            Scope::Local(_) => "CodeGhostPreview",
        }
    }
}

impl BrowserSession {
    pub(crate) fn allowed_url(&self, raw: &str) -> Option<Url> {
        website_url(raw, self.protected_origin.as_deref())
            .ok()
            .filter(|url| self.activity.scope.allows(url))
    }
}

// Calling a WebView2 method may deliver another event. Never hold a map borrow across COM.
pub(crate) fn wake(owner: &str) -> Result<()> {
    let mut resume = None;
    change(owner, |session| {
        let activity = &mut session.activity;
        activity.last_active = Instant::now();
        if activity.suspended || activity.suspending {
            resume = session.core.clone();
            activity.suspended = false;
            activity.suspending = false;
        }
    });
    if let Some(core) = resume {
        unsafe { core.cast::<ICoreWebView2_3>()?.Resume()? };
    }
    Ok(())
}

fn suspend(owner: String, generation: u64) {
    let mut candidate = None;
    change_current(&owner, generation, |session| {
        if session.snapshot.visible
            || rendering(&owner)
            || session.activity.suspending
            || session.activity.suspended
        {
            return;
        }
        if let Some(core) = &session.core {
            session.activity.suspending = true;
            candidate = Some(core.clone());
        }
    });
    let Some(candidate) = candidate else { return };
    let captured = owner.clone();
    let callback = TrySuspendCompletedHandler::create(Box::new(move |result, suspended| {
        let mut needs_resume = false;
        change_current(&captured, generation, |session| {
            let activity = &mut session.activity;
            activity.suspended = result.is_ok() && suspended;
            needs_resume = activity.suspended
                && (!activity.suspending || session.snapshot.visible || rendering(&captured));
            activity.suspending = false;
        });
        if needs_resume {
            let _ = wake(&captured);
        }
        Ok(())
    }));
    let result = candidate
        .cast::<ICoreWebView2_3>()
        .and_then(|core| unsafe { core.TrySuspend(&callback) });
    if result.is_err() {
        change_current(&owner, generation, |session| {
            session.activity.suspending = false
        });
    }
}

// Preserve DOM state, scroll position and history. WebView2 may decline TrySuspend.
// Protect in-flight navigation and visual captures even when the active budget is exceeded.
pub(super) fn suspend_idle() {
    let to_suspend = SESSION.with_borrow(|tabs| {
        let mut candidates: Vec<_> = tabs
            .values()
            .filter(|tab| !tab.activity.suspended && !tab.activity.suspending)
            .collect();
        candidates.sort_by_key(|tab| {
            std::cmp::Reverse((
                layout_visible(tab) || rendering(&tab.snapshot.owner),
                tab.activity.last_active,
            ))
        });
        candidates
            .into_iter()
            .enumerate()
            .filter_map(|(index, tab)| {
                let idle = tab.activity.last_active.elapsed();
                let eligible = index >= ACTIVE_TABS || idle >= IDLE_TIMEOUT;
                (eligible
                    && !tab.snapshot.visible
                    && !rendering(&tab.snapshot.owner)
                    && !matches!(
                        tab.snapshot.phase,
                        BrowserPhase::Creating | BrowserPhase::Loading
                    )
                    && tab.core.is_some())
                .then(|| (tab.snapshot.owner.clone(), tab.generation))
            })
            .collect::<Vec<_>>()
    });
    for (owner, generation) in to_suspend {
        suspend(owner, generation);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_and_agent_have_separate_bounded_profiles() {
        let user = Activity::new("user-tab", "https://example.com/", None).unwrap();
        let agent = Activity::new("agent-one", "https://example.com/", None).unwrap();
        let local = Activity::new("agent-two", "http://localhost:7810/", None).unwrap();
        assert_ne!(user.profile(), agent.profile());
        assert_ne!(agent.profile(), local.profile());
        assert_ne!(user.profile(), local.profile());
        for address in [
            "https://localhost/",
            "https://127.0.0.1/",
            "https://example.local/",
            "https://192.168.1.1/",
            "https://[::1]/",
            "https://router/",
            "http://example.org/",
        ] {
            assert!(
                !agent.scope.allows(&Url::parse(address).unwrap()),
                "{address}"
            );
        }
        for address in [
            "http://localhost:7811/",
            "https://localhost:7810/",
            "https://example.com/",
            "http://127.0.0.1:7810/",
        ] {
            assert!(
                !local.scope.allows(&Url::parse(address).unwrap()),
                "{address}"
            );
        }
        assert!(local
            .scope
            .allows(&Url::parse("http://localhost:7810/test?a=1").unwrap()));
        assert!(agent
            .scope
            .allows(&Url::parse("https://www.example.org/").unwrap()));
        assert!(Activity::new("agent-test", "http://10.0.0.1/", None).is_err());
        assert!(Activity::new(
            "agent-test",
            "http://localhost:5173/",
            Some("http://localhost:5173")
        )
        .is_err());
    }
}
