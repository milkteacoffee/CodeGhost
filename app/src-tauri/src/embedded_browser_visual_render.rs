use crate::embedded_browser_native::{layout_visible, SESSION};
use std::{collections::BTreeSet, sync::Mutex};

const MAX_CAPTURES: usize = 3;
static ACTIVE: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub(crate) fn rendering(owner: &str) -> bool {
    ACTIVE.lock().is_ok_and(|items| items.contains(owner))
}

struct Reservation(String);

impl Reservation {
    fn acquire(owner: &str) -> Result<Self, String> {
        let mut items = ACTIVE.lock().map_err(|_| "网页读取状态不可用")?;
        if items.len() >= MAX_CAPTURES || !items.insert(owner.into()) {
            return Err("正在读取网页，请稍后重试".into());
        }
        Ok(Self(owner.into()))
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut items) = ACTIVE.lock() {
            items.remove(&self.0);
        }
    }
}

pub(super) struct RenderGuard<'a> {
    reservation: Option<Reservation>,
    window: &'a tauri::WebviewWindow,
}

impl<'a> RenderGuard<'a> {
    pub(super) fn acquire(window: &'a tauri::WebviewWindow, owner: &str) -> Result<Self, String> {
        Ok(Self {
            reservation: Some(Reservation::acquire(owner)?),
            window,
        })
    }
}

impl Drop for RenderGuard<'_> {
    fn drop(&mut self) {
        let Some(reservation) = self.reservation.take() else {
            return;
        };
        let owner = reservation.0.clone();
        drop(reservation);
        // A newer capture must not be hidden by this cleanup.
        let _ = self.window.with_webview(move |_| {
            if rendering(&owner) {
                return;
            }
            let controller = SESSION.with_borrow(|tabs| {
                tabs.get(&owner)
                    .filter(|page| !layout_visible(page))
                    .and_then(|page| page.controller.clone())
            });
            if let Some(controller) = controller {
                let _ = unsafe { controller.SetIsVisible(false) };
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parallelism_is_bounded_and_reservations_are_per_owner() {
        let first = Reservation::acquire("agent-first").unwrap();
        assert!(rendering("agent-first"));
        assert!(Reservation::acquire("agent-first").is_err());
        let _second = Reservation::acquire("agent-second").unwrap();
        let _third = Reservation::acquire("agent-third").unwrap();
        assert!(Reservation::acquire("agent-fourth").is_err());
        drop(first);
        assert!(!rendering("agent-first"));
        assert!(Reservation::acquire("agent-fourth").is_ok());
    }
}
