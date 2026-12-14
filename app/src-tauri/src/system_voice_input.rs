//! 无系统浮窗的Windows听写，只向用户当前输入框返回文字，不向Agent提供录音工具。
use serde::Serialize;
use tauri::{ipc::Channel, WebviewWindow};
#[path = "voice_session.rs"]
mod session;
#[cfg(windows)]
#[path = "voice_recognition_windows.rs"]
mod platform;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum VoiceEvent {
    Listening,
    Partial { text: String },
    Final { text: String },
}

/// 仅用户前台主窗口可启动无界面听写，直到结束、取消、切走或达到时限。
#[tauri::command]
pub async fn recognize_voice_input(window: WebviewWindow, request_id: String, on_event: Channel<VoiceEvent>) -> Result<(), String> {
    session::validate(window.label(), &request_id)?;
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|_| "无法确认输入窗口")?.0 as usize;
        if !platform::foreground(hwnd) { return Err("请回到CodeGhost输入框后重试".into()); }
        let control = session::claim(&request_id)?;
        let result = tauri::async_runtime::spawn_blocking(move || platform::recognize(hwnd, control,
            |event| on_event.send(event).map_err(|_| "输入框已关闭".to_string()))).await;
        session::release(&request_id);
        result.map_err(|_| "语音输入未完成，请重试".to_string())?
    }
    #[cfg(not(windows))]
    { let _ = (window, on_event); Err("当前平台尚未支持内联语音输入".into()) }
}

/// 结束保留本次已识别文字；取消拒绝所有迟到结果，不操作其他应用。
#[tauri::command]
pub fn finish_voice_input(window: WebviewWindow, request_id: String, cancel: bool) -> Result<(), String> {
    session::validate(window.label(), &request_id)?;
    session::finish(&request_id, cancel)
}

pub(crate) fn cancel_active() { session::cancel_active(); }

