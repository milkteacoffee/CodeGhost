#[path = "measurement_export_types.rs"]
mod types;
#[cfg(test)]
#[path = "measurement_export_tests.rs"]
mod tests;

use crate::local_tools::{contract::Destination, files, session::{Operation, Session}};
use std::{path::Path, sync::Arc};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

fn write(destination: &Destination, content: &str, operation: &mut Operation) -> Result<files::Artifact, String> {
    types::validate(content)?;
    operation.check()?;
    let root = files::output_root(destination)?;
    files::select_output(Path::new(&destination.path))?;
    let mut writer = files::Writer::new(&root);
    writer.write("local-tool-measurements.json", content.as_bytes())?;
    writer.verify()?;
    operation.commit(|| writer.commit().into_iter().next().ok_or("导出缺少成果回执".into()))
}
#[tauri::command]
pub async fn local_tool_measurements_export(app: AppHandle, state: State<'_, super::LibraryState>,
    content: String, confirmed: bool) -> Result<Option<files::Artifact>, String> {
    crate::local_tools::platform()?;
    if !confirmed { return Err("先审阅并确认完整脱敏度量内容".into()); }
    types::validate(&content)?;
    let runtime = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = super::gate(&runtime)?;
        let control = Arc::new(Session::default());
        let mut operation = Operation::begin(control)?;
        let Some(selected) = app.dialog().file().set_title("选择新的空度量导出目录；仅本机保存，不上传").blocking_pick_folder()
            else { operation.finish()?; return Ok(None); };
        operation.restart_clock();
        let path = selected.into_path().map_err(|_| "度量仅能导出到本机目录")?;
        let destination = files::select_output(&path)?;
        app.state::<crate::workspace::WorkspaceState>().authorize_root(&destination.path)?;
        let _lease = crate::local_tools::NativeLease::acquire(&app, &destination.path)?;
        Ok(Some(write(&destination, &content, &mut operation)?))
    }).await.map_err(|_| "度量导出任务异常；未确认文件不要当成成功")?
}
