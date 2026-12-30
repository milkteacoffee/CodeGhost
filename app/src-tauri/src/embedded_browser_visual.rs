use crate::embedded_browser::{check_owner, protected_origin, website_url};
use serde::{Deserialize, Serialize};

#[cfg(windows)]
#[path = "embedded_browser_visual_windows.rs"]
mod native;

#[cfg(windows)]
pub(crate) use native::rendering;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Up,
    Down,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Observe,
    Scroll,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VisualRequest {
    owner: String,
    url: String,
    action: Action,
    direction: Option<Direction>,
}

impl VisualRequest {
    fn check(&self, protected: Option<&str>) -> Result<(), String> {
        check_owner(&self.owner)?;
        if !self.owner.starts_with("agent-") {
            return Err("视觉检索仅可读取专用的 Agent 标签页".into());
        }
        website_url(&self.url, protected)?;
        match (&self.action, self.direction) {
            (Action::Observe, None) | (Action::Scroll, Some(_)) => Ok(()),
            _ => Err("仅翻页操作需要指定向上或向下".into()),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Diagnostics {
    viewport_width: u32,
    viewport_height: u32,
    overflow_x: bool,
    broken_images: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualResult {
    image_base64: String,
    width: u32,
    height: u32,
    url: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    diagnostics: Option<Diagnostics>,
}

#[tauri::command]
pub async fn embedded_browser_visual(
    window: tauri::WebviewWindow,
    request: VisualRequest,
) -> Result<VisualResult, String> {
    request.check(protected_origin(&window)?.as_deref())?;
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || native::run(window, request))
            .await
            .map_err(|_| "无法读取内置网页".to_string())?
    }
    #[cfg(not(windows))]
    Err("内置浏览器目前仅支持 Windows 桌面版".into())
}

#[cfg(test)]
#[path = "embedded_browser_visual_tests.rs"]
mod tests;
