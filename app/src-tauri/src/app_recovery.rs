use super::*;
use crate::portable_update::recovery::{self, RestorePoint};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryStatus {
    supported: bool,
    reason: String,
    points: Vec<RestorePoint>,
    unavailable: usize,
    retention: usize,
    current_sha256: Option<String>,
}

fn root<RuntimeType: Runtime>(app: &AppHandle<RuntimeType>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位本机恢复目录")?
        .join("recovery-versions"))
}

pub(super) async fn save_before_download<RuntimeType: Runtime>(
    app: &AppHandle<RuntimeType>,
    state: &UpdateState,
    target: &std::path::Path,
    version: String,
) -> Result<(), String> {
    let _lease = state.start()?;
    let root = root(app)?;
    let target = target.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || recovery::create(&root, &target, &version))
        .await
        .map_err(|_| "创建更新前恢复点的后台任务失败")??;
    Ok(())
}

/// 只返回本地版本、大小、散列与时间，不读取会话、模型或凭据。
#[tauri::command]
pub async fn codeghost_recovery_status<RuntimeType: Runtime>(
    app: AppHandle<RuntimeType>,
) -> Result<RecoveryStatus, String> {
    let target = match origin() {
        Ok((target, _, _)) => target,
        Err(reason) => {
            return Ok(RecoveryStatus {
                supported: false,
                reason,
                points: Vec::new(),
                unavailable: 0,
                retention: 2,
                current_sha256: None,
            })
        }
    };
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let catalog = recovery::list(&root)?;
        Ok(RecoveryStatus {
            supported: true,
            reason: String::new(),
            points: catalog.points,
            unavailable: catalog.unavailable,
            retention: catalog.retention,
            current_sha256: Some(portable_update::hash_file(&target)?),
        })
    })
    .await
    .map_err(|_| "读取恢复点的后台任务失败")?
}

#[tauri::command]
pub async fn create_codeghost_restore_point<RuntimeType: Runtime>(
    app: AppHandle<RuntimeType>,
    state: State<'_, UpdateState>,
    current_version: String,
) -> Result<(), String> {
    let (target, _, _) = origin()?;
    save_before_download(&app, &state, &target, current_version).await
}

/// 本地回退复用已校验更新事务；这里只准备候选，绝不退出当前程序。
#[tauri::command]
pub async fn prepare_codeghost_rollback<RuntimeType: Runtime>(
    app: AppHandle<RuntimeType>,
    state: State<'_, UpdateState>,
    id: String,
    current_version: String,
) -> Result<DownloadReceipt, String> {
    let _lease = state.start()?;
    let (target, launcher_pid, launcher_created) = origin()?;
    let root = root(&app)?;
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let updates = root.parent().ok_or("恢复目录无效")?.join("updates");
        let _parents = portable_update::ensure_directory(&updates)?;
        let directory = tempfile::Builder::new()
            .prefix("update-rollback-")
            .tempdir_in(&updates)
            .map_err(|_| "无法创建回退暂存目录")?;
        let point = recovery::stage(&root, &id, &directory.path().join("package.exe"))?;
        let previous_sha256 = portable_update::hash_file(&target)?;
        if point.sha256 == previous_sha256 {
            return Err("恢复点就是当前运行包，无需回退".to_string());
        }
        // 先暂存用户选定版本，再保存当前版本；保留策略不能删除尚未暂存的目标。
        recovery::create_for_rollback(&root, &target, &current_version)?;
        portable_update::copy_verified(
            &target,
            &directory.path().join("helper.exe"),
            &previous_sha256,
        )?;
        let ticket = Ticket {
            release: Release {
                manifest_signature: None,
                version: point.version,
                sha256: point.sha256,
            },
            target,
            previous_sha256,
            launcher_pid,
            launcher_created,
        };
        portable_update::write_ticket(directory.path(), &ticket)?;
        Ok(PreparedUpdate {
            directory,
            ticket,
            bytes: point.bytes,
        })
    })
    .await
    .map_err(|_| "准备回退的后台任务失败")??;
    let result = receipt(&prepared);
    *state
        .prepared
        .lock()
        .map_err(|_| "更新状态繁忙，回退尚未准备完成")? = Some(prepared);
    Ok(result)
}

/// 保存检查受阻时可另存已核验的程序备份；不重启、不覆盖目标，不触碰用户数据。
#[tauri::command]
pub async fn export_codeghost_restore_point<RuntimeType: Runtime>(
    app: AppHandle<RuntimeType>,
    state: State<'_, UpdateState>,
    id: String,
    file_path: PathBuf,
) -> Result<(), String> {
    let _lease = state.start()?;
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        recovery::export_package(&root, &id, &file_path).map(|_| ())
    })
    .await
    .map_err(|_| "另存恢复包的后台任务失败")?
}
