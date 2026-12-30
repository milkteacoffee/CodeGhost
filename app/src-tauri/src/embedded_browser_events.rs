use crate::embedded_browser::BrowserPhase;
use crate::embedded_browser_native::{change_current, notice};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{Interface, PWSTR},
    Win32::Foundation::E_FAIL,
};

pub(crate) unsafe fn text(
    read: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>,
) -> windows::core::Result<String> {
    let mut value = PWSTR::null();
    read(&mut value)?;
    Ok(CoTaskMemPWSTR::from(value).to_string())
}

unsafe fn refresh(core: &ICoreWebView2, owner: &str, generation: u64) {
    let mut backward = Default::default();
    let mut forward = Default::default();
    let _ = core.CanGoBack(&mut backward);
    let _ = core.CanGoForward(&mut forward);
    let url = text(|value| core.Source(value)).ok();
    let title = text(|value| core.DocumentTitle(value)).unwrap_or_default();
    change_current(owner, generation, |session| {
        session.snapshot.can_go_back = backward.as_bool();
        session.snapshot.can_go_forward = forward.as_bool();
        session.snapshot.title = title
            .chars()
            .filter(|value| !value.is_control())
            .take(160)
            .collect();
        if let Some(url) = url.filter(|url| session.allowed_url(url).is_some()) {
            session.snapshot.url = url;
        }
    });
}

pub(crate) unsafe fn install(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    if owner.starts_with("agent-") {
        install_agent_resources(core, owner, generation)?;
    }
    install_navigation(core, owner, generation)?;
    install_document(core, owner, generation)?;
    install_status(core, owner, generation)?;
    install_restrictions(core, owner, generation)
}

unsafe fn install_navigation(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    let mut token = 0;
    let captured = owner.to_string();
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let args = args.ok_or_else(|| windows::core::Error::from(E_FAIL))?;
            let url = text(|value| args.Uri(value))?;
            let mut allowed = false;
            change_current(&captured, generation, |session| {
                allowed = session.allowed_url(&url).is_some();
                if allowed {
                    let _ = args.NavigationId(&mut session.navigation_id);
                    session.snapshot.url = url;
                    session.snapshot.phase = BrowserPhase::Loading;
                    session.snapshot.notice = None;
                    session.snapshot.popup_url = None;
                } else {
                    session.snapshot.notice = Some("已阻止未授权地址、文件或系统协议导航".into());
                }
            });
            args.SetCancel(!allowed)
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.add_FrameNavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let url = text(|value| args.Uri(value))?;
                let mut allowed = false;
                change_current(&captured, generation, |session| {
                    allowed = url == "about:blank" || session.allowed_url(&url).is_some();
                    if !allowed {
                        session.snapshot.notice =
                            Some("已阻止网页内框架访问文件、内部地址或系统协议".into());
                    }
                });
                args.SetCancel(!allowed)?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            if let Some(args) = args {
                let mut success = Default::default();
                let mut navigation = 0;
                args.IsSuccess(&mut success)?;
                args.NavigationId(&mut navigation)?;
                change_current(&captured, generation, |session| {
                    if session.navigation_id != navigation
                        || session.snapshot.phase == BrowserPhase::Stopped
                    {
                        return;
                    }
                    session.snapshot.phase = if success.as_bool() {
                        BrowserPhase::Ready
                    } else {
                        BrowserPhase::Error
                    };
                    if !success.as_bool() {
                        session.snapshot.notice =
                            Some("网页加载失败，请检查网络、地址或网站证书后重试".into());
                    }
                });
            }
            if let Some(core) = core {
                refresh(&core, &captured, generation);
            }
            Ok(())
        })),
        &mut token,
    )
}

unsafe fn install_document(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    let mut token = 0;
    let captured = owner.to_string();
    core.cast::<ICoreWebView2_2>()?.add_DOMContentLoaded(
        &DOMContentLoadedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut navigation = 0;
                args.NavigationId(&mut navigation)?;
                change_current(&captured, generation, |session| {
                    if session.navigation_id == navigation
                        && session.snapshot.phase == BrowserPhase::Loading
                    {
                        session.snapshot.phase = BrowserPhase::Interactive;
                    }
                });
            }
            Ok(())
        })),
        &mut token,
    )
}

