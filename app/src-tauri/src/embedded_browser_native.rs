use crate::embedded_browser::{
    BrowserAction, BrowserBounds, BrowserPhase, BrowserRequest, BrowserSnapshot,
};
use crate::embedded_browser_host::WebsiteHost;
use crate::embedded_browser_visual::rendering;
#[path = "embedded_browser_tabs.rs"]
mod tabs;
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    rc::Rc,
    time::{Duration, Instant},
};
pub(crate) use tabs::wake;
use tabs::{Activity, MAX_TABS};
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
    pub activity: Activity,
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
    pub(crate) static SESSION: RefCell<BTreeMap<String, BrowserSession>> = const { RefCell::new(BTreeMap::new()) };
    static WATCHING: Cell<bool> = const { Cell::new(false) };
    static GENERATION: Cell<u64> = const { Cell::new(0) };
}

pub(crate) fn change(owner: &str, operation: impl FnOnce(&mut BrowserSession)) {
    SESSION.with_borrow_mut(|slot| {
        if let Some(session) = slot.get_mut(owner) {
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

fn hide_others(keep: Option<&str>) {
    let hidden = SESSION.with_borrow_mut(|tabs| {
        tabs.values_mut()
            .filter(|session| {
                session.snapshot.visible && Some(session.snapshot.owner.as_str()) != keep
            })
            .map(|session| {
                session.snapshot.visible = false;
                (
                    session.host.clone(),
                    session.controller.clone(),
                    session.snapshot.owner.clone(),
                )
            })
            .collect::<Vec<_>>()
    });
    for (host, controller, owner) in hidden {
        if let Some(host) = host {
            host.hide();
        }
        if let Some(controller) = controller {
            let _ = unsafe { controller.SetIsVisible(rendering(&owner)) };
        }
    }
}

pub(crate) fn hide() {
    hide_others(None);
}

fn dispose(session: BrowserSession) {
    if let Some(host) = &session.host {
        host.hide();
    }
    if let Some(controller) = session.controller {
        let _ = unsafe { controller.Close() };
    }
}

pub(crate) fn close() {
    let previous = SESSION.with_borrow_mut(std::mem::take);
    for session in previous.into_values() {
        dispose(session);
    }
}

pub(crate) fn layout_visible(session: &BrowserSession) -> bool {
    session.snapshot.visible && session.last_layout.elapsed() < Duration::from_secs(3)
}

fn apply_layout(owner: &str) -> windows::core::Result<()> {
    let surface = SESSION.with_borrow(|tabs| {
        let session = tabs.get(owner)?;
        Some((
            session.controller.clone()?,
            session.host.clone()?,
            session.bounds.clone(),
            layout_visible(session),
        ))
    });
    let Some((controller, host, bounds, visible)) = surface else {
        return Ok(());
    };
    if let Some(bounds) = &bounds {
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
    } else {
        host.hide();
    }
    unsafe { controller.SetIsVisible(visible || rendering(owner)) }
}

fn maintain_tabs() -> bool {
    let stale = SESSION.with_borrow(|tabs| {
        tabs.values()
            .any(|tab| tab.snapshot.visible && !layout_visible(tab))
    });
    if stale {
        hide();
    }
    tabs::suspend_idle();
    let alive = SESSION.with_borrow(|tabs| !tabs.is_empty());
    WATCHING.set(alive);
    alive
}

// One watchdog per window, including when several tabs are created in one batch.
fn watch(app: AppHandle) -> Result<(), String> {
    if WATCHING.replace(true) {
        return Ok(());
    }
    std::thread::Builder::new()
        .name("website-view-watchdog".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let (sender, receiver) = std::sync::mpsc::channel();
            if app
                .run_on_main_thread(move || {
                    let _ = sender.send(maintain_tabs());
                })
                .is_err()
                || receiver.recv() != Ok(true)
            {
                break;
            }
        })
        .map(|_| ())
        .map_err(|_| {
            WATCHING.set(false);
            "无法启动内置浏览器监视器".into()
        })
}

fn empty(owner: String) -> BrowserSnapshot {
    BrowserSnapshot {
        owner,
        ..Default::default()
    }
}

fn open_tab(
    app: &AppHandle,
    request: &BrowserRequest,
    protected_origin: Option<String>,
) -> Result<(), String> {
    if SESSION.with_borrow(|tabs| tabs.len() >= MAX_TABS) {
        return Err(format!("最多打开 {MAX_TABS} 个网页，请先关闭其他标签"));
    }
    let activity = Activity::new(
        &request.owner,
        request.url.as_deref().unwrap_or_default(),
        protected_origin.as_deref(),
    )?;
    watch(app.clone())?;
    let generation = GENERATION.get() + 1;
    GENERATION.set(generation);
    SESSION.with_borrow_mut(|tabs| {
        tabs.insert(
            request.owner.clone(),
            BrowserSession {
                generation,
                activity,
                snapshot: BrowserSnapshot {
                    owner: request.owner.clone(),
                    phase: BrowserPhase::Creating,
                    ..Default::default()
                },
                controller: None,
                core: None,
                host: None,
                bounds: request.bounds.clone(),
                last_layout: Instant::now(),
                protected_origin,
                navigation_id: 0,
                creation_started: false,
            },
        );
    });
    Ok(())
}

pub(crate) fn dispatch(
    platform: tauri::webview::PlatformWebview,
    app: AppHandle,
    request: BrowserRequest,
    protected_origin: Option<String>,
) -> Result<BrowserSnapshot, String> {
    let owner = &request.owner;
    let present = SESSION.with_borrow(|tabs| tabs.contains_key(owner));
    if !present {
        if request.action != BrowserAction::Navigate {
            return Ok(empty(request.owner));
        }
        open_tab(&app, &request, protected_origin)?;
    }
    let pending_stop = request.action == BrowserAction::Stop
        && SESSION.with_borrow(|tabs| {
            tabs.get(owner)
                .is_some_and(|session| session.core.is_none())
        });
    if request.action == BrowserAction::Close || pending_stop {
        if let Some(session) = SESSION.with_borrow_mut(|tabs| tabs.remove(owner)) {
            dispose(session);
        }
        return Ok(empty(request.owner));
    }
    if let Some(url) = &request.url {
        if !SESSION.with_borrow(|tabs| {
            tabs.get(owner)
                .and_then(|tab| tab.allowed_url(url))
                .is_some()
        }) {
            return Err("当前标签未获授权访问该网址，请另建标签".into());
        }
    }
    if request.action != BrowserAction::Snapshot
        && (request.action != BrowserAction::Layout || request.visible)
    {
        wake(owner).map_err(|_| "无法恢复网页，请关闭当前标签后重试")?;
    }
    if request.action == BrowserAction::Layout && request.visible {
        hide_others(Some(owner));
    }
    let mut result = Ok(());
    let mut create = false;
    let mut operation = None;
    change(&request.owner, |session| {
        if request.action == BrowserAction::Layout {
            session.snapshot.visible = request.visible;
            session.bounds = request.bounds;
            session.last_layout = Instant::now();
        } else if request.action == BrowserAction::Navigate {
            if request.bounds.is_some() {
                session.bounds = request.bounds;
                session.last_layout = Instant::now();
            }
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
                // A snapshot can arrive before WebView2 raises NavigationStarting.
                session.snapshot.phase = BrowserPhase::Loading;
                session.snapshot.notice = None;
            }
            operation = Some((core.clone(), request.action.clone(), String::new()));
        }
    });
    if request.action == BrowserAction::Layout || request.action == BrowserAction::Navigate {
        result = apply_layout(owner);
    }
    if let (Ok(()), Some((core, action, url))) = (&result, operation) {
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
    if result.is_err() {
        if matches!(request.action, BrowserAction::Reload | BrowserAction::Navigate) {
            change(owner, |session| session.snapshot.phase = BrowserPhase::Error);
        }
        return Err("网页操作失败，请重试或关闭后重新打开".into());
    }
    if create {
        if create_controller(platform, app, request.owner.clone()).is_err() {
            change(&request.owner, |session| {
                session.snapshot.phase = BrowserPhase::Error;
                session.snapshot.notice =
                    Some("隔离浏览器初始化失败，请更新系统 WebView2，或关闭网页后重试".into());
                session.creation_started = false;
            });
            return Err("无法创建隔离浏览器，请更新系统 WebView2 后重试".into());
        }
    }
    Ok(SESSION.with_borrow(|tabs| {
        tabs.get(&request.owner)
            .map(|session| session.snapshot.clone())
            .unwrap_or_else(|| empty(request.owner))
    }))
}

fn create_controller(
    platform: tauri::webview::PlatformWebview,
    app: AppHandle,
    owner: String,
) -> windows::core::Result<()> {
    let (generation, profile) = SESSION
        .with_borrow(|tabs| {
            tabs.get(&owner)
                .map(|session| (session.generation, session.activity.profile()))
        })
        .ok_or_else(windows::core::Error::from_win32)?;
    let environment: ICoreWebView2Environment10 = platform.environment().cast()?;
    unsafe {
        let options = environment.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from(profile))?;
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
                            &app,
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
                        session.controller = None;
                        session.host = None;
                        session.core = None;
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
    app: &AppHandle,
    owner: &str,
    generation: u64,
    controller: ICoreWebView2Controller,
    host: Rc<WebsiteHost>,
) -> windows::core::Result<()> {
    controller.SetIsVisible(false)?;
    let current = SESSION.with_borrow(|slot| {
        slot.get(owner)
            .is_some_and(|session| session.generation == generation)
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
    crate::embedded_browser_events::install(&core, owner, generation)?;
    crate::embedded_browser_events::install_shortcuts(app, &controller, owner, generation)?;
    let mut url = None;
    change_current(owner, generation, |session| {
        session.controller = Some(controller.clone());
        session.host = Some(host);
        session.core = Some(core.clone());
        session.snapshot.phase = BrowserPhase::Loading;
        url = Some(session.snapshot.url.clone());
    });
    let Some(url) = url else {
        return controller.Close();
    };
    apply_layout(owner)?;
    core.Navigate(&HSTRING::from(url))
}

#[cfg(test)]
#[path = "embedded_browser_native_tests.rs"]
mod tests;
