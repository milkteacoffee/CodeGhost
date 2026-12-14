//! 原生宿主签发不可猜测的当轮授权；模型工具参数只能使用宿主已有租约，不能扩大访问。
use serde::Deserialize;
use std::{collections::HashMap, path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use crate::{execution_mode::ExecutionMode, workspace::WorkspaceState};

const MAX_ACTIVE_GRANTS: usize = 64;
const GRANT_LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);

pub(crate) fn parse_key(value: &str) -> Result<[u8; 32], String> {
    if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) { return Err("任务访问授权格式无效".into()); }
    let mut key = [0; 32];
    for (index, slot) in key.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).map_err(|_| "任务访问授权格式无效")?;
    }
    Ok(key)
}

pub(crate) struct RunGrant {
    pub root: PathBuf,
    pub full_access: bool,
    pub command_control: bool,
    pub read_only: bool,
    pub computer: bool,
    pub computer_desktop: bool,
    pub computer_target: Option<crate::computer::WindowIdentity>,
    pub computer_observation: Mutex<Option<crate::computer::ComputerObservation>>,
    pub run_id: String,
    pub active: AtomicBool,
    deadline: Instant,
}
impl RunGrant {
    pub fn check(&self) -> Result<(), String> {
        if !self.active.load(Ordering::Acquire) || Instant::now() >= self.deadline { return Err("本轮访问授权已撤销或过期".into()); }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct RunAccessRegistry { grants: Mutex<HashMap<[u8; 32], Arc<RunGrant>>> }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunAccessRequest {
    pub workspace_path: String,
    pub run_id: String,
    pub execution_mode: ExecutionMode,
    pub access_scope: String,
    #[serde(default)] pub read_only: bool,
    #[serde(default)] pub computer: bool,
    #[serde(default)] pub computer_target: Option<String>,
}

impl RunAccessRegistry {
    pub fn issue(&self, root: PathBuf, request: &RunAccessRequest, target: Option<crate::computer::WindowIdentity>) -> Result<String, String> {
        if request.run_id.is_empty() || request.run_id.len() > 256 || request.run_id.chars().any(char::is_control)
            || !matches!(request.access_scope.as_str(), "project" | "machine")
            || matches!(request.execution_mode, ExecutionMode::Authorized { .. }) { return Err("宿主任务访问请求无效".into()); }
        let mut grants = self.grants.lock().map_err(|_| "任务授权状态不可用")?;
        grants.retain(|_, grant| grant.check().is_ok());
        if grants.len() >= MAX_ACTIVE_GRANTS { return Err("活动任务授权过多，请先停止已结束的任务".into()); }
        let mut key = [0; 32]; getrandom::fill(&mut key).map_err(|_| "无法生成本轮访问授权")?;
        let read_only = request.read_only || request.execution_mode.read_only();
        let full_access = request.access_scope == "machine" && !read_only;
        let computer_desktop = request.computer && request.computer_target.as_deref() == Some("desktop-auto");
        if request.computer && (read_only || request.execution_mode.read_only()
            || !computer_desktop && (!full_access || target.is_none())) {
            return Err("电脑控制需要可写执行任务和已启用的电脑能力".into());
        }
        let command_control = request.execution_mode == ExecutionMode::Fullauto && !read_only;
        let grant = Arc::new(RunGrant { root, full_access, command_control, read_only,
            computer: request.computer, computer_desktop, run_id: request.run_id.clone(), active: AtomicBool::new(true),
            computer_target: target, computer_observation: Mutex::new(None), deadline: Instant::now() + GRANT_LIFETIME });
        if grant.computer { crate::computer::start_stop_monitor(&grant)?; }
        grants.insert(key, grant);
        Ok(key.iter().map(|byte| format!("{byte:02x}")).collect())
    }
    pub fn get(&self, key: &[u8; 32]) -> Result<Arc<RunGrant>, String> {
        let grant = self.grants.lock().map_err(|_| "任务授权状态不可用")?.get(key).cloned().ok_or("本轮访问授权不存在")?;
        grant.check()?; Ok(grant)
    }
    pub fn revoke(&self, key: &[u8; 32]) -> Result<(), String> {
        if let Some(grant) = self.grants.lock().map_err(|_| "任务授权状态不可用")?.remove(key) {
            grant.active.store(false, Ordering::Release);
        }
        Ok(())
    }
}

/** 只有可信界面/CLI宿主调用此入口；文件工具定义不提供签发授权的能力。 */
#[tauri::command]
pub fn begin_run_access(app: tauri::AppHandle, workspace: tauri::State<'_, WorkspaceState>, request: RunAccessRequest) -> Result<String, String> {
    use tauri::Manager;
    let store = crate::persistent_kv::PersistentKvStore::from_app_data(&app.path().app_data_dir().map_err(|_| "无法读取能力设置目录")?)?;
    check_computer_preferences(&store, &request)?;
    workspace.begin_run_access(&request)
}

/// 自动桌面授权必须复核本机保存的开关，旧请求或模型参数不能自行启用。
pub(crate) fn check_computer_preferences(store: &crate::persistent_kv::PersistentKvStore, request: &RunAccessRequest) -> Result<(), String> {
    if request.computer {
        let raw = store.get("codeghost.prefs.v1")?;
        let prefs: serde_json::Value = serde_json::from_str(raw.as_deref().unwrap_or("{}")).map_err(|_| "电脑能力设置无效")?;
        if prefs["executionAccess"]["computerEnabled"].as_bool() != Some(true) {
            return Err("电脑控制尚未启用，请在设置的能力设置中开启".into());
        }
    }
    Ok(())
}
#[tauri::command]
pub fn revoke_run_access(workspace: tauri::State<'_, WorkspaceState>, grant: String) -> Result<(), String> {
    workspace.revoke_run_access(&grant)
}
#[tauri::command]
pub fn run_access_active(workspace: tauri::State<'_, WorkspaceState>, grant: String) -> bool { workspace.run_access_active(&grant) }
