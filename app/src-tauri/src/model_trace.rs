#[path = "model_trace_store.rs"]
mod store;
use serde_json::Value;
use std::path::Path;
pub use store::dispatch;
use store::{Event, Policy, Status, TraceStore};
use tauri::Manager;

async fn run<Output: Send + 'static>(
    app: tauri::AppHandle,
    operation: impl FnOnce(TraceStore) -> Result<Output, String> + Send + 'static,
) -> Result<Output, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "无法定位 Trace 应用数据目录")?;
    tauri::async_runtime::spawn_blocking(move || operation(TraceStore::from_app_data(&root)?))
        .await
        .map_err(|_| "Trace 存储线程失败")?
}
#[tauri::command]
pub async fn model_trace_policy(app: tauri::AppHandle) -> Result<Policy, String> {
    run(app, |store| store.get_policy()).await
}
#[tauri::command]
pub async fn model_trace_status(app: tauri::AppHandle) -> Result<Status, String> {
    run(app, |store| store.status()).await
}
#[tauri::command]
pub async fn append_model_trace(app: tauri::AppHandle, event: Event) -> Result<(), String> {
    run(app, move |store| store.append(event)).await
}
#[tauri::command]
pub async fn configure_model_trace(
    app: tauri::AppHandle,
    policy: Policy,
    content_acknowledged: bool,
) -> Result<Status, String> {
    run(app, move |store| {
        store.configure(policy, content_acknowledged)
    })
    .await
}
#[tauri::command]
pub async fn export_model_trace(
    app: tauri::AppHandle,
    path: String,
    product_version: String,
    client_dropped_events: u32,
) -> Result<Value, String> {
    run(app, move |store| {
        store.export(Path::new(&path), &product_version, client_dropped_events)
    })
    .await
}
