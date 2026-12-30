use crate::embedded_browser::{
    BrowserAction, BrowserBounds, BrowserPhase, BrowserRequest, BrowserSnapshot,
};
use crate::embedded_browser_host::WebsiteHost;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, Microsoft::Web::WebView2::Win32::*,
};
use windows::{
    core::{Interface, HSTRING},
    Win32::Foundation::{HWND, RECT},
};

pub(crate) struct BrowserSession {
    pub generation: u64,
    pub snapshot: BrowserSnapshot,
    pub controller: Option<ICoreWebView2Controller>,
    pub core: Option<ICoreWebView2>,
    pub host: Option<Rc<WebsiteHost>>,
    pub bounds: Option<BrowserBounds>,
    pub last_layout: Instant,
    pub protected_origin: Option<String>,
    pub navigation_id: u64,
    pub creation_started: bool,
}

thread_local! {
    pub(crate) static SESSION: RefCell<Option<BrowserSession>> = const { RefCell::new(None) };
    static GENERATION: Cell<u64> = const { Cell::new(0) };
}

pub(crate) fn change(owner: &str, operation: impl FnOnce(&mut BrowserSession)) {
    SESSION.with_borrow_mut(|slot| {
        if let Some(session) = slot
            .as_mut()
            .filter(|session| session.snapshot.owner == owner)
        {
            operation(session);
        }
    });
}

pub(crate) fn change_current(
    owner: &str,
    generation: u64,
    operation: impl FnOnce(&mut BrowserSession),
) {
    change(owner, |session| {
        if session.generation == generation {
            operation(session);
        }
    });
}

pub(crate) fn notice(owner: &str, generation: u64, value: &str) {
    change_current(owner, generation, |session| {
        session.snapshot.notice = Some(value.into())
    });
}

pub(crate) fn hide() {
    SESSION.with_borrow_mut(|slot| {
        if let Some(session) = slot {
            if let Some(host) = &session.host {
                host.hide();
            }
            if let Some(controller) = &session.controller {
                let _ = unsafe { controller.SetIsVisible(false) };
            }
            session.snapshot.visible = false;
        }
    });
}

pub(crate) fn close() {
    let previous = SESSION.with_borrow_mut(Option::take);
    if let Some(session) = previous {
        if let Some(host) = &session.host {
            host.hide();
        }
        if let Some(controller) = session.controller {
            let _ = unsafe { controller.Close() };
        }
    }
}

pub(crate) fn layout_visible(session: &BrowserSession) -> bool {
    session.snapshot.visible && session.last_layout.elapsed() < Duration::from_secs(3)
}

fn apply_layout(session: &mut BrowserSession) -> windows::core::Result<()> {
    let Some(controller) = &session.controller else {
        return Ok(());
    };
    let visible = layout_visible(session);
    if let (Some(bounds), Some(host)) = (&session.bounds, &session.host) {
        unsafe {
            controller.SetBounds(RECT {
                left: 0,
                top: 0,
                right: bounds.width,
                bottom: bounds.height,
            })?;
            controller.NotifyParentWindowPositionChanged()?;
        }
        host.layout(bounds, visible)?;
    } else if let Some(host) = &session.host {
        host.hide();
    }
    unsafe { controller.SetIsVisible(visible) }
}

fn watch(app: AppHandle, owner: String, generation: u64) {
    let _ = std::thread::Builder::new()
        .name("website-view-watchdog".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let (sender, receiver) = std::sync::mpsc::channel();
            let captured = owner.clone();
            if app
                .run_on_main_thread(move || {
                    let mut alive = false;
                    change_current(&captured, generation, |session| {
                        alive = true;
                        if session.last_layout.elapsed() >= Duration::from_secs(3) {
                            session.snapshot.visible = false;
                            let _ = apply_layout(session);
                        }
                    });
                    let _ = sender.send(alive);
                })
                .is_err()
                || receiver.recv_timeout(Duration::from_secs(3)) != Ok(true)
            {
                break;
            }
        });
}

