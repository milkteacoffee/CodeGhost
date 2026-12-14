// CodeGhost 系统资源采样与 Agent 进程资源边界。

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MIN_AGENT_MEMORY_MIB: u64 = 512;
pub const DEFAULT_AGENT_MEMORY_MIB: u64 = 4096;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSnapshot {
    pub cpu_percent: Option<f64>,
    pub gpu_percent: Option<f64>,
    pub system_memory_used_bytes: Option<u64>,
    pub system_memory_total_bytes: Option<u64>,
    pub process_memory_bytes: Option<u64>,
    pub agent_memory_limit_bytes: Option<u64>,
    pub memory_limit_supported: bool,
    pub sampled_at_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelEnvironment {
    available_memory_bytes: Option<u64>,
    logical_processors: Option<usize>,
    dedicated_video_memory_bytes: Option<u64>,
    unified_memory: bool,
    model_disk_available_bytes: Option<u64>,
}

#[derive(Default)]
struct CpuSampler {
    previous: Option<(u64, u64)>,
}

impl CpuSampler {
    #[cfg(windows)]
    fn sample(&mut self) -> Option<f64> {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::GetSystemTimes;

        let mut idle = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } != 0;
        if !ok {
            return None;
        }
        let idle_ticks = filetime_ticks(&idle);
        let total_ticks = filetime_ticks(&kernel).saturating_add(filetime_ticks(&user));
        let current = (idle_ticks, total_ticks);
        let previous = self.previous.replace(current)?;
        let idle_delta = idle_ticks.saturating_sub(previous.0);
        let total_delta = total_ticks.saturating_sub(previous.1);
        (total_delta > 0).then(|| {
            ((total_delta.saturating_sub(idle_delta) as f64 / total_delta as f64) * 100.0)
                .clamp(0.0, 100.0)
        })
    }

    #[cfg(not(windows))]
    fn sample(&mut self) -> Option<f64> {
        None
    }
}

