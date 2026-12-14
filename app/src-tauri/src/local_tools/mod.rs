pub(crate) mod contract;
mod csv;
pub(crate) mod engine;
mod execution;
pub(crate) mod files;
mod preview;
mod session;
pub(crate) mod library;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod lifecycle_tests;
#[cfg(test)]
mod safety_tests;
#[cfg(test)]
mod csv_roundtrip_tests;

use contract::{hash, json_bytes, Contract, Delimiter};
use session::{Operation, Role, Session};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

pub use session::LocalToolState;

#[tauri::command]
pub fn local_tool_validate(contract: Contract) -> Result<Contract, String> {
    contract.validate()?;
    Ok(contract)
}

fn platform() -> Result<(), String> {
    if !cfg!(windows) { return Err("本地工具制作首版仅支持 Windows 10/11；未在其他系统宣称同等文件保护".into()); }
    Ok(())
}

#[tauri::command]
pub fn local_tool_begin(state: State<'_, LocalToolState>) -> Result<String, String> {
    platform()?;
    state.begin()
}

#[tauri::command]
pub fn local_tool_close(state: State<'_, LocalToolState>, session_id: String) -> Result<(), String> { state.close(&session_id) }

#[tauri::command]
pub fn local_tool_cancel(state: State<'_, LocalToolState>, session_id: String) -> Result<bool, String> {
    state.session(&session_id)?.cancel()
}

#[tauri::command]
pub async fn local_tool_invalidate(state: State<'_, LocalToolState>, session_id: String) -> Result<(), String> {
    let session = state.session(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || session.invalidate()).await.map_err(|_| "撤销验证任务失败")?
}

#[tauri::command]
pub async fn local_tool_pick(app: AppHandle, state: State<'_, LocalToolState>, session_id: String,
    role: Role) -> Result<session::Selection, String> {
    let session = state.session(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || pick(&app, session, role)).await.map_err(|_| "选择文件任务失败")?
}

fn choose(app: &AppHandle, role: Role) -> Result<Option<Vec<PathBuf>>, String> {
    let dialog = app.dialog().file().set_title(match role {
        Role::Inputs => "选择制作输入 CSV（按选择结果顺序追加；最多 8 份）",
        Role::Expected => "选择你确认的制作期望 CSV（平台只读，不会改答案）",
        Role::Holdout => "选择未参与制作的保留输入 CSV（仅本地验证）",
        Role::HoldoutExpected => "选择独立保留输入的期望 CSV（仅本地验证）",
        Role::Destination => "选择本次新建的空成果目录（不会覆盖文件）",
    });
    let selected = if role == Role::Destination { dialog.blocking_pick_folder().map(|item| vec![item]) }
        else if matches!(role, Role::Expected | Role::HoldoutExpected) {
            dialog.add_filter("UTF-8 CSV", &["csv"]).blocking_pick_file().map(|item| vec![item])
        } else { dialog.add_filter("UTF-8 CSV", &["csv"]).blocking_pick_files() };
    selected.map(|items| items.into_iter().map(|item| item.into_path().map_err(|_| "文件选择必须是本机路径".into())).collect()).transpose()
}

fn pick(app: &AppHandle, session: Arc<Session>, role: Role) -> Result<session::Selection, String> {
    let mut operation = Operation::begin(session.clone())?;
    let selected = choose(app, role)?;
    operation.restart_clock();
    operation.check()?;
    let mut data = session.data.lock().map_err(|_| "制作状态锁失效")?;
    if data.activated.is_some() { return Err("首版本已激活，请新开制作会话".into()); }
    let Some(paths) = selected else { operation.finish()?; return Ok(data.selection.clone()); };
    let mut selection = data.selection.clone();
    if role == Role::Destination {
        let destination = files::select_output(&paths[0])?;
        app.state::<crate::workspace::WorkspaceState>().authorize_root(&destination.path)?;
        selection.destination = Some(destination);
    }
    else { select_sources(&mut selection, role, paths)?; }
    operation.finish()?;
    data.selection = selection.clone();
    data.frozen = None;
    data.trial = None;
    Ok(selection)
}

fn select_sources(selection: &mut session::Selection, role: Role, paths: Vec<PathBuf>) -> Result<(), String> {
    if paths.is_empty() || paths.len() > contract::MAX_FILES { return Err("每组选择 1～8 个文件".into()); }
    let sources = paths.iter().map(|path| {
        if !path.extension().is_some_and(|item| item.eq_ignore_ascii_case("csv")) { return Err("首版仅支持 .csv 文件".into()); }
        let loaded = files::load(path, contract::MAX_FILE_BYTES)?;
        std::str::from_utf8(&loaded.bytes).map_err(|_| "请提供 UTF-8 CSV，不自动转换未知编码")?;
        Ok(loaded.source)
    }).collect::<Result<Vec<_>, String>>()?;
    selection.samples.insert(role, sources);
    if selection.samples.values().flatten().map(|item| item.bytes).sum::<usize>() > contract::MAX_SOURCE_BYTES {
        return Err("全部源文件合计超过 12 MiB".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn local_tool_preview(state: State<'_, LocalToolState>, session_id: String,
    delimiter: Delimiter) -> Result<preview::Preview, String> {
    let session = state.session(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut operation = Operation::begin(session.clone())?;
        let data = session.data.lock().map_err(|_| "制作状态锁失效")?;
        let result = preview::preview(&data.selection, delimiter, &operation)?;
        operation.finish()?;
        Ok(result)
    }).await.map_err(|_| "预览任务失败")?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenResult { candidate_id: String, frozen: contract::Frozen }

#[tauri::command]
pub async fn local_tool_freeze(state: State<'_, LocalToolState>, session_id: String,
    contract: Contract) -> Result<FrozenResult, String> {
    let session = state.session(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut operation = Operation::begin(session.clone())?;
        let mut data = session.data.lock().map_err(|_| "制作状态锁失效")?;
        data.frozen = None;
        data.trial = None;
        let frozen = session::freeze(&data, contract)?;
        let candidate_id = hash(&json_bytes(&frozen)?);
        operation.finish()?;
        data.frozen = Some(frozen.clone());
        Ok(FrozenResult { candidate_id, frozen })
    }).await.map_err(|_| "冻结合同任务失败")?
}

struct NativeLease { directory: PathBuf, id: String }
impl NativeLease {
    fn acquire(app: &AppHandle, path: &str) -> Result<Self, String> {
        let directory = app.path().app_local_data_dir().map_err(|_| "应用目录不可用")?.join("workspace-locks");
        let id = crate::workspace_lock::acquire_native(&directory, path, false, None)?;
        Ok(Self { directory, id })
    }
}
impl Drop for NativeLease {
    fn drop(&mut self) {
        if crate::workspace_lock::release_in(&self.directory, &self.id).is_err() {
            eprintln!("本地工具工作区锁释放失败，请关闭应用后重试");
        }
    }
}

#[tauri::command]
pub async fn local_tool_run(app: AppHandle, state: State<'_, LocalToolState>, session_id: String,
    candidate_id: String, verification_id: Option<String>) -> Result<serde_json::Value, String> {
    let session = state.session(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut operation = Operation::begin(session.clone())?;
        let mut data = session.data.lock().map_err(|_| "制作状态锁失效")?;
        let destination = &data.frozen.as_ref().ok_or("先冻结合同")?.destination.path;
        let _lease = NativeLease::acquire(&app, destination)?;
        if let Some(verification) = verification_id {
            serde_json::to_value(execution::activate(&mut data, (&candidate_id, &verification), &mut operation)?)
        } else { serde_json::to_value(execution::trial(&mut data, &candidate_id, &mut operation)?) }
            .map_err(|_| "制作结果序列化失败".into())
    }).await.map_err(|_| "受限执行任务失败")?
}