pub(crate) fn dispatch(
    platform: tauri::webview::PlatformWebview,
    app: AppHandle,
    request: BrowserRequest,
    protected_origin: Option<String>,
) -> Result<BrowserSnapshot, String> {
    let current =
        SESSION.with_borrow(|slot| slot.as_ref().map(|session| session.snapshot.owner.clone()));
    if current.as_deref() != Some(&request.owner) {
        if request.action != BrowserAction::Navigate {
            return Ok(BrowserSnapshot {
                owner: request.owner,
                ..Default::default()
            });
        }
        close();
        let generation = GENERATION.with(|value| {
            let next = value.get() + 1;
            value.set(next);
            next
        });
        SESSION.with_borrow_mut(|slot| {
            *slot = Some(BrowserSession {
                generation,
                snapshot: BrowserSnapshot {
                    owner: request.owner.clone(),
                    phase: BrowserPhase::Creating,
                    ..Default::default()
                },
                controller: None,
                core: None,
                host: None,
                bounds: None,
                last_layout: Instant::now(),
                protected_origin,
                navigation_id: 0,
                creation_started: false,
            })
        });
        watch(app, request.owner.clone(), generation);
    }
    let pending_stop = request.action == BrowserAction::Stop
        && SESSION.with_borrow(|slot| slot.as_ref().is_some_and(|session| session.core.is_none()));
    if request.action == BrowserAction::Close || pending_stop {
        close();
        return Ok(BrowserSnapshot {
            owner: request.owner,
            ..Default::default()
        });
    }
    let mut result = Ok(());
    let mut create = false;
    let mut operation = None;
    change(&request.owner, |session| {
        if request.action == BrowserAction::Layout {
            session.snapshot.visible = request.visible;
            session.bounds = request.bounds;
            session.last_layout = Instant::now();
            result = apply_layout(session);
        } else if request.action == BrowserAction::Navigate {
            session.snapshot.url = request.url.unwrap_or_default();
            session.snapshot.title.clear();
            session.snapshot.notice = None;
            session.snapshot.popup_url = None;
            if let Some(core) = &session.core {
                session.snapshot.phase = BrowserPhase::Loading;
                operation = Some((
                    core.clone(),
                    BrowserAction::Navigate,
                    session.snapshot.url.clone(),
                ));
            } else if !session.creation_started {
                session.creation_started = true;
                create = true;
            }
        } else if let Some(core) = &session.core {
            if request.action == BrowserAction::Stop {
                session.snapshot.phase = BrowserPhase::Stopped;
            }
            if request.action == BrowserAction::Reload {
                session.snapshot.notice = None;
            }
            operation = Some((core.clone(), request.action.clone(), String::new()));
        }
    });
    if let Some((core, action, url)) = operation {
        result = unsafe {
            match action {
                BrowserAction::Navigate => core.Navigate(&HSTRING::from(url)),
                BrowserAction::Back => core.GoBack(),
                BrowserAction::Forward => core.GoForward(),
                BrowserAction::Reload => core.Reload(),
                BrowserAction::Stop => core.Stop(),
                _ => Ok(()),
            }
        };
    }
    result.map_err(|_| "网页操作失败，请重试或关闭后重新打开")?;
    if create {
        if create_controller(platform, request.owner.clone()).is_err() {
            change(&request.owner, |session| {
                session.snapshot.phase = BrowserPhase::Error;
                session.snapshot.notice =
                    Some("隔离浏览器初始化失败，请更新系统 WebView2，或关闭网页后重试".into());
                session.creation_started = false;
            });
            return Err("无法创建隔离浏览器，请更新系统 WebView2 后重试".into());
        }
    }
    Ok(SESSION.with_borrow(|slot| {
        slot.as_ref()
            .map(|session| session.snapshot.clone())
            .unwrap_or_default()
    }))
}

fn create_controller(
    platform: tauri::webview::PlatformWebview,
    owner: String,
) -> windows::core::Result<()> {
    let generation = SESSION.with_borrow(|slot| {
        slot.as_ref()
            .map(|session| session.generation)
            .unwrap_or_default()
    });
    let environment: ICoreWebView2Environment10 = platform.environment().cast()?;
    unsafe {
        let options = environment.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from("CodeGhostWebsite"))?;
        options.SetIsInPrivateModeEnabled(true)?;
        let mut parent = HWND::default();
        platform.controller().ParentWindow(&mut parent)?;
        let host = Rc::new(WebsiteHost::new(parent)?);
        let host_window = host.window;
        let callback = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
            move |error, controller| {
                let configured = error
                    .and_then(|_| controller.ok_or_else(windows::core::Error::from_win32))
                    .and_then(|controller| {
                        let configured = configure_controller(
                            &owner,
                            generation,
                            controller.clone(),
                            host.clone(),
                        );
                        if configured.is_err() {
                            let _ = controller.Close();
                        }
                        configured
                    });
                if configured.is_err() {
                    change_current(&owner, generation, |session| {
                        session.snapshot.phase = BrowserPhase::Error;
                        session.creation_started = false;
                    });
                }
                Ok(())
            },
        ));
        environment.CreateCoreWebView2ControllerWithOptions(host_window, &options, &callback)
    }
}

unsafe fn configure_controller(
    owner: &str,
    generation: u64,
    controller: ICoreWebView2Controller,
    host: Rc<WebsiteHost>,
) -> windows::core::Result<()> {
    controller.SetIsVisible(false)?;
    let current = SESSION.with_borrow(|slot| {
        slot.as_ref().is_some_and(|session| {
            session.snapshot.owner == owner && session.generation == generation
        })
    });
    if !current {
        controller.Close()?;
        return Ok(());
    }
    let core = controller.CoreWebView2()?;
    let settings = core.Settings()?;
    settings.SetIsWebMessageEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)?;
    settings.SetAreDevToolsEnabled(false)?;
    settings.SetAreDefaultContextMenusEnabled(false)?;
    settings.SetAreDefaultScriptDialogsEnabled(false)?;
    if let Err(error) = crate::embedded_browser_events::install(&core, owner, generation) {
        let _ = controller.Close();
        return Err(error);
    }
    let mut result = Ok(());
    let mut url = String::new();
    change(owner, |session| {
        session.controller = Some(controller);
        session.host = Some(host);
        session.core = Some(core.clone());
        session.snapshot.phase = BrowserPhase::Loading;
        url = session.snapshot.url.clone();
        result = apply_layout(session);
    });
    result.and_then(|_| core.Navigate(&HSTRING::from(url)))
}

#[cfg(test)]
#[path = "embedded_browser_native_tests.rs"]
mod tests;