#[cfg(windows)]
fn filetime_ticks(value: &windows_sys::Win32::Foundation::FILETIME) -> u64 {
    (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
}

#[cfg(windows)]
struct AgentJob {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
// Windows Job 句柄是内核对象，可在资源采样线程与命令线程之间共享。
unsafe impl Send for AgentJob {}

#[cfg(windows)]
unsafe impl Sync for AgentJob {}

#[cfg(windows)]
impl Drop for AgentJob {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                let _ = windows_sys::Win32::Foundation::CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(windows)]
impl AgentJob {
    fn set_limit(&self, limit_bytes: u64) -> Result<(), String> {
        use windows_sys::Win32::System::JobObjects::{
            JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_JOB_MEMORY,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        info.JobMemoryLimit = limit_bytes as usize;
        let ok = unsafe {
            SetInformationJobObject(
                self.handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) != 0
        };
        ok.then_some(())
            .ok_or_else(|| "无法更新运行中 Agent 的内存上限".to_string())
    }
}

pub struct ResourceState {
    cpu: Mutex<CpuSampler>,
    agent_memory_limit_bytes: AtomicU64,
    #[cfg(windows)]
    job: Mutex<Option<Arc<AgentJob>>>,
}

impl ResourceState {
    pub fn new() -> Self {
        Self {
            cpu: Mutex::new(CpuSampler::default()),
            agent_memory_limit_bytes: AtomicU64::new(DEFAULT_AGENT_MEMORY_MIB * 1024 * 1024),
            #[cfg(windows)]
            job: Mutex::new(None),
        }
    }

    pub fn snapshot(&self) -> ResourceSnapshot {
        let cpu_percent = self
            .cpu
            .lock()
            .ok()
            .and_then(|mut sampler| sampler.sample());
        let (system_memory_used_bytes, system_memory_total_bytes) = system_memory();
        ResourceSnapshot {
            cpu_percent,
            gpu_percent: gpu_usage(),
            system_memory_used_bytes,
            system_memory_total_bytes,
            process_memory_bytes: process_memory(),
            agent_memory_limit_bytes: self.memory_limit_bytes(),
            memory_limit_supported: cfg!(windows),
            sampled_at_ms: now_millis(),
        }
    }

    pub fn set_agent_memory_limit(&self, limit_mib: u64) -> Result<(), String> {
        validate_memory_limit_mib(limit_mib)?;
        #[cfg(not(windows))]
        {
            let _ = limit_mib;
            return Err("当前平台不支持 Agent 进程内存限制".to_string());
        }
        #[cfg(windows)]
        {
            let limit_bytes = limit_mib
                .checked_mul(1024 * 1024)
                .ok_or_else(|| "内存上限超出可表示范围".to_string())?;
            if let Some(total) = system_memory_total_bytes() {
                if limit_bytes > total {
                    return Err(format!(
                        "内存上限不能超过物理内存 {} MiB",
                        total / (1024 * 1024)
                    ));
                }
            }
            if let Some(job) = self.agent_job()? {
                job.set_limit(limit_bytes)?;
            }
            self.agent_memory_limit_bytes
                .store(limit_bytes, Ordering::Release);
        }
        Ok(())
    }

    #[cfg(windows)]
    pub fn attach_child(&self, child: &Child) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        let handle = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
        self.attach_process_handle(handle).map(|_| ())
    }

    #[cfg(not(windows))]
    pub fn attach_child(&self, _child: &Child) -> Result<(), String> {
        Ok(())
    }

    #[cfg(not(windows))]
    pub fn attach_pid(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }

    #[cfg(windows)]
    pub fn attach_pid(&self, pid: u32) -> Result<(), String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };
        let access = PROCESS_SET_QUOTA | PROCESS_TERMINATE;
        let process = unsafe { OpenProcess(access, 0, pid) };
        if process.is_null() {
            return Err(format!("无法打开 Agent 进程 {} 以施加内存上限", pid));
        }
        let result = self.attach_process_handle(process);
        unsafe {
            let _ = CloseHandle(process);
        }
        result.map(|_| ())
    }

    #[cfg(windows)]
    fn attach_process_handle(
        &self,
        process: windows_sys::Win32::Foundation::HANDLE,
    ) -> Result<(), String> {
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        let job = self.ensure_agent_job()?;
        let assigned = unsafe { AssignProcessToJobObject(job.handle, process) } != 0;
        if !assigned {
            return Err("当前 Agent 进程已受其他 Job 管理，无法套用内存上限".to_string());
        }
        Ok(())
    }

    #[cfg(windows)]
    fn agent_job(&self) -> Result<Option<Arc<AgentJob>>, String> {
        self.job
            .lock()
            .map(|job| job.clone())
            .map_err(|_| "资源限制管理器已锁定".to_string())
    }

    #[cfg(windows)]
    fn ensure_agent_job(&self) -> Result<Arc<AgentJob>, String> {
        use std::ptr::null;
        use windows_sys::Win32::System::JobObjects::CreateJobObjectW;

        let mut current = self
            .job
            .lock()
            .map_err(|_| "资源限制管理器已锁定".to_string())?;
        if let Some(job) = current.as_ref() {
            return Ok(Arc::clone(job));
        }
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err("无法创建 Agent 内存限制 Job Object".to_string());
        }
        let job = Arc::new(AgentJob { handle });
        let limit = self.agent_memory_limit_bytes.load(Ordering::Acquire);
        if let Err(error) = job.set_limit(limit) {
            return Err(error);
        }
        *current = Some(Arc::clone(&job));
        Ok(job)
    }

    fn memory_limit_bytes(&self) -> Option<u64> {
        cfg!(windows).then(|| self.agent_memory_limit_bytes.load(Ordering::Acquire))
    }
}

impl Default for ResourceState {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
pub async fn get_system_resources(app: tauri::AppHandle) -> Result<ResourceSnapshot, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || app.state::<ResourceState>().snapshot())
        .await.map_err(|error| format!("系统资源采样失败：{error}"))
}

#[tauri::command]
pub async fn get_local_model_environment(app: tauri::AppHandle) -> Result<LocalModelEnvironment, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let (used, total) = system_memory();
        let model_store = std::env::var_os("OLLAMA_MODELS").filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().home_dir().ok().map(|home| home.join(".ollama").join("models")));
        LocalModelEnvironment {
            available_memory_bytes: total.zip(used).map(|(total, used)| total.saturating_sub(used)),
            logical_processors: std::thread::available_parallelism().ok().map(usize::from),
            dedicated_video_memory_bytes: dedicated_video_memory(),
            unified_memory: cfg!(all(target_os = "macos", target_arch = "aarch64")),
            model_disk_available_bytes: model_store.as_deref().and_then(model_disk_available),
        }
    }).await.map_err(|error| format!("本地模型环境检测失败：{error}"))
}

