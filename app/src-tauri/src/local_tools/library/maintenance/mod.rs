pub mod types;
pub mod bundle;
mod candidate;
mod regression;
mod publish;
mod privacy;
mod selection;
#[cfg(test)] mod tests;
#[cfg(test)] mod safety_tests;
#[cfg(test)] #[path = "../portable/maintenance_tests.rs"] mod transfer_tests;

use super::{catalog::Catalog, gate, store, LibraryState};
use crate::local_tools::session::{self, Operation};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};
use types::*;

#[derive(Default)]
pub struct Session { pub control: Arc<session::Session>, pub data: Mutex<Option<Data>> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Begin { pub session_id: String, pub view: View }
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Action {
    Snapshot, Invalidate, Diagnose, Update { draft: Draft }, AddCase { request: CaseRequest }, RemoveCase { id: String },
    Revise { id: String, reject: bool, reason: String, confirmed: bool }, Destination,
    Freeze { confirmed: bool }, Regress { candidate_id: String },
    Activate { candidate_id: String, verification_id: String, confirmed: bool },
    ReviewVersion { id: String }, Switch { review_id: String, reason: String, confirmed: bool },
    Preview { case_ids: Vec<String> }, ReviewPurge { id: String }, Purge { review_id: String, confirmed: bool },
    ClearAudit { id: String, revision: String, confirmed: bool },
}
impl LibraryState {
    fn maintenance(&self, id: &str) -> Result<Arc<Session>, String> {
        self.0.maintenances.lock().map_err(|_| "维护会话锁失效")?.get(id).cloned().ok_or("维护窗口已关闭".into())
    }
}
pub fn view(catalog: &Catalog<'_>, data: &Data) -> Result<View, String> {
    Ok(View { baseline: data.baseline.clone(), catalog_revision: data.catalog_revision.clone(), versions: catalog.versions(&data.baseline.tool_id)?,
        contract: data.contract.clone(), intent: data.intent.clone(), cases: data.cases.clone(), destination: data.destination.clone(),
        candidate: data.candidate.clone(), regression: data.regression.clone(), review: data.review.clone(), activated: data.activated.clone(),
        trials: data.trials, changes: catalog.changes(&data.baseline.tool_id)?, preview: data.preview.clone(), purge_review: data.purge_review.clone(),
        notice: data.notice.clone(), artifacts: data.artifacts.clone(), diagnoses: data.diagnoses.clone() })
}
#[tauri::command]
pub async fn local_tool_maintenance_begin(app: AppHandle, state: State<'_, LibraryState>, registration_id: String) -> Result<Begin, String> {
    crate::local_tools::platform()?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut sessions = runtime.maintenances.lock().map_err(|_| "维护会话锁失效")?;
        if sessions.len() >= 4 { return Err("请先关闭旧维护窗口，最多 4 个".into()); }
        let session = Arc::new(Session::default());
        let mut operation = Operation::begin(session.control.clone())?;
        let store = store(&app)?; let catalog = Catalog(&store);
        let data = candidate::start(&catalog, &registration_id, &|| operation.check())?;
        let view = view(&catalog, &data)?;
        operation.finish()?;
        *session.data.lock().map_err(|_| "维护状态锁失效")? = Some(data);
        let id = session::new_id(); sessions.insert(id.clone(), session);
        Ok(Begin { session_id: id, view })
    }).await.map_err(|_| "打开维护任务异常")?
}
#[tauri::command]
pub fn local_tool_maintenance_cancel(state: State<'_, LibraryState>, session_id: String) -> Result<bool, String> {
    state.maintenance(&session_id)?.control.cancel()
}
#[tauri::command]
pub fn local_tool_maintenance_close(state: State<'_, LibraryState>, session_id: String) -> Result<(), String> {
    if let Some(session) = state.0.maintenances.lock().map_err(|_| "维护会话锁失效")?.remove(&session_id) { session.control.invalidate()?; }
    Ok(())
}
#[tauri::command]
pub async fn local_tool_maintenance_action(app: AppHandle, state: State<'_, LibraryState>, session_id: String, action: Action) -> Result<View, String> {
    let session = state.maintenance(&session_id)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?;
        let mut operation = Operation::begin(session.control.clone())?;
        let store = store(&app)?; let catalog = Catalog(&store);
        let mut data = session.data.lock().map_err(|_| "维护状态锁失效")?;
        let data = data.as_mut().ok_or("维护状态已释放")?;
        if !matches!(action, Action::Snapshot) {
            if data.activated.is_some() { return Err("本次维护已切换，请关闭后重新打开".into()); }
            candidate::current(&catalog, data)?;
        }
        match action {
            Action::Snapshot => { operation.finish()?; }
            Action::Invalidate => { data.invalidate(); operation.finish()?; }
            Action::Diagnose => { let diagnoses = regression::diagnose(data, &|| operation.check())?; operation.finish()?; data.diagnoses = diagnoses; }
            Action::Update { draft } => { candidate::update(data, draft)?; operation.finish()?; }
            Action::AddCase { request } => selection::add(&app, data, request, &mut operation)?,
            Action::RemoveCase { id } => {
                let case = data.cases.iter().find(|case| case.id == id).ok_or("案例不存在")?;
                if case.inherited { return Err("不能移除基线案例".into()); }
                data.invalidate(); data.cases.retain(|case| case.id != id); operation.finish()?;
            }
            Action::Revise { id, reject, reason, confirmed } => selection::revise(&app, data, &id, reject, &reason, confirmed, &mut operation)?,
            Action::Destination => {
                if let Some(destination) = selection::destination(&app, &mut operation)? { data.invalidate(); data.destination = Some(destination); }
                operation.finish()?;
            }
            Action::Freeze { confirmed } => {
                if !confirmed { return Err("冻结候选需确认修改目标、规则和样本本地保存范围".into()); }
                data.invalidate(); let frozen = candidate::freeze(&catalog, data)?;
                regression::LoadedCases::load(&frozen.cases, &|| operation.check())?;
                operation.finish()?; data.candidate = Some(frozen);
            }
            Action::Regress { candidate_id } => publish::regress(&catalog, data, &candidate_id, &mut operation)?,
            Action::Activate { candidate_id, verification_id, confirmed } => {
                let path = data.destination.as_ref().ok_or("尚未选择资产目录")?.path.clone();
                let _lease = crate::local_tools::NativeLease::acquire(&app, &path)?;
                publish::activate(&catalog, data, &candidate_id, &verification_id, confirmed, &mut operation)?;
            }
            Action::ReviewVersion { id } => publish::review_version(&catalog, data, &id, &mut operation)?,
            Action::Switch { review_id, reason, confirmed } => publish::switch(&catalog, data, &review_id, &reason, confirmed, &mut operation)?,
            Action::Preview { case_ids } => { let preview = selection::preview(data, &case_ids, &|| operation.check())?; operation.finish()?; data.preview = Some(preview); }
            Action::ReviewPurge { id } => privacy::review(&catalog, data, &id, &mut operation)?,
            Action::Purge { review_id, confirmed } => {
                let target_id = &data.purge_review.as_ref().ok_or("删除审阅已失效")?.target_id;
                let target = catalog.registration(target_id)?;
                let _lease = crate::local_tools::NativeLease::acquire(&app, &target.root.path)?;
                privacy::purge(&catalog, data, &review_id, confirmed, &mut operation)?;
            }
            Action::ClearAudit { id, revision, confirmed } => {
                operation.commit(|| catalog.clear_change(&id, &revision, confirmed))?;
                data.catalog_revision = catalog.current_revision()?; data.invalidate();
            }
        }
        view(&catalog, data)
    }).await.map_err(|_| "维护任务异常，请重新打开查看实际版本与审计；没有自动重试")?
}