unsafe fn install_status(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    let mut token = 0;
    let captured = owner.to_string();
    core.add_SourceChanged(
        &SourceChangedEventHandler::create(Box::new(move |core, _| {
            if let Some(core) = core {
                refresh(&core, &captured, generation);
            }
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.add_HistoryChanged(
        &HistoryChangedEventHandler::create(Box::new(move |core, _| {
            if let Some(core) = core {
                refresh(&core, &captured, generation);
            }
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.add_DocumentTitleChanged(
        &DocumentTitleChangedEventHandler::create(Box::new(move |core, _| {
            if let Some(core) = core {
                refresh(&core, &captured, generation);
            }
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, _| {
            change_current(&captured, generation, |session| {
                session.snapshot.phase = BrowserPhase::Error;
                session.snapshot.notice = Some("网页进程已退出，请关闭网页后重新打开".into());
            });
            Ok(())
        })),
        &mut token,
    )
}

pub(crate) unsafe fn install_restrictions(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    let mut token = 0;
    let captured = owner.to_string();
    core.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            }
            notice(
                &captured,
                generation,
                "网站的摄像头、麦克风、定位等权限已拒绝；需要时请使用外部浏览器",
            );
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.add_NewWindowRequested(
        &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                args.SetHandled(true)?;
                let url = text(|value| args.Uri(value))?;
                change_current(&captured, generation, |session| {
                    session.snapshot.popup_url = session.allowed_url(&url).map(Into::into);
                    session.snapshot.notice = Some("网站请求打开新窗口，已拦截".into());
                });
            }
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
        &DownloadStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                args.SetCancel(true)?;
                args.SetHandled(true)?;
            }
            notice(
                &captured,
                generation,
                "内置浏览器不自动下载文件，请在外部浏览器中确认下载",
            );
            Ok(())
        })),
        &mut token,
    )?;
    let captured = owner.to_string();
    core.cast::<ICoreWebView2_18>()?
        .add_LaunchingExternalUriScheme(
            &LaunchingExternalUriSchemeEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetCancel(true)?;
                }
                notice(&captured, generation, "已阻止网站启动外部应用或系统协议");
                Ok(())
            })),
            &mut token,
        )
}

// Keep public research and a user-approved development origin in distinct scopes.
// Apply the same URL checks to worker requests, frame resources and redirects.
unsafe fn install_agent_resources(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    use windows::core::HSTRING;
    let environment = core.cast::<ICoreWebView2_2>()?.Environment()?;
    let forbidden = environment.CreateWebResourceResponse(
        None,
        403,
        &HSTRING::from("Forbidden"),
        &HSTRING::from("Content-Length: 0"),
    )?;
    core.cast::<ICoreWebView2_22>()?
        .AddWebResourceRequestedFilterWithRequestSourceKinds(
            &HSTRING::from("*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;
    let captured = owner.to_string();
    let mut token = 0;
    core.add_WebResourceRequested(
        &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let url = args
                    .Request()
                    .and_then(|request| text(|value| request.Uri(value)));
                let mut allowed = false;
                if let Ok(url) = url {
                    change_current(&captured, generation, |session| {
                        allowed = session.allowed_url(&url).is_some();
                    });
                }
                if !allowed {
                    args.SetResponse(&forbidden)?;
                }
            }
            Ok(())
        })),
        &mut token,
    )
}

// Keyboard focus inside the native child never reaches the React tab strip.
pub(crate) unsafe fn install_shortcuts(
    app: &tauri::AppHandle,
    controller: &ICoreWebView2Controller,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
    use tauri::Emitter;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    let captured = owner.to_string();
    let app = app.clone();
    let mut token = 0;
    controller.add_AcceleratorKeyPressed(
        &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = Default::default();
            args.KeyEventKind(&mut kind)?;
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                || GetKeyState(VK_CONTROL.into()) >= 0
                || GetKeyState(VK_MENU.into()) < 0
            {
                return Ok(());
            }
            let mut key = 0;
            args.VirtualKey(&mut key)?;
            let Some(action) = shortcut(key, GetKeyState(VK_SHIFT.into()) < 0) else {
                return Ok(());
            };
            let mut visible = false;
            change_current(&captured, generation, |session| {
                visible = crate::embedded_browser_native::layout_visible(session);
            });
            if !visible {
                return Ok(());
            }
            let mut status = Default::default();
            args.PhysicalKeyStatus(&mut status)?;
            args.SetHandled(true)?;
            if !status.WasKeyDown.as_bool() {
                let _ = app.emit_to(
                    "main",
                    "embedded-browser-shortcut",
                    serde_json::json!({"owner": captured, "action": action}),
                );
            }
            Ok(())
        })),
        &mut token,
    )
}

fn shortcut(key: u32, shift: bool) -> Option<&'static str> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{VK_L, VK_T, VK_TAB, VK_W};
    match (u16::try_from(key).ok()?, shift) {
        (VK_T, false) => Some("new"),
        (VK_W, false) => Some("close"),
        (VK_TAB, false) => Some("next"),
        (VK_TAB, true) => Some("previous"),
        (VK_L, false) => Some("address"),
        _ => None,
    }
}

#[cfg(test)]
#[test]
fn tab_shortcuts_leave_editing_and_other_keys_to_the_page() {
    assert_eq!(shortcut(b'T'.into(), false), Some("new"));
    assert_eq!(shortcut(b'W'.into(), false), Some("close"));
    assert_eq!(shortcut(9, false), Some("next"));
    assert_eq!(shortcut(9, true), Some("previous"));
    assert_eq!(shortcut(b'L'.into(), false), Some("address"));
    for key in b"CVZAXF" {
        assert!(shortcut(u32::from(*key), false).is_none());
    }
    assert!(shortcut(b'W'.into(), true).is_none());
}
