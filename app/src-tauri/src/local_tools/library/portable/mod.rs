mod format;
mod types;
mod verify;
pub(super) mod export;
pub(super) mod import;
mod quarantine;
mod actions;
pub mod native;
#[cfg(test)] pub(super) mod tests;
#[cfg(test)] mod safety_tests;
#[cfg(test)] mod csv_output_tests;
#[cfg(test)] mod node_compat_tests;
#[cfg(test)] mod output_authorization_tests;
#[cfg(test)] mod output_integrity_tests;

use super::{catalog::Catalog, gate, store, LibraryState, types::Registration};
use crate::local_tools::{contract::{hash, json_bytes}, session::{self, Operation}};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};
use types::*;

#[derive(Default)]
pub struct Session { pub control: Arc<session::Session>, data: Mutex<Option<Data>> }
#[derive(Default)]
struct Data { view: View, export_entry: Option<Registration>, export_revision: Option<String>, imported: Option<import::Import>, trials: usize }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Begin { session_id: String, view: View }
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Action {
    Snapshot, Destination, Discard,
    PreviewExport { license: String, case_ids: Vec<String>, confirmed: bool },
    Export { review_id: String, confirmed: bool }, Pick { confirmed: bool },
    Bind { sha256: String, confirmed: bool }, CopyIdentity { tool_id: String, name: String }, Verify,
    Activate { verification_id: String, confirmed: bool },
}
const WARNING: &str = "内容散列只证明清单一致，不是可信签名或业务正确性。仅当前版本携带规则/案例，其他版本链是来源元数据，不能直接恢复历史运行。旧机路径、授权与通过状态不会转移。许可为用户声明，不是权利审查。规则值、案例标签与修订原因仍可能敏感；样本默认排除，选中案例会包含其全部输入、期望和旧期望，共享内容可能被多个案例引用。";
impl LibraryState {
    fn transfer(&self, id: &str) -> Result<Arc<Session>, String> {
        self.0.transfers.lock().map_err(|_| "迁移会话锁失效")?.get(id).cloned().ok_or("资产窗口已关闭".into())
    }
}
fn view(catalog: &Catalog<'_>, data: &Data) -> Result<View, String> {
    let mut result = data.view.clone();
    if let Some(imported) = &data.imported {
        result.local_contract = Some(imported.contract.clone());
        result.proofs = imported.proofs.clone(); result.verification_id = imported.verification_id.clone();
        if let Some(review) = &mut result.review {
            review.missing = imported.package.blobs.iter().filter(|blob| blob.content.is_none() && !imported.bindings.contains_key(&blob.sha256))
                .map(|blob| BlobRef { sha256: blob.sha256.clone(), bytes: blob.bytes }).collect();
            review.conflicts = catalog.versions(&imported.contract.tool_id)?.into_iter().map(|entry| entry.contract.name).collect();
        }
    }
    if let Some(review) = &mut result.review {
        review.id = hash(&json_bytes(&(&review.package, &result.destination, &data.export_revision))?);
    }
    Ok(result)
}
fn review(package: Package) -> Result<Review, String> {
    Ok(Review { id: String::new(), canonical_json: String::from_utf8(json_bytes(&package)?).map_err(|_| "开放预览编码失败")?,
        package, missing: vec![], conflicts: vec![], warning: WARNING.into() })
}
#[tauri::command]
pub async fn local_tool_transfer_begin(app: AppHandle, state: State<'_, LibraryState>, registration_id: Option<String>) -> Result<Begin, String> {
    crate::local_tools::platform()?; let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?; let store = store(&app)?; let catalog = Catalog(&store);
        let control = Arc::new(session::Session::default()); let mut operation = Operation::begin(control.clone())?;
        let mut data = Data::default(); data.view.mode = if registration_id.is_some() { "export" } else { "import" }.into();
        if let Some(id) = registration_id {
            let entry = catalog.registration(&id)?;
            data.view.review = Some(review(export::prepare(&catalog, &entry, "UNLICENSED", &[], &|| operation.check())?)?);
            data.export_revision = Some(catalog.current_revision()?); data.export_entry = Some(entry);
        }
        operation.finish()?; let view = view(&catalog, &data)?;
        let mut sessions = runtime.transfers.lock().map_err(|_| "迁移窗口锁失效")?;
        if sessions.len() >= 4 { return Err("最多 4 个资产窗口，请先关闭旧窗口".into()); }
        let id = session::new_id(); sessions.insert(id.clone(), Arc::new(Session { control, data: Mutex::new(Some(data)) }));
        Ok(Begin { session_id: id, view })
    }).await.map_err(|_| "打开工具资产窗口异常")?
}
#[tauri::command]
pub fn local_tool_transfer_cancel(state: State<'_, LibraryState>, session_id: String) -> Result<bool, String> { state.transfer(&session_id)?.control.cancel() }
#[tauri::command]
pub fn local_tool_transfer_close(state: State<'_, LibraryState>, session_id: String) -> Result<(), String> {
    if let Some(session) = state.0.transfers.lock().map_err(|_| "迁移会话锁失效")?.remove(&session_id) { session.control.invalidate()?; }
    Ok(())
}
#[tauri::command]
pub async fn local_tool_transfer_action(app: AppHandle, state: State<'_, LibraryState>, session_id: String, action: Action) -> Result<View, String> {
    let session = state.transfer(&session_id)?; let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = gate(&runtime)?; let mut operation = Operation::begin(session.control.clone())?;
        let store = store(&app)?; let catalog = Catalog(&store);
        let mut data = session.data.lock().map_err(|_| "迁移数据锁失效")?; let data = data.as_mut().ok_or("资产窗口已释放")?;
        if data.view.completed && !matches!(action, Action::Snapshot) { return Err("本次导出/导入已完成，请关闭后重新打开".into()); }
        actions::execute(&app, &catalog, data, action, &mut operation)?;
        view(&catalog, data)
    }).await.map_err(|_| "工具资产任务异常；未自动重试，请从工具库核对实际状态")?
}