fn model_disk_available(model_store: &Path) -> Option<u64> {
    if !model_store.is_absolute() {
        return None;
    }
    #[cfg(windows)]
    if !matches!(model_store.components().next(),
        Some(std::path::Component::Prefix(prefix)) if matches!(prefix.kind(),
            std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))) {
        return None;
    }
    for path in model_store.ancestors().take(16) {
        match path.metadata() {
            Ok(metadata) if metadata.is_dir() => return fs2::available_space(path).ok(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            _ => return None,
        }
    }
    None
}

#[cfg(windows)]
fn dedicated_video_memory() -> Option<u64> {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1().ok()? };
    (0..32)
        .map_while(|index| unsafe { factory.EnumAdapters1(index).ok() })
        .filter_map(|adapter| unsafe { adapter.GetDesc1().ok() })
        .filter(|desc| desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0)
        .map(|desc| desc.DedicatedVideoMemory as u64)
        .filter(|&bytes| bytes > 0)
        .max()
}

#[cfg(not(windows))]
fn dedicated_video_memory() -> Option<u64> {
    None
}

#[tauri::command]
pub async fn set_agent_memory_limit(
    app: tauri::AppHandle,
    limit_mib: u64,
) -> Result<ResourceSnapshot, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ResourceState>();
        state.set_agent_memory_limit(limit_mib)?;
        Ok(state.snapshot())
    }).await.map_err(|error| format!("内存限额设置失败：{error}"))?
}

fn validate_memory_limit_mib(limit_mib: u64) -> Result<(), String> {
    if !(MIN_AGENT_MEMORY_MIB..=u64::MAX / (1024 * 1024)).contains(&limit_mib) {
        return Err(format!(
            "Agent 内存上限必须至少为 {} MiB",
            MIN_AGENT_MEMORY_MIB
        ));
    }
    Ok(())
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or_default()
}

#[cfg(windows)]
fn system_memory_total_bytes() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX::default();
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    (unsafe { GlobalMemoryStatusEx(&mut status) } != 0).then_some(status.ullTotalPhys)
}

#[cfg(windows)]
fn system_memory() -> (Option<u64>, Option<u64>) {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX::default();
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return (None, None);
    }
    (
        Some(status.ullTotalPhys.saturating_sub(status.ullAvailPhys)),
        Some(status.ullTotalPhys),
    )
}

#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn system_memory() -> (Option<u64>, Option<u64>) {
    unsafe extern "C" {
        fn mach_port_deallocate(task: libc::mach_port_t, name: libc::mach_port_t) -> libc::kern_return_t;
    }
    let mut total = 0u64;
    let mut size = std::mem::size_of_val(&total);
    let result = unsafe {
        libc::sysctlbyname(c"hw.memsize".as_ptr(), (&mut total as *mut u64).cast(), &mut size, std::ptr::null_mut(), 0)
    };
    if result != 0 || total == 0 || size != std::mem::size_of_val(&total) {
        return (None, None);
    }
    let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    if page_size <= 0 {
        return (None, Some(total));
    }
    let host = unsafe { libc::mach_host_self() };
    let mut stats = std::mem::MaybeUninit::<libc::vm_statistics64>::zeroed();
    let mut count = libc::HOST_VM_INFO64_COUNT;
    let result = unsafe {
        let status = libc::host_statistics64(host, libc::HOST_VM_INFO64, stats.as_mut_ptr().cast(), &mut count);
        mach_port_deallocate(libc::mach_task_self(), host);
        status
    };
    if result != 0 || count != libc::HOST_VM_INFO64_COUNT {
        return (None, Some(total));
    }
    let stats = unsafe { stats.assume_init() };
    let available = (u64::from(stats.free_count) + u64::from(stats.inactive_count)) * page_size as u64;
    (Some(total.saturating_sub(available)), Some(total))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn system_memory() -> (Option<u64>, Option<u64>) {
    (None, None)
}

#[cfg(windows)]
fn process_memory() -> Option<u64> {
    use windows_sys::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let mut counters = PROCESS_MEMORY_COUNTERS::default();
    counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    (unsafe {
        GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut counters,
            std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
        )
    } != 0)
        .then_some(counters.WorkingSetSize as u64)
}

#[cfg(not(windows))]
fn process_memory() -> Option<u64> {
    None
}

