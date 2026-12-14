//! 用户设置的可信原生入口，不在Agent的invoke命令表开放保存／停止操作。
use crate::{container_engine::{self, EngineClient}, container_journal as journal, container_policy::{Engine, ShellBackend}, persistent_kv::PersistentKvStore};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Manager;

fn store(app: &tauri::AppHandle, window: &tauri::WebviewWindow) -> Result<PersistentKvStore, String> {
    if window.label() != "main" { return Err("仅主设置窗口可管理Shell执行环境".into()); }
    PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_| "无法定位应用控制数据目录")?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContainerProposal { engine: Engine, executable: String, endpoint: String, image: String, uid: u32, gid: u32 }

#[tauri::command]
pub async fn shell_backend_prepare(app: tauri::AppHandle, window: tauri::WebviewWindow, proposal: ContainerProposal) -> Result<ShellBackend, String> {
    let store = store(&app, &window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&proposal.executable);
        if !path.is_absolute() { return Err("请选择本机引擎可执行文件的绝对路径".into()); }
        let sha256 = container_engine::executable_hash(path)?;
        let config = ShellBackend::Container { engine: proposal.engine, executable: proposal.executable, endpoint: proposal.endpoint,
            image: proposal.image, uid: proposal.uid, gid: proposal.gid, sha256 };
        config.validate()?;
        EngineClient::new(&config, store.app_data_root())?.inspect_image()?;
        Ok(config)
    }).await.map_err(|_| "本机容器检查线程异常")?
}

#[tauri::command]
pub async fn shell_backend_save(app: tauri::AppHandle, window: tauri::WebviewWindow, config: ShellBackend) -> Result<(), String> {
    let store = store(&app, &window)?;
    tauri::async_runtime::spawn_blocking(move || {
        config.validate()?;
        if matches!(config, ShellBackend::Container { .. }) { EngineClient::new(&config, store.app_data_root())?.inspect_image()?; }
        journal::configure(&store, &config)
    }).await.map_err(|_| "Shell配置保存线程异常")?
}

#[tauri::command]
pub fn shell_backend_status(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<Value, String> {
    let store = store(&app, &window)?;
    Ok(json!({ "config": journal::configuration(&store)?, "runs": journal::runs(&store)? }))
}

#[tauri::command]
pub async fn shell_backend_reconcile(app: tauri::AppHandle, window: tauri::WebviewWindow, stop: bool) -> Result<Value, String> {
    let store = store(&app, &window)?;
    tauri::async_runtime::spawn_blocking(move || Ok(json!(crate::container_shell::reconcile(&store, stop)?)))
        .await.map_err(|_| "容器核对线程异常")?
}

#[tauri::command]
pub async fn shell_backend_release_conflict(app: tauri::AppHandle, window: tauri::WebviewWindow, name: String, id: String) -> Result<(), String> {
    let store = store(&app, &window)?;
    tauri::async_runtime::spawn_blocking(move || crate::container_shell::release_conflict(&store, &name, &id))
        .await.map_err(|_| "容器冲突核对线程异常")?
}

pub fn environment(store: &PersistentKvStore) -> Result<Value, String> {
    Ok(match journal::configuration(store)? {
        ShellBackend::Local {} => crate::fs_tools::get_runtime_environment(),
        ShellBackend::Container { image, .. } => json!({"os":"linux", "architecture":"image-defined", "path_separator":"/", "shell_assumed":false,
            "command_arguments":"cmd与args直接执行于Linux容器；需要Shell时显式使用/bin/sh与-c。cwd仍传宿主项目内路径，容器内项目固定为/workspace。网络关闭；宿主环境与工具链不继承，缺少引擎或镜像时拒绝，不回退。",
            "shell_backend":"container", "image":image, "network":"none", "container_workspace":"/workspace", "host_environment":crate::fs_tools::get_runtime_environment()}),
    })
}

#[tauri::command]
pub fn get_runtime_environment(app: tauri::AppHandle) -> Result<Value, String> {
    let store = PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_| "无法定位应用控制数据目录")?)?;
    environment(&store)
}

pub fn command_exists_in(store: &PersistentKvStore, cmd: String) -> Result<bool, String> {
    match journal::configuration(store)? {
        ShellBackend::Local {} => Ok(crate::terminal::command_exists(cmd)),
        ShellBackend::Container { .. } => Err("容器工具可用性须在已授权的exec_command中核验；宿主PATH不能证明镜像内存在该工具".into()),
    }
}

#[tauri::command]
pub fn command_exists(app: tauri::AppHandle, cmd: String) -> Result<bool, String> {
    let store = PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_| "无法定位Shell控制数据")?)?;
    command_exists_in(&store, cmd)
}

#[tauri::command]
pub async fn inspect_container_operation(app: tauri::AppHandle, workspace: tauri::State<'_,crate::workspace::WorkspaceState>,
    workspace_path:String, operation_id:String, execution_mode:Option<crate::execution_mode::ExecutionMode>) -> Result<Value,String> {
    let store=PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_|"无法定位容器恢复记录")?)?;
    let workspace=workspace.for_execution(execution_mode);
    tauri::async_runtime::spawn_blocking(move||crate::container_shell::inspect_operation(&store,&workspace,&workspace_path,&operation_id))
        .await.map_err(|_|"容器状态核对线程异常")?
}
