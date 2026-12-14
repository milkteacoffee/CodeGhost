mod assets;
mod catalog;
mod daily;
mod metrics;
mod types;
pub mod maintenance;
pub mod portable;
pub mod measurement_export;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod safety_tests;

use super::{session::{self, Operation}, files};
use catalog::Catalog;
use crate::persistent_kv::PersistentKvStore;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use types::*;

#[derive(Default)]
struct DailySession { control: Arc<session::Session>, selection: Mutex<Selection> }
#[derive(Default)]
struct Runtime {
    sessions: Mutex<HashMap<String, Arc<DailySession>>>, gate: Mutex<()>, active: Mutex<Option<String>>,
    maintenances: Mutex<HashMap<String, Arc<maintenance::Session>>>,
    transfers: Mutex<HashMap<String, Arc<portable::Session>>>,
}
#[derive(Default)]
pub struct LibraryState(Arc<Runtime>);
impl LibraryState {
    fn session(&self, id: &str) -> Result<Arc<DailySession>, String> {
        self.0.sessions.lock().map_err(|_| "工具库会话锁失效")?.get(id).cloned().ok_or("工具库窗口已关闭".into())
    }
}
struct Active<'a> { runtime: &'a Runtime, id: String }
impl<'a> Active<'a> {
    fn begin(runtime: &'a Runtime) -> Result<Self, String> {
        let id = session::new_id();
        *runtime.active.lock().map_err(|_| "运行标识锁失效")? = Some(id.clone());
        Ok(Self { runtime, id })
    }
}
impl Drop for Active<'_> {
    fn drop(&mut self) { if let Ok(mut active) = self.runtime.active.lock() { *active = None; } }
}
fn store(app: &AppHandle) -> Result<PersistentKvStore, String> {
    PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_| "应用本地存储不可用")?)
}
fn gate(runtime: &Runtime) -> Result<std::sync::MutexGuard<'_, ()>, String> {
    runtime.gate.try_lock().map_err(|_| "工具库已有选择、预检或运行；当前串行执行，请等待或停止原任务".into())
}

