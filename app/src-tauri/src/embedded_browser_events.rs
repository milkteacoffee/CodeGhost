use crate::embedded_browser::{website_url, BrowserPhase};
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
        if let Some(url) =
            url.filter(|url| website_url(url, session.protected_origin.as_deref()).is_ok())
        {
            session.snapshot.url = url;
        }
    });
}

pub(crate) unsafe fn install(
    core: &ICoreWebView2,
    owner: &str,
    generation: u64,
) -> windows::core::Result<()> {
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
                allowed = website_url(&url, session.protected_origin.as_deref()).is_ok();
                if allowed {
                    let _ = args.NavigationId(&mut session.navigation_id);
                    session.snapshot.url = url;
                    session.snapshot.phase = BrowserPhase::Loading;
                    session.snapshot.notice = None;
                    session.snapshot.popup_url = None;
                } else {
                    session.snapshot.notice = Some("已阻止内部地址、文件或系统协议导航".into());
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
                    allowed = url == "about:blank"
                        || website_url(&url, session.protected_origin.as_deref()).is_ok();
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
                    session.snapshot.popup_url =
                        website_url(&url, session.protected_origin.as_deref())
                            .ok()
                            .map(Into::into);
                    session.snapshot.notice =
                        Some("网站请求打开新窗口，已拦截；可确认在当前栏打开".into());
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
