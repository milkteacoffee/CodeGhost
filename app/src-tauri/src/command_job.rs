//! 同步命令的独立生命周期。不提供文件或网络沙箱。
use std::os::windows::{io::AsRawHandle, process::CommandExt};
use std::process::{Child, Command};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Thread32First, Thread32Next, THREADENTRY32, TH32CS_SNAPTHREAD},
        JobObjects::{AssignProcessToJobObject, QueryInformationJobObject, TerminateJobObject,
            JobObjectBasicAccountingInformation, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION},
        Threading::{OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME},
    },
};

pub struct CommandJob(HANDLE);
// 独占拥有内核句柄，允许随托管进程移动到状态锁；不共享可变用户态数据。
unsafe impl Send for CommandJob {}
impl Drop for CommandJob {
    fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
}

fn os_error(action: &str) -> String {
    format!("{action}：{}", std::io::Error::last_os_error())
}

impl CommandJob {
    pub(crate) fn terminate_and_wait(&self, timeout: std::time::Duration) -> Result<(), String> {
        if unsafe { TerminateJobObject(self.0, 1) } == 0 {
            return Err(os_error("无法终止沙箱命令进程树"));
        }
        let started = std::time::Instant::now();
        loop {
            let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            if unsafe { QueryInformationJobObject(self.0, JobObjectBasicAccountingInformation,
                &mut accounting as *mut _ as _, std::mem::size_of_val(&accounting) as u32,
                std::ptr::null_mut()) } == 0 {
                return Err(os_error("无法核验沙箱进程树清理"));
            }
            if accounting.ActiveProcesses == 0 { return Ok(()); }
            if started.elapsed() >= timeout { return Err("沙箱子进程清理超时，未确认全部退出".into()); }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    fn new() -> Result<Self, String> {
        Self::configured(false)
    }

    fn configured(sandbox: bool) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() { return Err(os_error("无法创建命令进程组")); }
        let job = Self(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if sandbox {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY;
            limits.BasicLimitInformation.ActiveProcessLimit = 128;
            limits.JobMemoryLimit = 512 * 1024 * 1024;
            let cores = std::thread::available_parallelism().map_err(|_| "无法确定沙箱 CPU 配额")?.get();
            let mut cpu = JOBOBJECT_CPU_RATE_CONTROL_INFORMATION::default();
            cpu.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
            cpu.Anonymous.CpuRate = (20_000 / cores).clamp(1, 10_000) as u32;
            if unsafe { SetInformationJobObject(handle, JobObjectCpuRateControlInformation,
                &cpu as *const _ as _, std::mem::size_of_val(&cpu) as u32) } == 0 {
                return Err(os_error("无法配置沙箱 CPU 上限"));
            }
        }
        if unsafe { SetInformationJobObject(handle, JobObjectExtendedLimitInformation,
            &limits as *const _ as _, std::mem::size_of_val(&limits) as u32) } == 0 {
            return Err(os_error("无法配置命令进程组"));
        }
        Ok(job)
    }

    /// Bind a process created suspended by a native launcher before any user code runs.
    pub(crate) fn attach_suspended_handle(process: HANDLE) -> Result<Self, String> {
        let job = Self::configured(true)?;
        if unsafe { AssignProcessToJobObject(job.0, process) } == 0 {
            return Err(os_error("无法绑定沙箱命令进程组"));
        }
        Ok(job)
    }

    pub fn attach_suspended_pty(child: &mut (dyn portable_pty::Child + Send + Sync), attach: impl FnOnce(u32) -> Result<(), String>) -> Result<Self, String> {
        let setup = (|| {
            let job = Self::new()?;
            let pid = child.process_id().ok_or("PTY 没有有效进程编号")?;
            let handle = child.as_raw_handle().ok_or("PTY 没有有效进程句柄")?;
            attach(pid)?;
            if unsafe { AssignProcessToJobObject(job.0, handle as HANDLE) } == 0 {
                return Err(os_error("无法绑定 PTY 进程组"));
            }
            resume_primary_thread(pid)?;
            Ok(job)
        })();
        if setup.is_err() { let _ = child.kill(); let _ = child.wait(); }
        setup
    }

    pub fn spawn(command: &mut Command, attach: impl FnOnce(&Child) -> Result<(), String>) -> Result<(Child, Self), String> {
        let job = Self::new()?;
        let handle = job.0;
        // 挂起主线程，避免赋予 Job 之前派生出不受管理的后代。
        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let mut child = command.spawn().map_err(|e| format!("无法启动命令：{e}"))?;
        let setup = (|| {
            attach(&child)?; // 先加入共享内存预算，再加入独立生命周期的嵌套 Job。
            if unsafe { AssignProcessToJobObject(handle, child.as_raw_handle() as HANDLE) } == 0 {
                return Err(os_error("无法绑定命令进程组"));
            }
            resume_primary_thread(child.id())
        })();
        if let Err(error) = setup {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok((child, job))
    }
}

fn resume_primary_thread(pid: u32) -> Result<(), String> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE { return Err(os_error("无法查找挂起的命令线程")); }
    let _snapshot = CommandJob(snapshot); // 仅复用关闭句柄的 RAII；此句柄不是 Job。
    let mut entry = THREADENTRY32::default();
    entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
    let mut found = unsafe { Thread32First(snapshot, &mut entry) };
    while found != 0 {
        if entry.th32OwnerProcessID == pid {
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if thread.is_null() { return Err(os_error("无法打开命令主线程")); }
            let _thread = CommandJob(thread);
            if unsafe { ResumeThread(thread) } == u32::MAX { return Err(os_error("无法恢复命令主线程")); }
            return Ok(());
        }
        entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
        found = unsafe { Thread32Next(snapshot, &mut entry) };
    }
    Err("找不到命令主线程，已停止启动".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    #[test]
    fn sandbox_limits_are_enforced_by_the_kernel() {
        use windows_sys::Win32::System::JobObjects::*;
        let job = CommandJob::configured(true).unwrap();
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        let mut cpu = JOBOBJECT_CPU_RATE_CONTROL_INFORMATION::default();
        unsafe {
            assert_ne!(QueryInformationJobObject(job.0, JobObjectExtendedLimitInformation,
                &mut limits as *mut _ as _, std::mem::size_of_val(&limits) as u32, std::ptr::null_mut()), 0);
            assert_ne!(QueryInformationJobObject(job.0, JobObjectCpuRateControlInformation,
                &mut cpu as *mut _ as _, std::mem::size_of_val(&cpu) as u32, std::ptr::null_mut()), 0);
            assert!((1..=10_000).contains(&cpu.Anonymous.CpuRate));
        }
        assert_eq!(limits.JobMemoryLimit, 512 * 1024 * 1024);
        assert_eq!(limits.BasicLimitInformation.ActiveProcessLimit, 128);
        assert_ne!(cpu.ControlFlags & JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, 0);
    }

    #[test]
    fn failed_tree_termination_is_an_explicit_error() {
        let job = CommandJob(std::ptr::null_mut());
        let error = job.terminate_and_wait(std::time::Duration::ZERO).unwrap_err();
        assert!(error.contains("无法终止沙箱命令进程树"), "{error}");
    }

    #[test]
    fn closing_command_job_kills_descendants_but_not_another_command() {
        check_tree_cleanup(false);
    }

    #[test]
    fn exited_parent_does_not_leave_detached_descendants() {
        check_tree_cleanup(true);
    }

    #[test]
    fn attachment_failure_never_runs_user_code() {
        let directory = tempfile::tempdir().unwrap();
        let mut command = crate::process_command::background_command("node.exe");
        command.current_dir(directory.path()).args(["-e", "require('fs').writeFileSync('ran.txt','unexpected')"]);
        let result = CommandJob::spawn(&mut command, |_| Err("fixture refusal".into()));
        assert!(matches!(result, Err(error) if error == "fixture refusal"));
        assert!(!directory.path().join("ran.txt").exists());
    }

    #[test]
    fn real_git_command_exits_under_command_job() {
        let resources = crate::system_resources::ResourceState::new();
        let mut command = crate::process_command::background_command("git.exe");
        command.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let (mut child, job) = CommandJob::spawn(&mut command, |c| resources.attach_child(c)).unwrap();
        let started = std::time::Instant::now();
        while child.try_wait().unwrap().is_none() && started.elapsed().as_secs() < 5 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let completed = child.try_wait().unwrap().is_some();
        drop(job);
        let output = child.wait_with_output().unwrap();
        assert!(completed, "真实 Git 命令不能在命令进程组中永久挂起");
        assert!(output.status.success(), "{:?}", output);
        assert!(String::from_utf8_lossy(&output.stdout).contains("git version"));
    }

    fn check_tree_cleanup(parent_exits: bool) {
        let resources = crate::system_resources::ResourceState::new();
        let mut first = crate::process_command::background_command("node.exe");
        let script = format!("const p=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{{}},1000)'],{{stdio:'ignore'}}); console.log(p.pid); {}",
            if parent_exits { "p.unref(); process.stdin.once('data',()=>process.exit(0));" } else { "setInterval(()=>{},1000);" });
        first.args(["-e", &script])
            .stdout(Stdio::piped()).stdin(Stdio::piped());
        let (mut child, job) = CommandJob::spawn(&mut first, |c| resources.attach_child(c)).unwrap();
        let mut second = crate::process_command::background_command("node.exe");
        second.args(["-e", "setInterval(()=>{},1000)"]);
        let (mut unrelated, other_job) = CommandJob::spawn(&mut second, |c| resources.attach_child(c)).unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut line = String::new();
            let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
            let _ = sender.send(result);
        });
        let line = receiver.recv_timeout(std::time::Duration::from_secs(10)).expect("命令启动不得无限等待").unwrap();
        let pid = line.trim().parse::<u32>().unwrap();
        let descendant = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!descendant.is_null());
        let _descendant = CommandJob(descendant);
        if parent_exits {
            use std::io::Write;
            child.stdin.as_mut().unwrap().write_all(b"exit\n").unwrap();
            child.wait().unwrap();
        }
        drop(job);
        assert_eq!(unsafe { WaitForSingleObject(descendant, 5000) }, 0, "后代进程应被清理");
        child.wait().unwrap();
        assert!(unrelated.try_wait().unwrap().is_none(), "不得终止其他命令");
        drop(other_job);
        unrelated.wait().unwrap();
    }
}