#[tauri::command]
pub fn local_tool_library_begin(state: State<'_, LibraryState>) -> Result<String, String> {
    super::platform()?;
    let mut sessions = state.0.sessions.lock().map_err(|_| "工具库会话锁失效")?;
    if sessions.len() >= 4 { return Err("请先关闭旧工具库窗口，最多 4 个".into()); }
    let id = session::new_id();
    sessions.insert(id.clone(), Arc::new(DailySession::default()));
    Ok(id)
}
#[tauri::command]
pub fn local_tool_library_close(state: State<'_, LibraryState>, session_id: String) -> Result<(), String> {
    if let Some(session) = state.0.sessions.lock().map_err(|_| "工具库会话锁失效")?.remove(&session_id) {
        session.control.invalidate()?;
    }
    Ok(())
}
#[tauri::command]
pub fn local_tool_library_cancel(state: State<'_, LibraryState>, session_id: String) -> Result<bool, String> {
    state.session(&session_id)?.control.cancel()
}
#[tauri::command]
pub async fn local_tool_library_snapshot(app: AppHandle, state: State<'_, LibraryState>) -> Result<LibraryView, String> {
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = store(&app)?;
        let active = runtime.active.lock().map_err(|_| "运行标识锁失效")?;
        Catalog(&store).snapshot(active.as_deref())
    }).await.map_err(|_| "读取工具库失败")?
}
#[tauri::command]
pub async fn local_tool_library_register(app: AppHandle, state: State<'_, LibraryState>, session_id: String,
    confirmed: bool) -> Result<Option<Registration>, String> {
    if !confirmed { return Err("请先确认只在本地读取清单及其列出的样本资产".into()); }
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let selected = app.dialog().file().set_title("登记本机 U 首版本：读取清单及同目录所列样本/预期，仅本地校验")
            .add_filter("首版本清单 .version.json", &["json"]).blocking_pick_file();
        operation.restart_clock();
        let Some(selected) = selected else { operation.finish()?; return Ok(None); };
        let path = selected.into_path().map_err(|_| "请选择本机文件")?;
        let loaded = assets::load(&path, &|| operation.check())?;
        let entry = loaded.registration();
        let store = store(&app)?;
        operation.commit(|| Catalog(&store).register(&entry))?;
        Ok(Some(entry))
    }).await.map_err(|_| "登记任务异常；请刷新查看实际状态")?
}
#[tauri::command]
pub async fn local_tool_library_select(app: AppHandle, state: State<'_, LibraryState>, session_id: String,
    registration_id: String) -> Result<Selection, String> {
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let mut selection = session.selection.lock().map_err(|_| "批次状态锁失效")?;
        *selection = Selection::default();
        let store = store(&app)?;
        let entry = Catalog(&store).registration(&registration_id)?;
        if Catalog(&store).active(&entry.tool_id)?.id != entry.id { return Err("请选择当前活动版本；旧版本需重验并确认切换后使用".into()); }
        let _pins = assets::registered(&entry, &|| operation.check())?;
        operation.finish()?;
        selection.registration_id = Some(entry.id);
        Ok(selection.clone())
    }).await.map_err(|_| "选择工具任务异常")?
}
#[tauri::command]
pub async fn local_tool_library_pick(app: AppHandle, state: State<'_, LibraryState>, session_id: String,
    role: String) -> Result<Selection, String> {
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let mut selection = session.selection.lock().map_err(|_| "批次状态锁失效")?;
        selection.preflight = None;
        if selection.registration_id.is_none() { return Err("先选择固定工具版本".into()); }
        let dialog = app.dialog().file();
        let selected = match role.as_str() {
            "inputs" => dialog.set_title("选择本批新输入 CSV，最多 8 份，按显示顺序追加")
                .add_filter("UTF-8 CSV", &["csv"]).blocking_pick_files(),
            "destination" => dialog.set_title("选择本批新的空成果目录，不复用上批授权")
                .blocking_pick_folder().map(|path| vec![path]),
            _ => return Err("日常运行仅能选择新输入或新成果目录".into()),
        };
        operation.restart_clock();
        operation.check()?;
        if let Some(selected) = selected {
            let paths = selected.into_iter().map(|path| path.into_path().map_err(|_| "仅支持本机文件".to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            if role == "destination" {
                let destination = files::select_output(&paths[0])?;
                app.state::<crate::workspace::WorkspaceState>().authorize_root(&destination.path)?;
                selection.destination = Some(destination);
            } else {
                let mut temporary = session::Selection::default();
                super::select_sources(&mut temporary, session::Role::Inputs, paths)?;
                selection.inputs = temporary.samples.remove(&session::Role::Inputs).unwrap_or_default();
            }
        }
        operation.finish()?;
        Ok(selection.clone())
    }).await.map_err(|_| "选择本批文件任务异常")?
}
#[tauri::command]
pub async fn local_tool_library_preflight(app: AppHandle, state: State<'_, LibraryState>, session_id: String) -> Result<Selection, String> {
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let mut selection = session.selection.lock().map_err(|_| "批次状态锁失效")?;
        selection.preflight = None;
        let store = store(&app)?;
        let result = daily::preflight(&Catalog(&store), &selection, &mut operation)?;
        selection.preflight = Some(result);
        Ok(selection.clone())
    }).await.map_err(|_| "预检任务异常")?
}
#[tauri::command]
pub async fn local_tool_library_run(app: AppHandle, state: State<'_, LibraryState>, session_id: String,
    preflight_id: String) -> Result<RunView, String> {
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let mut selection = session.selection.lock().map_err(|_| "批次状态锁失效")?;
        let path = &selection.destination.as_ref().ok_or("输出目录未授权")?.path;
        let _lease = super::NativeLease::acquire(&app, path)?;
        let active = Active::begin(&runtime)?;
        let store = store(&app)?;
        let result = daily::execute(&Catalog(&store), &mut selection,
            daily::RunRequest { preflight_id: &preflight_id, owner: &active.id }, &mut operation);
        selection.inputs.clear();
        selection.destination = None;
        selection.preflight = None;
        result
    }).await.map_err(|_| "运行异常中断；请刷新历史，不要把目录残留当成功")?
}
#[tauri::command]
pub async fn local_tool_library_inspect(app: AppHandle, state: State<'_, LibraryState>, session_id: String,
    run_id: String) -> Result<RunView, String> {
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let store = store(&app)?;
        let result = daily::inspect(&Catalog(&store), &run_id)?;
        operation.finish()?;
        if result.integrity == "verified" { app.state::<crate::workspace::WorkspaceState>().authorize_root(&result.record.destination.path)?; }
        Ok(result)
    }).await.map_err(|_| "复核运行成果失败")?
}
#[tauri::command]
pub async fn local_tool_library_cleanup(app: AppHandle, state: State<'_, LibraryState>, session_id: String,
    request: Cleanup) -> Result<(), String> {
    let session = state.session(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let store = store(&app)?;
        operation.commit(|| Catalog(&store).cleanup(&request))
    }).await.map_err(|_| "清理索引失败；不会删除用户文件")?
}