#[cfg(windows)]
fn gpu_usage() -> Option<f64> {
    use std::ptr::{null, null_mut};
    use std::thread;
    use std::time::Duration;
    use windows_sys::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
        PdhOpenQueryW, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
        PDH_HCOUNTER, PDH_HQUERY, PDH_INSUFFICIENT_BUFFER, PDH_MORE_DATA,
    };

    let path = "\\GPU Engine(*)\\Utilization Percentage"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let mut query: PDH_HQUERY = null_mut();
    if unsafe { PdhOpenQueryW(null(), 0, &mut query) } != 0 || query.is_null() {
        return None;
    }
    struct QueryGuard(PDH_HQUERY);
    impl Drop for QueryGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = PdhCloseQuery(self.0);
            }
        }
    }
    let _guard = QueryGuard(query);
    let mut counter: PDH_HCOUNTER = null_mut();
    if unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) } != 0 {
        return None;
    }
    if unsafe { PdhCollectQueryData(query) } != 0 {
        return None;
    }
    thread::sleep(Duration::from_millis(35));
    if unsafe { PdhCollectQueryData(query) } != 0 {
        return None;
    }

    let mut buffer_size = 0_u32;
    let mut item_count = 0_u32;
    let status = unsafe {
        PdhGetFormattedCounterArrayW(
            counter,
            PDH_FMT_DOUBLE,
            &mut buffer_size,
            &mut item_count,
            null_mut(),
        )
    };
    if status != PDH_INSUFFICIENT_BUFFER && status != PDH_MORE_DATA {
        return None;
    }
    if buffer_size == 0 || item_count == 0 {
        return None;
    }
    let item_size = std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
    let capacity = (buffer_size as usize)
        .div_ceil(item_size)
        .max(item_count as usize);
    let mut items = vec![PDH_FMT_COUNTERVALUE_ITEM_W::default(); capacity];
    let mut actual_size = (items.len() * item_size) as u32;
    let mut actual_count = item_count;
    let status = unsafe {
        PdhGetFormattedCounterArrayW(
            counter,
            PDH_FMT_DOUBLE,
            &mut actual_size,
            &mut actual_count,
            items.as_mut_ptr(),
        )
    };
    if status != 0 {
        return None;
    }
    items
        .iter()
        .take(actual_count as usize)
        .filter_map(|item| {
            if item.FmtValue.CStatus != PDH_CSTATUS_VALID_DATA {
                return None;
            }
            let value = unsafe { item.FmtValue.Anonymous.doubleValue };
            value.is_finite().then_some(value.clamp(0.0, 100.0))
        })
        .reduce(f64::max)
}

#[cfg(not(windows))]
fn gpu_usage() -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::{
        validate_memory_limit_mib, CpuSampler, ResourceState, DEFAULT_AGENT_MEMORY_MIB,
        MIN_AGENT_MEMORY_MIB,
    };

    #[test]
    fn memory_limit_validation_covers_normal_boundary_and_failure() {
        assert!(validate_memory_limit_mib(MIN_AGENT_MEMORY_MIB).is_ok());
        assert!(validate_memory_limit_mib(DEFAULT_AGENT_MEMORY_MIB).is_ok());
        assert!(validate_memory_limit_mib(MIN_AGENT_MEMORY_MIB - 1).is_err());
    }

    #[test]
    fn cpu_sampler_has_no_fake_first_sample() {
        let mut sampler = CpuSampler::default();
        #[cfg(not(windows))]
        assert!(sampler.sample().is_none());
        #[cfg(windows)]
        assert!(sampler.sample().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn reads_real_windows_memory_and_cpu_samples() {
        let state = ResourceState::new();
        let first = state.snapshot();
        assert!(first.system_memory_total_bytes.unwrap_or_default() > 0);
        assert!(first.system_memory_used_bytes.unwrap_or_default() > 0);
        assert!(first.process_memory_bytes.unwrap_or_default() > 0);
        std::thread::sleep(std::time::Duration::from_millis(50));
        let second = state.snapshot();
        assert!(second.cpu_percent.is_some());
        assert!(second.sampled_at_ms >= first.sampled_at_ms);
    }

    #[cfg(windows)]
    #[test]
    fn assigns_real_child_process_to_limited_job() {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::IsProcessInJob;

        let state = ResourceState::new();
        state.set_agent_memory_limit(MIN_AGENT_MEMORY_MIB).unwrap();
        let mut command = crate::process_command::background_command("cmd.exe");
        command.args(["/D", "/C", "ping 127.0.0.1 -n 4 >NUL"]);
        let mut child = command.spawn().unwrap();
        state.attach_child(&child).unwrap();
        let job = state.job.lock().unwrap().clone().unwrap();
        let mut assigned = 0;
        let checked = unsafe {
            IsProcessInJob(
                child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE,
                job.handle,
                &mut assigned,
            )
        };
        assert_ne!(checked, 0);
        assert_ne!(assigned, 0);
        let _ = child.kill();
        let _ = child.wait();
    }
}
