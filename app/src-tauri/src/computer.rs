//! 目标窗口授权与单次观察票据；截图和输入只存在于已授权的当前任务。
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::{Arc, Mutex, atomic::Ordering}, time::{Duration, Instant}};
use crate::{execution_mode::ExecutionMode, workspace::WorkspaceState};
#[cfg(windows)] use base64::Engine;

#[cfg(windows)]
pub(crate) use crate::computer_windows::WindowIdentity;
#[cfg(not(windows))]
#[derive(Clone)]
pub(crate) struct WindowIdentity;

#[derive(Default)]
pub(crate) struct ComputerRegistry { targets: Mutex<HashMap<String, (WindowIdentity, Instant)>> }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerWindow { pub id: String, pub title: String, pub process_id: u32 }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerCapabilities { pub supported: bool, pub platform: String, pub windows: Vec<ComputerWindow> }

pub(crate) fn random_id() -> Result<String, String> {
    let mut bytes = [0; 24]; getrandom::fill(&mut bytes).map_err(|_| "无法生成窗口观察标识")?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

impl ComputerRegistry {
    pub fn inventory(&self) -> Result<ComputerCapabilities, String> {
        #[cfg(windows)] {
            let mut targets = self.targets.lock().map_err(|_| "窗口授权状态不可用")?;
            targets.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(3600));
            if targets.len() > 192 { targets.clear(); }
            let mut windows = Vec::new();
            for (identity, title) in crate::computer_windows::inventory()? {
                // 目标描述只用于跨CLI核对同一个窗口，授权仍必须由宿主另行签发。
                let id = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&identity).map_err(|_| "窗口身份无法编码")?);
                windows.push(ComputerWindow { id: id.clone(), title, process_id: identity.pid });
                targets.insert(id, (identity, Instant::now()));
            }
            Ok(ComputerCapabilities { supported: true, platform: "windows".into(), windows })
        }
        #[cfg(not(windows))] {
            Ok(ComputerCapabilities { supported: false, platform: std::env::consts::OS.into(), windows: Vec::new() })
        }
    }
    pub fn selected(&self, token: &str) -> Result<WindowIdentity, String> {
        let targets = self.targets.lock().map_err(|_| "窗口授权状态不可用")?;
        #[cfg(windows)] if !targets.contains_key(token) && token.len() <= 1024 {
            let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(token).map_err(|_| "目标窗口身份无效")?;
            let identity: WindowIdentity = serde_json::from_slice(&bytes).map_err(|_| "目标窗口身份无效")?;
            crate::computer_windows::validate(&identity)?; return Ok(identity);
        }
        let (identity, at) = targets.get(token).ok_or("目标窗口选择已失效，请重新选择")?;
        if at.elapsed() >= Duration::from_secs(3600) { return Err("目标窗口选择已过期，请重新选择".into()); }
        #[cfg(windows)] crate::computer_windows::validate(identity)?;
        Ok(identity.clone())
    }
}

#[derive(Clone)]
pub(crate) struct ComputerObservation {
    pub id: String, pub at: Instant, pub bounds: [i32; 4], pub width: u32, pub height: u32, pub input_tick: u32,
    #[cfg(windows)] pub foreground: Option<WindowIdentity>,
}

/// 消费最新观察票据；空票据与重复输入不能重新使用失败动作之前的截图。
pub(crate) fn consume_observation(previous: &mut Option<ComputerObservation>, id: &str) -> Result<ComputerObservation, String> {
    let current = previous.as_mut().filter(|item| !id.is_empty() && item.id == id && item.at.elapsed() < Duration::from_secs(30))
        .ok_or("观察票据已过期或已使用，请重新观察")?;
    let observed = current.clone();
    current.id.clear();
    Ok(observed)
}

#[cfg(test)]
mod computer_observation_tests {
    use super::*;
    fn observation() -> Option<ComputerObservation> {
        Some(ComputerObservation { id: "ticket".into(), at: Instant::now(), bounds: [0, 0, 800, 600],
            width: 800, height: 600, input_tick: 0, #[cfg(windows)] foreground: None })
    }
    #[test]
    fn ticket_requires_latest_frame_and_only_consumes_once() {
        let mut current = observation();
        assert!(consume_observation(&mut current, "wrong").is_err());
        assert_eq!(consume_observation(&mut current, "ticket").unwrap().bounds, [0, 0, 800, 600]);
        assert!(consume_observation(&mut current, "ticket").is_err());
        assert!(consume_observation(&mut current, "").is_err());
    }
    #[test]
    fn expired_or_missing_frame_never_yields_input_authority() {
        let mut current = observation();
        current.as_mut().unwrap().at -= Duration::from_secs(31);
        assert!(consume_observation(&mut current, "ticket").is_err());
        assert!(consume_observation(&mut None, "ticket").is_err());
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ComputerRequest {
    Observe,
    Click { observation_id: String, x: u32, y: u32, #[serde(default)] right: bool },
    Scroll { observation_id: String, x: u32, y: u32, ticks: i32 },
    Text { observation_id: String, text: String },
    Key { observation_id: String, key: String },
}
impl ComputerRequest {
    pub(crate) fn observation_id(&self) -> Option<&str> {
        match self { Self::Observe => None, Self::Click {observation_id,..} | Self::Scroll {observation_id,..}
            | Self::Text {observation_id,..} | Self::Key {observation_id,..} => Some(observation_id) }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerResult {
    pub observation_id: String, pub title: String, pub width: u32, pub height: u32,
    pub controls: Vec<ComputerControl>, pub image_base64: String,
    pub note: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerControl { pub role: String, pub text: String, pub bounds: [i32; 4] }

pub(crate) fn operate(workspace: &WorkspaceState, mode: Option<ExecutionMode>, request: ComputerRequest) -> Result<ComputerResult, String> {
    let key = match mode { Some(ExecutionMode::Authorized { key, read_only: false }) => key,
        _ => return Err("电脑操作需要宿主签发的当轮窗口授权".into()) };
    let grant = workspace.computer_grant(&key.iter().map(|byte| format!("{byte:02x}")).collect::<String>())?;
    grant.check()?;
    #[cfg(windows)] { crate::computer_windows::operate(&grant, request) }
    #[cfg(not(windows))] { let _ = (grant, request); Err("此平台尚未实现原生电脑操作，请使用 Windows 版本".into()) }
}

pub(crate) fn start_stop_monitor(grant: &Arc<crate::run_access::RunGrant>) -> Result<(), String> {
    #[cfg(windows)] {
        let grant = grant.clone();
        std::thread::Builder::new().name("codeghost-computer-stop".into()).spawn(move || {
            while grant.check().is_ok() {
                if unsafe { windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x77) } < 0 {
                    grant.active.store(false, Ordering::Release); break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }).map_err(|_| "无法启动电脑操作停止监测")?;
    }
    Ok(())
}

#[tauri::command]
pub fn computer_capabilities(workspace: tauri::State<'_, WorkspaceState>) -> Result<ComputerCapabilities, String> {
    workspace.computer_inventory()
}
#[tauri::command]
pub async fn computer_operation(workspace: tauri::State<'_, WorkspaceState>, execution_mode: Option<ExecutionMode>, request: ComputerRequest) -> Result<ComputerResult, String> {
    let workspace = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || operate(&workspace, execution_mode, request)).await.map_err(|_| "窗口操作线程未完成")?
}
