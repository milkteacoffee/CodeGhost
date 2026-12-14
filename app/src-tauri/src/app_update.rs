use crate::portable_update::{self, LauncherProcess, Release, Ticket, MAX_UPDATE_BYTES};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    future::{poll_fn, Future},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    task::{Poll, Waker},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_http::reqwest::{redirect::Policy, Client};

#[path = "app_update_download.rs"]
mod download;
#[path = "app_recovery.rs"]
mod recovery;
#[cfg(test)]
use download::save_download;

pub fn invoke_handler<RuntimeType: Runtime>(invoke: tauri::ipc::Invoke<RuntimeType>) -> bool {
    let handler: fn(tauri::ipc::Invoke<RuntimeType>) -> bool = tauri::generate_handler![
        codeghost_update_capability,
        download_codeghost_update,
        cancel_codeghost_update,
        install_codeghost_update,
        recovery::codeghost_recovery_status,
        recovery::create_codeghost_restore_point,
        recovery::prepare_codeghost_rollback,
        recovery::export_codeghost_restore_point
    ];
    handler(invoke)
}

fn progress_reporter<RuntimeType: Runtime>(
    app: &AppHandle<RuntimeType>,
) -> impl FnMut(serde_json::Value) + '_ {
    move |progress| {
        let _ = app.emit("codeghost://update-progress", progress);
    }
}

#[derive(Default)]
pub struct UpdateState {
    busy: AtomicBool,
    cancelled: AtomicBool,
    prepared: Mutex<Option<PreparedUpdate>>,
    cancel_waker: Mutex<Option<Waker>>,
}

struct PreparedUpdate {
    directory: tempfile::TempDir,
    ticket: Ticket,
    bytes: u64,
}

struct DownloadContext<'context> {
    state: &'context UpdateState,
    root: PathBuf,
    origin: (PathBuf, u32, u64),
    client: &'context Client,
    config_url: &'context str,
    download_url: &'context str,
}

struct WorkLease<'state>(&'state UpdateState);

impl Drop for WorkLease<'_> {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::SeqCst);
    }
}

