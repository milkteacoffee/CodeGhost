use crate::embedded_browser::BrowserBounds;
use crate::embedded_browser_host::WebsiteHost;
use crate::html_file_runtime::{isolated_document, PreviewAction};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};
use tauri::{webview::PlatformWebview, AppHandle};
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    WebResourceRequestedEventHandler,
};
use windows::{
    core::{Interface, HSTRING},
    Win32::Foundation::{HWND, RECT},
};

const ERROR: &str = "交互预览启动失败，请更新 WebView2 或用本机浏览器打开";
const STALE: Duration = Duration::from_secs(4);

#[cfg(test)]
#[path = "html_file_native_tests.rs"]
mod tests;

struct Surface {
    owner: String,
    bounds: Option<BrowserBounds>,
    updated: Instant,
    ready: Rc<Cell<bool>>,
    controller: Option<ICoreWebView2Controller>,
    host: Rc<WebsiteHost>,
}

thread_local! {
    static ACTIVE: RefCell<Option<Surface>> = const { RefCell::new(None) };
}

impl Surface {
    fn layout(&self) -> windows::core::Result<()> {
        let Some(controller) = self.controller.as_ref() else {
            return Ok(());
        };
        let Some(bounds) = &self.bounds else {
            self.host.hide();
            return unsafe { controller.SetIsVisible(false) };
        };
        unsafe {
            controller.SetBounds(RECT {
                left: 0,
                top: 0,
                right: bounds.width,
                bottom: bounds.height,
            })?;
            controller.NotifyParentWindowPositionChanged()?;
            self.host.layout(bounds, true)?;
            controller.SetIsVisible(true)
        }
    }
}

pub(crate) fn close() {
    if let Some(surface) = ACTIVE.with_borrow_mut(Option::take) {
        surface.host.hide();
        if let Some(controller) = surface.controller {
            let _ = unsafe { controller.Close() };
        }
    }
}

pub(crate) fn hide() {
    ACTIVE.with_borrow_mut(|slot| {
        if let Some(surface) = slot {
            surface.bounds = None;
            let _ = surface.layout();
        }
    });
}

fn watch(app: AppHandle, owner: String) {
    tauri::async_runtime::spawn_blocking(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let (tx, rx) = std::sync::mpsc::channel();
        let owner = owner.clone();
        if app
            .run_on_main_thread(move || {
                let stale = ACTIVE.with_borrow(|slot| {
                    slot.as_ref()
                        .filter(|s| s.owner == owner)
                        .map(|s| s.updated.elapsed() >= STALE)
                });
                if stale == Some(true) {
                    close();
                }
                let _ = tx.send(stale == Some(false));
            })
            .is_err()
            || rx.recv() != Ok(true)
        {
            break;
        }
    });
}

pub(crate) fn dispatch(
    platform: PlatformWebview,
    app: AppHandle,
    owner: String,
    request: PreviewAction,
) -> Result<&'static str, String> {
    match request {
        PreviewAction::Start { html, bounds } => {
            let document = isolated_document(html)?;
            close();
            if unsafe { start(platform, owner.clone(), bounds, document) }.is_err() {
                close();
                return Err(ERROR.into());
            }
            watch(app, owner);
            Ok("loading")
        }
        PreviewAction::Layout { bounds } => ACTIVE.with_borrow_mut(|slot| {
            let surface = slot.as_mut().filter(|s| s.owner == owner).ok_or(ERROR)?;
            surface.updated = Instant::now();
            surface.bounds = bounds;
            surface.layout().map_err(|_| ERROR)?;
            Ok(if surface.ready.get() {
                "ready"
            } else {
                "loading"
            })
        }),
        PreviewAction::Close => {
            if ACTIVE.with_borrow(|slot| slot.as_ref().is_some_and(|s| s.owner == owner)) {
                close();
            }
            Ok("closed")
        }
    }
}

unsafe fn start(
    platform: PlatformWebview,
    owner: String,
    bounds: BrowserBounds,
    document: String,
) -> windows::core::Result<()> {
    let environment = platform.environment();
    let factory: ICoreWebView2Environment10 = environment.cast()?;
    let options = factory.CreateCoreWebView2ControllerOptions()?;
    options.SetProfileName(&HSTRING::from("CodeGhostHtmlPreview"))?;
    options.SetIsInPrivateModeEnabled(true)?;
    let mut parent = HWND::default();
    platform.controller().ParentWindow(&mut parent)?;
    let host = Rc::new(WebsiteHost::new(parent)?);
    let hwnd = host.window;
    let ready = Rc::new(Cell::new(false));
    ACTIVE.with_borrow_mut(|slot| {
        *slot = Some(Surface {
            owner,
            bounds: Some(bounds),
            updated: Instant::now(),
            ready: ready.clone(),
            controller: None,
            host: host.clone(),
        })
    });
    let callback = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
        move |status, controller| {
            // A late completion after refresh must never run the old document.
            if !ACTIVE.with_borrow(|slot| slot.as_ref().is_some_and(|s| Rc::ptr_eq(&host, &s.host)))
            {
                if let Some(controller) = controller {
                    let _ = controller.Close();
                }
                return Ok(());
            }
            let installed = status
                .and_then(|_| {
                    controller
                        .as_ref()
                        .ok_or_else(windows::core::Error::from_win32)
                })
                .and_then(|controller| {
                    controller.SetIsVisible(false)?;
                    let core = controller.CoreWebView2()?;
                    restrict(&core, &environment, ready)?;
                    core.NavigateToString(&HSTRING::from(document))?;
                    ACTIVE.with_borrow_mut(|slot| {
                        if let Some(surface) = slot {
                            surface.controller = Some(controller.clone());
                            surface.layout()?;
                        }
                        Ok(())
                    })
                });
            if installed.is_err() {
                if let Some(controller) = controller {
                    let _ = controller.Close();
                }
                close();
            }
            Ok(())
        },
    ));
    factory.CreateCoreWebView2ControllerWithOptions(hwnd, &options, &callback)
}

unsafe fn restrict(
    core: &ICoreWebView2,
    environment: &ICoreWebView2Environment,
    ready: Rc<Cell<bool>>,
) -> windows::core::Result<()> {
    let settings = core.Settings()?;
    settings.SetIsWebMessageEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)?;
    settings.SetAreDevToolsEnabled(false)?;
    settings.SetAreDefaultContextMenusEnabled(false)?;
    settings.SetAreDefaultScriptDialogsEnabled(false)?;
    settings
        .cast::<ICoreWebView2Settings3>()?
        .SetAreBrowserAcceleratorKeysEnabled(false)?;
    // Share the deny handlers only. No owner or generation in the website
    // panel can match these identifiers, even for a concurrently open site.
    crate::embedded_browser_events::install_restrictions(core, "", 0)?;
    let mut token = 0;
    let first = Cell::new(true);
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                // The only programmatic navigation is our NavigateToString.
                // Its NavigationStarting URI can differ from location.href.
                args.SetCancel(!first.replace(false))?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    core.add_FrameNavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                args.SetCancel(true)?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut success = Default::default();
                args.IsSuccess(&mut success)?;
                if success.as_bool() {
                    ready.set(true);
                }
            }
            Ok(())
        })),
        &mut token,
    )?;
    let forbidden = environment.CreateWebResourceResponse(
        None,
        403,
        &HSTRING::from("Forbidden"),
        &HSTRING::from("Content-Length: 0"),
    )?;
    core.AddWebResourceRequestedFilter(&HSTRING::from("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
    core.add_WebResourceRequested(
        &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                args.SetResponse(&forbidden)?;
            }
            Ok(())
        })),
        &mut token,
    )
}
