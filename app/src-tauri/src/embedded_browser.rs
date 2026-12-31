use serde::{Deserialize, Serialize};
use tauri::Manager;
use url::Url;

pub(crate) const MAX_URL_LENGTH: usize = 8192;
pub(crate) const IPC_TIMEOUT_SECONDS: u64 = 8;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowserBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl BrowserBounds {
    fn valid(&self) -> bool {
        self.x >= 0 && self.y >= 0 && self.width >= 80 && self.height >= 60
    }

    pub(crate) fn fits(&self, width: u32, height: u32) -> bool {
        self.valid()
            && i64::from(self.x) + i64::from(self.width) <= i64::from(width)
            && i64::from(self.y) + i64::from(self.height) <= i64::from(height)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum BrowserAction {
    Navigate,
    Back,
    Forward,
    Reload,
    Stop,
    Layout,
    Snapshot,
    Close,
    External,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowserRequest {
    pub owner: String,
    pub action: BrowserAction,
    pub url: Option<String>,
    pub bounds: Option<BrowserBounds>,
    #[serde(default)]
    pub visible: bool,
}

impl BrowserRequest {
    fn fit_window(&mut self, width: u32, height: u32, minimized: bool) -> Result<(), String> {
        let invalid = "浏览器区域超出窗口，请调整窗口后重试";
        let Some(bounds) = &self.bounds else {
            return if self.visible {
                Err(invalid.into())
            } else {
                Ok(())
            };
        };
        if !bounds.valid() {
            return Err(invalid.into());
        }
        if self.action == BrowserAction::Layout && (minimized || !bounds.fits(width, height)) {
            // Windows may resize before the webview reports its new pixel rectangle.
            // Hide this frame without moving the child window outside the client area.
            self.visible = false;
            self.bounds = None;
        } else if !bounds.fits(width, height) {
            return Err(invalid.into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSnapshot {
    pub owner: String,
    pub url: String,
    pub title: String,
    pub phase: BrowserPhase,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub notice: Option<String>,
    pub popup_url: Option<String>,
    pub visible: bool,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum BrowserPhase {
    #[default]
    Idle,
    Creating,
    Loading,
    Interactive,
    Ready,
    Stopped,
    Error,
}

pub(crate) fn website_url(input: &str, protected_origin: Option<&str>) -> Result<Url, String> {
    if input.is_empty()
        || input.len() > MAX_URL_LENGTH
        || input.chars().any(char::is_control)
        || input.chars().any(char::is_whitespace)
        || input.contains('\\')
    {
        return Err("请输入有效的 HTTP 或 HTTPS 网站地址".into());
    }
    let url = Url::parse(input).map_err(|_| "网站地址格式不正确")?;
    let host = url
        .host_str()
        .ok_or("网站地址缺少主机名")?
        .trim_end_matches('.');
    let reserved = ["tauri.localhost", "ipc.localhost"];
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || reserved
            .iter()
            .any(|name| host == *name || host.ends_with(&format!(".{name}")))
        || protected_origin.is_some_and(|origin| url.origin().ascii_serialization() == origin)
    {
        return Err("仅允许普通网站或本地预览地址，不能访问平台内部地址或携带账号密码".into());
    }
    Ok(url)
}

pub(crate) fn check_owner(owner: &str) -> Result<(), String> {
    if owner.len() < 8
        || owner.len() > 80
        || !owner
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("浏览器会话标识无效".into());
    }
    Ok(())
}

fn check_request(
    request: &mut BrowserRequest,
    protected_origin: Option<&str>,
) -> Result<(), String> {
    check_owner(&request.owner)?;
    if matches!(
        request.action,
        BrowserAction::Navigate | BrowserAction::External
    ) {
        request.url =
            Some(website_url(request.url.as_deref().unwrap_or_default(), protected_origin)?.into());
    } else if request.url.is_some() {
        return Err("该浏览器操作不接受网站地址".into());
    }
    Ok(())
}

pub(crate) fn protected_origin(window: &tauri::WebviewWindow) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("只有主界面可以操作内置浏览器".into());
    }
    Ok(window
        .config()
        .build
        .dev_url
        .as_ref()
        .map(|url| url.origin().ascii_serialization()))
}

#[tauri::command]
pub async fn embedded_browser_command(
    window: tauri::WebviewWindow,
    mut request: BrowserRequest,
) -> Result<BrowserSnapshot, String> {
    let protected = protected_origin(&window)?;
    check_request(&mut request, protected.as_deref())?;
    #[cfg(windows)]
    {
        if request.action == BrowserAction::External {
            let url = request.url.clone().ok_or("缺少网站地址")?;
            return tauri::async_runtime::spawn_blocking(move || {
                crate::browsers::open("default", &url, None, &[])?;
                Ok(BrowserSnapshot {
                    owner: request.owner,
                    ..Default::default()
                })
            })
            .await
            .map_err(|_| "无法打开系统浏览器".to_string())?;
        }
        if request.visible || request.bounds.is_some() {
            let minimized = request.action == BrowserAction::Layout
                && window.is_minimized().map_err(|_| "无法读取窗口状态")?;
            let size = window.inner_size().map_err(|_| "无法读取浏览器区域")?;
            request.fit_window(size.width, size.height, minimized)?;
        }
        let app = window.app_handle().clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        window
            .with_webview(move |platform| {
                let result =
                    crate::embedded_browser_native::dispatch(platform, app, request, protected);
                let _ = sender.send(result);
            })
            .map_err(|_| "无法连接内置浏览器")?;
        tauri::async_runtime::spawn_blocking(move || {
            receiver
                .recv_timeout(std::time::Duration::from_secs(IPC_TIMEOUT_SECONDS))
                .map_err(|_| "内置浏览器响应超时，请关闭浏览器后重试".to_string())?
        })
        .await
        .map_err(|_| "内置浏览器操作失败".to_string())?
    }
    #[cfg(not(windows))]
    Err("内置浏览器目前仅支持 Windows 桌面版".into())
}

#[cfg(test)]
#[path = "embedded_browser_tests.rs"]
mod tests;