impl UpdateState {
    fn start(&self) -> Result<WorkLease<'_>, String> {
        self.busy
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| "已有更新操作正在进行，请稍候")?;
        self.cancelled.store(false, Ordering::SeqCst);
        Ok(WorkLease(self))
    }

    fn check_cancelled(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::SeqCst) {
            return Err("下载已取消，当前版本未改变".into());
        }
        Ok(())
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut waker) = self.cancel_waker.lock() {
            if let Some(waker) = waker.take() {
                waker.wake();
            }
        }
    }

    async fn wait<Operation: Future>(
        &self,
        operation: Operation,
    ) -> Result<Operation::Output, String> {
        let mut operation = std::pin::pin!(operation);
        let result = poll_fn(|context| {
            let Ok(mut waker) = self.cancel_waker.lock() else {
                return Poll::Ready(Err("更新状态繁忙".into()));
            };
            *waker = Some(context.waker().clone());
            if let Err(error) = self.check_cancelled() {
                return Poll::Ready(Err(error));
            }
            operation.as_mut().poll(context).map(Ok)
        })
        .await;
        if let Ok(mut waker) = self.cancel_waker.lock() {
            waker.take();
        }
        result
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCapability {
    supported: bool,
    reason: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadReceipt {
    version: String,
    sha256: String,
    bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    verified_commit: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DownloadInput {
    version: String,
    sha256: String,
    manifest_signature: Option<String>,
}

fn origin() -> Result<(PathBuf, u32, u64), String> {
    let path = std::env::var_os("CODEGHOST_PORTABLE_LAUNCHER")
        .map(PathBuf::from)
        .ok_or("当前是开发版或展开目录版，直接更新需要官网单文件免安装包")?;
    let pid = std::env::var("CODEGHOST_PORTABLE_LAUNCHER_PID")
        .ok()
        .and_then(|value| value.parse::<u32>().ok())
        .ok_or("免安装启动器身份缺失，请重新打开原包")?;
    let _parents = portable_update::lock_ancestors(path.parent().ok_or("原免安装包路径无效")?)?;
    let created = LauncherProcess::open(pid)?.identity(&path)?;
    Ok((path, pid, created))
}

#[tauri::command]
pub fn codeghost_update_capability() -> UpdateCapability {
    match origin() {
        Ok(_) => UpdateCapability {
            supported: true,
            reason: String::new(),
        },
        Err(reason) => UpdateCapability {
            supported: false,
            reason,
        },
    }
}

fn client() -> Result<Client, String> {
    Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|_| "无法初始化官网更新连接".into())
}

async fn official_release(
    client: &Client,
    url: &str,
    input: &DownloadInput,
) -> Result<Release, String> {
    let mut response = client
        .get(url)
        .timeout(Duration::from_secs(30))
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|_| "连接官网失败，请检查网络后重试")?;
    if !response.status().is_success() {
        return Err("读取官网最新版本失败，请重新检查".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取官网版本信息失败")? {
        if bytes.len() + chunk.len() > 65536 {
            return Err("官网版本信息大小异常".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value = serde_json::from_slice(&bytes).map_err(|_| "官网版本信息格式异常")?;
    bind_release(&value, input)
}

fn bind_release(value: &serde_json::Value, input: &DownloadInput) -> Result<Release, String> {
    let release = portable_update::published_release(value)?;
    if release.version != input.version || release.sha256 != input.sha256
        || release.manifest_signature.as_ref().map(|s| &s.signature) != input.manifest_signature.as_ref() {
        return Err("官网版本已变化，请重新检查后再下载；不会安装过期候选".into());
    }
    Ok(release)
}

fn receipt(prepared: &PreparedUpdate) -> DownloadReceipt {
    DownloadReceipt {
        version: prepared.ticket.release.version.clone(),
        sha256: prepared.ticket.release.sha256.clone(),
        bytes: prepared.bytes,
        verified_commit: prepared.ticket.release.manifest_signature.as_ref().map(|s| s.source_commit.clone()),
    }
}

#[tauri::command]
pub async fn download_codeghost_update<RuntimeType: Runtime>(
    app: AppHandle<RuntimeType>,
    state: State<'_, UpdateState>,
    input: DownloadInput,
    current_version: Option<String>,
) -> Result<DownloadReceipt, String> {
    if !portable_update::newer_version(&input.version, option_env!("CODEGHOST_PRODUCT_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))) {
        return Err("自动更新拒绝相同或更旧版本；如需回退，请使用帮助页的已校验本地恢复点".into());
    }
    let origin = origin()?;
    if let Some(version) = current_version {
        recovery::save_before_download(&app, &state, &origin.0, version).await?;
    }
    let client = client()?;
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位本机更新目录")?
        .join("updates");
    let context = DownloadContext {
        state: &state,
        root,
        origin,
        client: &client,
        config_url: portable_update::CONFIG_URL,
        download_url: portable_update::DOWNLOAD_URL,
    };
    download_update(context, input, progress_reporter(&app)).await
}

async fn download_update(
    context: DownloadContext<'_>,
    input: DownloadInput,
    mut report: impl FnMut(serde_json::Value),
) -> Result<DownloadReceipt, String> {
    let DownloadContext {
        state,
        root,
        origin: (target, launcher_pid, launcher_created),
        client,
        config_url,
        download_url,
    } = context;
    let _lease = state.start()?;
    let release = state
        .wait(official_release(client, config_url, &input))
        .await??;
    let _parents = portable_update::ensure_directory(&root)?;
    let directory = tempfile::Builder::new()
        .prefix("update-")
        .tempdir_in(&root)
        .map_err(|_| "无法创建独立更新目录")?;
    let package = directory.path().join("package.exe");
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&package)
        .map_err(|_| "无法保存更新包")?;
    state.check_cancelled()?;
    let bytes = download::download_package(
        download::DownloadSource {
            client,
            url: download_url,
            state,
        },
        &mut output,
        |mut progress| {
            progress["sha256"] = serde_json::json!(release.sha256);
            report(progress);
        },
    )
    .await?;
    drop(output);
    portable_update::verify_file(&package, &release.sha256)?;
    state.check_cancelled()?;
    let previous_sha256 = portable_update::hash_file(&target)?;
    portable_update::copy_verified(
        &target,
        &directory.path().join("helper.exe"),
        &previous_sha256,
    )?;
    let ticket = Ticket {
        release,
        target,
        previous_sha256,
        launcher_pid,
        launcher_created,
    };
    portable_update::write_ticket(directory.path(), &ticket)?;
    state.check_cancelled()?;
    portable_update::cleanup_completed(&root, directory.path());
    let prepared = PreparedUpdate {
        directory,
        ticket,
        bytes,
    };
    let receipt = receipt(&prepared);
    *state.prepared.lock().map_err(|_| "更新状态繁忙，请重试")? = Some(prepared);
    Ok(receipt)
}

#[tauri::command]
pub fn cancel_codeghost_update(state: State<'_, UpdateState>) -> Result<(), String> {
    state.cancel();
    if !state.busy.load(Ordering::SeqCst) {
        state.prepared.lock().map_err(|_| "更新状态繁忙")?.take();
    }
    Ok(())
}

fn start_helper(prepared: &PreparedUpdate) -> Result<Child, String> {
    let mut command = Command::new(prepared.directory.path().join("helper.exe"));
    command
        .arg("--portable-apply-update")
        .arg(prepared.directory.path().join("request.json"))
        .current_dir(prepared.directory.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
        .spawn()
        .map_err(|_| "无法启动更新助手，请检查安全软件；当前版本不会退出".into())
}

fn wait_helper(prepared: PreparedUpdate) -> Result<PreparedUpdate, (PreparedUpdate, String)> {
    let _locks = match portable_update::lock_helper_inputs(prepared.directory.path(), &prepared.ticket) {
        Ok(locks) => locks,
        Err(error) => return Err((prepared, format!("无法启动更新助手，{error}"))),
    };
    let child = match start_helper(&prepared) {
        Ok(child) => child,
        Err(error) => return Err((prepared, error)),
    };
    wait_for_ready_limits(
        prepared,
        child,
        Duration::from_secs(120),
        Duration::from_secs(600),
    )
}

#[cfg(test)]
fn wait_for_ready(
    prepared: PreparedUpdate,
    child: Child,
    timeout: Duration,
) -> Result<PreparedUpdate, (PreparedUpdate, String)> {
    wait_for_ready_limits(prepared, child, timeout, timeout)
}

fn wait_for_ready_limits(
    prepared: PreparedUpdate,
    mut child: Child,
    idle_timeout: Duration,
    total_timeout: Duration,
) -> Result<PreparedUpdate, (PreparedUpdate, String)> {
    let started = Instant::now();
    let mut last_progress = started;
    let mut last_bytes = 0;
    loop {
        let readiness = portable_update::read_readiness(&prepared.directory.path().join("ready"))
            .unwrap_or_default();
        if readiness == prepared.ticket.release.sha256.as_bytes() {
            return Ok(prepared);
        }
        if let Some(bytes) =
            portable_update::readiness_progress(&readiness, &prepared.ticket.release.sha256)
        {
            if bytes > last_bytes {
                last_bytes = bytes;
                last_progress = Instant::now();
            }
        }
        if !matches!(child.try_wait(), Ok(None))
            || last_progress.elapsed() >= idle_timeout
            || started.elapsed() >= total_timeout
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = fs::write(prepared.directory.path().join("cancel"), b"cancelled");
    let _ = child.kill();
    let _ = child.wait();
    Err((prepared, "更新助手未就绪（核验未完成或已停止），当前版本保持运行；最小化不会取消更新。请重试，仍失败时从官网下载新版".into()))
}

#[tauri::command]
pub async fn install_codeghost_update<RuntimeType: Runtime>(
    app: AppHandle<RuntimeType>,
    state: State<'_, UpdateState>,
    sha256: String,
) -> Result<(), String> {
    let _lease = state.start()?;
    let prepared = state
        .prepared
        .lock()
        .map_err(|_| "更新状态繁忙")?
        .take()
        .ok_or("请先下载并校验更新包")?;
    if prepared.ticket.release.sha256 != sha256 {
        *state.prepared.lock().map_err(|_| "更新状态繁忙")? = Some(prepared);
        return Err("更新包与已确认版本不一致，请重新检查".into());
    }
    let result = tauri::async_runtime::spawn_blocking(move || wait_helper(prepared))
        .await
        .map_err(|_| "更新助手检查失败")?;
    match result {
        Ok(prepared) => {
            let _ = prepared.directory.keep();
            app.exit(0);
            Ok(())
        }
        Err((_prepared, error)) => Err(error),
    }
}

#[cfg(test)]
#[path = "app_update_tests.rs"]
mod tests;
