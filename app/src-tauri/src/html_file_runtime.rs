use crate::embedded_browser::BrowserBounds;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum PreviewAction {
    Start { html: String, bounds: BrowserBounds },
    Layout { bounds: Option<BrowserBounds> },
    Close,
}

// An opaque about:blank document in a separate, unprivileged WebView2. The
// renderer can supply the document, never a path, origin, policy or script API.
const SHELL: &str = concat!(
    "<!doctype html><meta charset=utf-8>",
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; ",
    "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; ",
    "connect-src 'none'; worker-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'\">",
    "<meta name=referrer content=no-referrer><meta http-equiv=x-dns-prefetch-control content=off>",
);

pub(crate) fn isolated_document(html: String) -> Result<String, String> {
    // Stay within NavigateToString's 2 MiB limit in either UTF-16 or UTF-8.
    const LIMIT: usize = 2 * 1024 * 1024;
    if html.is_empty()
        || html.contains('\0')
        || html.len() + SHELL.len() >= LIMIT
        || html.encode_utf16().count() + SHELL.len() >= LIMIT / 2
    {
        return Err("网页为空或超出交互预览上限，请用本机浏览器打开".into());
    }
    Ok(format!("{SHELL}{html}"))
}

#[tauri::command]
pub async fn html_file_preview(
    window: tauri::WebviewWindow,
    owner: String,
    request: PreviewAction,
) -> Result<&'static str, String> {
    if window.label() != "main"
        || owner.len() != 36
        || !owner
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return Err("文件预览会话无效".into());
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        let bounds = match &request {
            PreviewAction::Start { bounds, .. } => Some(bounds),
            PreviewAction::Layout { bounds } => bounds.as_ref(),
            PreviewAction::Close => None,
        };
        if let Some(bounds) = bounds {
            let size = window.inner_size().map_err(|_| "无法读取窗口尺寸")?;
            if !bounds.fits(size.width, size.height) {
                return Err("预览区域超出窗口，请调整窗口后重试".into());
            }
        }
        let app = window.app_handle().clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        window
            .with_webview(move |platform| {
                let result = crate::html_file_native::dispatch(platform, app, owner, request);
                let _ = sender.send(result);
            })
            .map_err(|_| "无法连接文件预览")?;
        tauri::async_runtime::spawn_blocking(move || {
            receiver
                .recv_timeout(std::time::Duration::from_secs(5))
                .map_err(|_| "文件预览响应超时".to_owned())?
        })
        .await
        .map_err(|_| "文件预览启动失败".to_owned())?
    }
    #[cfg(not(windows))]
    Err("交互预览目前仅支持 Windows 桌面版".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inline_content_has_fixed_restrictions_before_any_markup() {
        let input = "<script>document.title='loaded'</script>";
        let document = isolated_document(input.into()).unwrap();
        assert!(document.ends_with(input));
        for directive in [
            "default-src 'none'",
            "script-src 'unsafe-inline'",
            "connect-src 'none'",
            "form-action 'none'",
            "frame-src 'none'",
            "base-uri 'none'",
        ] {
            assert!(document.find(directive).unwrap() < document.find(input).unwrap());
        }
        assert!(!document.contains("unsafe-eval"));
        assert!(isolated_document("a\0b".into()).is_err());
        assert!(isolated_document("a".repeat(1024 * 1024)).is_err());
        assert!(isolated_document("中".repeat(700_000)).is_err());
    }

    #[test]
    fn layout_and_close_cannot_send_code_or_navigate() {
        for value in [
            r#"{"action":"layout","html":"<script>"}"#,
            r#"{"action":"navigate","url":"https://example.org"}"#,
        ] {
            assert!(serde_json::from_str::<PreviewAction>(value).is_err());
        }
    }
}
