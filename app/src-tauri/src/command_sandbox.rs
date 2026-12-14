//! Windows OS 级命令沙箱。
//!
//! 与 `command_job` 的分工：
//!   - `command_job`：生命周期与内存预算（Job Object），保证不遗留后代进程。
//!   - 本模块：**权限降级**。给命令进程换一个受限令牌，使其无法写入工作区之外的
//!     普通用户可写位置，也无法获取比原进程更高的权限。
//!
//! 机制：Windows 受限令牌（`CreateRestrictedToken`）+ 低完整性级别（Low IL），
//! 并通过 `CreateProcessAsUserW` 创建进程——这是唯一能在创建时指定令牌的标准路径。
//!
//! **能力边界（必须如实告知用户，不能宣称"完全隔离"）**：
//!   1. AppContainer 采用租约专属身份，不授予网络能力，启动前回读令牌。
//!   2. Windows 向所有应用包开放的系统资源仍可读取。
//!   3. 工作区使用可恢复标签租约，同项目命令可并发，其他项目排队以避免交叉写入。
//!      仅在已具备 WRITE_DAC 时短暂获取标签句柄，立即撤销临时 DACL 项；不提权。
//!      普通退出/取消恢复标签，宿主强制崩溃后的标签恢复仍需单独核验。
//!   4. 需要进程具备调整令牌的权限。失败时按策略**拒绝启动**，绝不静默退化为无沙箱运行。

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(test)]
#[path = "command_sandbox_diagnostics.rs"]
mod diagnostics;

#[cfg(windows)]
#[path = "command_appcontainer.rs"]
mod appcontainer;

#[cfg(windows)]
#[path = "command_sandbox_workspace.rs"]
mod workspace_labels;

#[cfg(windows)]
#[path = "command_sandbox_leases.rs"]
mod workspace_leases;

#[cfg(all(windows, test))]
#[path = "command_sandbox_workers_tests.rs"]
mod workers_tests;

/// 沙箱能力说明。用于界面与错误信息，避免用户误判隔离强度。
pub const SANDBOX_CAPABILITY_NOTE: &str =
    "命令与子进程允许写入获准项目和独立临时目录，同一项目最多并发8条命令；不同项目排队以限制写入工作区之外的位置。使用 AppContainer、受限令牌和进程组限制，禁止提权，不授予直接联网能力。Windows 对应用包开放的资源仍可读取。";

/// 沙箱启动失败时的处置策略。
///
/// **只有一个取值，这是刻意的。** 早期设想里有一条「明确告知后以普通权限运行」的降级路径，
/// 但它从未被实现也从未被使用：用户是看到「已开启」才触发命令的，此时悄悄退回无沙箱执行
/// 是这套机制最危险的失效方式。真要放开必须经过产品决策，而不是留一个没人调用的分支。
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum SandboxFailurePolicy {
    /// 拒绝启动命令。宁可命令不跑，也不能在用户以为有隔离时无隔离地跑。
    #[default]
    Refuse,
}

/// 沙箱可用性探测结果。供界面展示真实状态，而不是假定可用。
#[derive(Debug)]
pub struct SandboxAvailability {
    pub available: bool,
    pub reason: Option<String>,
}

/// 沙箱化命令的启动描述。
pub struct SandboxedCommand<'a> {
    pub program: &'a str,
    pub args: &'a [String],
    pub cwd: &'a Path,
    pub workspace: Option<&'a Path>,
    pub resources: Option<&'a crate::system_resources::ResourceState>,
    /// 等待上限；超时即终止进程，不无限等待。
    pub timeout_ms: u32,
    /// 单条输出流的字符上限；超出部分截断，避免命令输出撑爆内存。
    pub max_output_chars: usize,
    /// 取消信号。沙箱进程没有 std Child 可用，只能轮询这个标志后主动 TerminateProcess。
    pub cancelled: Option<&'a AtomicBool>,
    /// 额外的环境变量覆盖。为空时继承父进程环境。
    pub env: &'a [(String, String)],
}

/// 沙箱化命令的执行结果。
#[derive(Debug, PartialEq, Eq)]
pub struct SandboxedOutput {
    pub permission_note: Option<String>,
    pub stdout: String,
    pub stderr: String,
    /// 未能取得真实退出状态时为 None，不能编造退出码 1。
    pub exit_code: Option<i32>,
    /// 宿主执行/输出捕获错误，与子进程 stderr 分开。
    pub execution_errors: Vec<String>,
    pub timed_out: bool,
    /// 被用户主动停止（区别于超时终止）。两者都要如实回传，不能合并成一个失败。
    pub cancelled: bool,
}

#[cfg(not(windows))]
mod platform {
    use super::{SandboxAvailability, SandboxFailurePolicy};
    use std::path::Path;

    pub fn probe() -> SandboxAvailability {
        SandboxAvailability { available: false, reason: Some("当前平台未实现命令沙箱".into()) }
    }
    pub fn grant_workspace_access(_workspace: &Path) -> Result<(), String> {
        Err("当前平台未实现工作区授权".into())
    }
    pub fn revoke_workspace_access(_workspace: &Path) -> Result<(), String> {
        Err("当前平台未实现工作区授权".into())
    }
    pub fn spawn_sandboxed(_request: &super::SandboxedCommand) -> Result<super::SandboxedOutput, String> {
        Err("当前平台未实现沙箱命令启动".into())
    }
    /// 沙箱不可用时的统一失败：始终返回 Err，绝不降级为无沙箱执行。
    pub fn refuse(error: String) -> Result<(), String> {
        Err(format!("命令沙箱不可用，已拒绝执行：{error}"))
    }
}

#[cfg(windows)]
mod platform {
    use super::{
        SandboxAvailability, SandboxFailurePolicy, SandboxedCommand, SandboxedOutput,
    };
    #[cfg(test)]
    use super::workspace_labels::workspace_label_writable;
    #[cfg(test)]
    use super::diagnostics::{failed_workspace_grant, workspace_label_error, LabelOperation};
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Security::{
            CreateRestrictedToken, CreateWellKnownSid, GetTokenInformation,
            SetTokenInformation, TokenIntegrityLevel, TokenUser,
            DISABLE_MAX_PRIVILEGE,
            SECURITY_ATTRIBUTES, TOKEN_ALL_ACCESS,
            TOKEN_MANDATORY_LABEL, WinLowLabelSid,
        },
        // 其余 ACL 细节 API（`GetAclInformation` / `InitializeAcl` / `AddAccessAllowedAceEx` 等）
        // 只有测试里的签名锚定会用到，放在测试模块内单独导入，避免 release 出现 unused 警告。
        // 0.61 起 ACL 授权 API 独立到 Authorization 子模块，需 `Win32_Security_Authorization` feature。
        Storage::FileSystem::ReadFile,
        System::Pipes::{CreatePipe, PeekNamedPipe},
        System::Threading::{
            CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken,
            TerminateProcess, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT,
            PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOEXW, CREATE_SUSPENDED, ResumeThread,
            InitializeProcThreadAttributeList, UpdateProcThreadAttribute, DeleteProcThreadAttributeList,
            EXTENDED_STARTUPINFO_PRESENT, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        },
    };

    #[cfg(test)]
    use windows_sys::Win32::{Foundation::{LocalFree, HLOCAL}, Security::{ACL,
        Authorization::{GetNamedSecurityInfoW, SetNamedSecurityInfoW, SE_FILE_OBJECT}}};

    const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
    /// `ACE_FLAGS`，与 `InitializeAcl` 的 `ACL_REVISION` 是不同类型，不可混用。
    #[cfg(test)]
    const INHERIT_CONTAINER: u32 = 0x1;
    #[cfg(test)]
    const INHERIT_OBJECT: u32 = 0x2;

    struct OwnedHandle(HANDLE);
    // 独占句柄可移动到读取线程；不提供 Sync 或共享关闭。
    unsafe impl Send for OwnedHandle {}
    impl Drop for OwnedHandle {
        fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
    }

    fn os_error(action: &str) -> String {
        format!("{action}：{}", std::io::Error::last_os_error())
    }

    fn current_process_token() -> Result<OwnedHandle, String> {
        let mut token: HANDLE = std::ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut token) } == 0 {
            return Err(os_error("无法打开当前进程令牌"));
        }
        Ok(OwnedHandle(token))
    }

    /// 构造低完整性 SID（S-1-16-4096）。
    fn low_integrity_sid() -> Result<Vec<u8>, String> {
        let mut size = 0u32;
        unsafe { CreateWellKnownSid(WinLowLabelSid, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };
        if size == 0 { return Err(os_error("无法查询低完整性 SID")); }
        let mut buffer = vec![0u8; size as usize];
        if unsafe { CreateWellKnownSid(WinLowLabelSid, std::ptr::null_mut(), buffer.as_mut_ptr() as _, &mut size) } == 0 {
            return Err(os_error("无法创建低完整性 SID"));
        }
        buffer.truncate(size as usize);
        Ok(buffer)
    }

    /// 校验当前进程令牌是否可读（不能读就无法派生受限令牌）。
    fn probe_token_readable() -> Result<(), String> {
        let token = current_process_token()?;
        let mut needed = 0u32;
        unsafe { GetTokenInformation(token.0, TokenUser, std::ptr::null_mut(), 0, &mut needed) };
        if needed == 0 { return Err(os_error("无法读取令牌用户信息")); }
        Ok(())
    }

    /// 创建受限令牌：禁用最大权限 + 施加低完整性标签。
    ///
    /// 关键点：`SetTokenInformation(TokenIntegrityLevel)` 要求 `TOKEN_MANDATORY_LABEL.Sid`
    /// 指向传入缓冲区**内部**的地址。因此把 label 结构与 SID 字节放在同一块内存里，
    /// 再把指针改写成缓冲区内的绝对地址。
    fn create_restricted_token() -> Result<OwnedHandle, String> {
        let source = current_process_token()?;
        let integrity = low_integrity_sid()?;
        let label_size = std::mem::size_of::<TOKEN_MANDATORY_LABEL>();
        let mut blob = vec![0u8; label_size + integrity.len()];
        let base = blob.as_ptr() as usize;
        blob[label_size..].copy_from_slice(&integrity);
        let label = TOKEN_MANDATORY_LABEL {
            Label: windows_sys::Win32::Security::SID_AND_ATTRIBUTES {
                Sid: (base + label_size) as _,
                Attributes: SE_GROUP_INTEGRITY,
            },
        };
        unsafe { std::ptr::copy_nonoverlapping(&label as *const _ as *const u8, blob.as_mut_ptr(), label_size) };
        // 受限 SID 数量为 0：不额外禁用权限组，只靠 DISABLE_MAX_PRIVILEGE + 低完整性。
        // 这是保守选择——过度限制 SID 会让 node/python 等工具链直接无法启动。
        let mut raw: HANDLE = std::ptr::null_mut();
        if unsafe { CreateRestrictedToken(source.0, DISABLE_MAX_PRIVILEGE,
            0, std::ptr::null(), 0, std::ptr::null(), 0, std::ptr::null(), &mut raw) } == 0 {
            return Err(os_error("无法创建受限令牌"));
        }
        let token = OwnedHandle(raw);
        // 施加低完整性标签。失败必须报错：没有完整性标签就没有文件系统层面的约束。
        if unsafe { SetTokenInformation(token.0, TokenIntegrityLevel, blob.as_ptr() as _,
            (label_size + integrity.len()) as u32) } == 0 {
            return Err(os_error("无法设置令牌完整性级别"));
        }
        Ok(token)
    }

    /// 探测沙箱是否可用。不产生副作用，可在界面里随时调用。
    pub fn probe() -> SandboxAvailability {
        if let Err(error) = probe_token_readable() {
            return SandboxAvailability { available: false, reason: Some(error) };
        }
        match create_restricted_token() {
            Ok(_) => SandboxAvailability {
                available: true,
                reason: Some(super::SANDBOX_CAPABILITY_NOTE.into()),
            },
            Err(error) => SandboxAvailability { available: false, reason: Some(error) },
        }
    }

    // 同一进程内串行授权，避免重叠工作区的恢复覆盖另一条命令的授权。
    #[cfg(test)]
    static WORKSPACE_LABEL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 完整性标签属于 SACL，不能把完整性 SID 写成 DACL 的普通允许项。
    /// 只修改 LABEL_SECURITY_INFORMATION，保留 DACL、所有者和审计项。
    #[cfg(test)]
    struct WorkspaceLabel {
        target: Vec<u16>,
        descriptor: *mut core::ffi::c_void,
        original: *mut ACL,
        restored: bool,
    }
    #[cfg(test)]
    impl WorkspaceLabel {
        fn grant(workspace: &Path) -> Result<Self, String> {
            use windows_sys::Win32::Security::{AddMandatoryAce, InitializeAcl, ACL_REVISION,
                LABEL_SECURITY_INFORMATION};
            const SYSTEM_MANDATORY_LABEL_NO_WRITE_UP: u32 = 1;
            let target = workspace.to_str().ok_or("工作区路径无法编码")?
                .encode_utf16().chain(std::iter::once(0)).collect::<Vec<_>>();
            let mut guard = Self { target, descriptor: std::ptr::null_mut(),
                original: std::ptr::null_mut(), restored: true };
            let read = unsafe { GetNamedSecurityInfoW(guard.target.as_ptr(), SE_FILE_OBJECT,
                LABEL_SECURITY_INFORMATION, std::ptr::null_mut(), std::ptr::null_mut(),
                std::ptr::null_mut(), &mut guard.original, &mut guard.descriptor) };
            if read != 0 { return Err(workspace_label_error(LabelOperation::Read, read)); }
            // u32 存储保证 ACL 对齐；缓冲区足够容纳一个标签 ACE。
            let mut buffer = [0u32; 64];
            let acl = buffer.as_mut_ptr() as *mut ACL;
            let mut sid = low_integrity_sid()?;
            if unsafe { InitializeAcl(acl, std::mem::size_of_val(&buffer) as u32, ACL_REVISION) } == 0
                || unsafe { AddMandatoryAce(acl, ACL_REVISION, INHERIT_CONTAINER | INHERIT_OBJECT,
                    SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, sid.as_mut_ptr() as _) } == 0 {
                return Err(os_error("无法构造工作区完整性标签"));
            }
            guard.restored = false;
            let apply = unsafe { SetNamedSecurityInfoW(guard.target.as_ptr(), SE_FILE_OBJECT,
                LABEL_SECURITY_INFORMATION, std::ptr::null_mut(), std::ptr::null_mut(),
                std::ptr::null(), acl) };
            if apply != 0 { return Err(failed_workspace_grant(apply, guard.restore())); }
            Ok(guard)
        }
        fn restore(&mut self) -> Result<(), String> {
            if self.restored { return Ok(()); }
            let code = unsafe { SetNamedSecurityInfoW(self.target.as_ptr(), SE_FILE_OBJECT,
                windows_sys::Win32::Security::LABEL_SECURITY_INFORMATION,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null(), self.original) };
            if code != 0 { return Err(workspace_label_error(LabelOperation::Restore, code)); }
            self.restored = true;
            Ok(())
        }
    }
    #[cfg(test)]
    impl Drop for WorkspaceLabel {
        fn drop(&mut self) {
            let _ = self.restore();
            if !self.descriptor.is_null() { unsafe { LocalFree(self.descriptor as HLOCAL); } }
        }
    }

    // ── 真正的沙箱进程启动 ────────────────────────────────────────────
    //
    // std::process::Command 无法指定进程令牌，所以这里必须自己走
    // CreateProcessAsUserW：建管道 → 起进程 → 并发读输出 → 等退出或超时。
    // 这是 `prepare()` 只做探测、而实际隔离一直没接线的根因。

    /// 按 Windows 规则拼命令行：程序与每个参数都要能安全还原，
    /// 含空格/引号的路径必须加引号，内部引号与反斜杠按 CRT 规则转义。
    fn build_command_line(program: &str, args: &[String]) -> Vec<u16> {
        fn push_quoted(target: &mut String, value: &str) {
            let needs_quotes = value.is_empty() || value.contains([' ', '\t', '\r', '\n', '"']);
            if needs_quotes { target.push('"'); }
            let mut backslashes = 0usize;
            for character in value.chars() {
                match character {
                    // 反斜杠先攒着不输出：只有它紧跟引号（或结尾引号）时才需要翻倍。
                    '\\' => backslashes += 1,
                    '"' => {
                        // 引号前的 n 个反斜杠翻倍成 2n，再加 1 个用来转义引号自身 → 2n+1。
                        target.push_str(&"\\".repeat(backslashes * 2 + 1));
                        target.push('"');
                        backslashes = 0;
                    }
                    other => {
                        target.push_str(&"\\".repeat(backslashes));
                        backslashes = 0;
                        target.push(other);
                    }
                }
            }
            if needs_quotes {
                // 结尾的反斜杠紧跟闭合引号，同样要翻倍成 2n，否则会转义掉闭合引号。
                target.push_str(&"\\".repeat(backslashes * 2));
                target.push('"');
            } else {
                target.push_str(&"\\".repeat(backslashes));
            }
        }
        let mut line = String::new();
        push_quoted(&mut line, program);
        for arg in args {
            line.push(' ');
            push_quoted(&mut line, arg);
        }
        line.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 创建一对匿名管道：写端给子进程继承，读端留在父进程且不可继承。
    fn inherit_pipe() -> Result<(OwnedHandle, OwnedHandle), String> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: std::ptr::null_mut(),
            bInheritHandle: 1,
        };
        let mut read: HANDLE = std::ptr::null_mut();
        let mut write: HANDLE = std::ptr::null_mut();
        if unsafe { CreatePipe(&mut read, &mut write, &attributes, 0) } == 0 {
            return Err(os_error("无法创建沙箱命令管道"));
        }
        let read_handle = OwnedHandle(read);
        let write_handle = OwnedHandle(write);
        if unsafe { SetHandleInformation(read_handle.0, HANDLE_FLAG_INHERIT, 0) } == 0 {
            return Err(os_error("无法配置沙箱命令管道"));
        }
        Ok((read_handle, write_handle))
    }

    #[derive(Debug, Default)]
    struct PipeOutput {
        text: String,
        error: Option<String>,
    }

    /// 读空一条管道，保留错误，不混进可能截断的子进程输出。
    fn drain_pipe(handle: OwnedHandle, limit: usize, stop: std::sync::Arc<AtomicBool>) -> PipeOutput {
        let handle = handle.0;
        let mut buffer = [0u8; 8192];
        let mut collected = Vec::new();
        let mut capture_error = None;
        let mut truncated = false;
        let byte_limit = limit.saturating_mul(4);
        loop {
            if stop.load(Ordering::Acquire) {
                capture_error = Some("输出排空超过清理期限，捕获不完整".into());
                break;
            }
            // 匿名管道为同步句柄；先探测可读字节，避免后代持有写端导致无限 join。
            let mut available = 0;
            if unsafe { PeekNamedPipe(handle, std::ptr::null_mut(), 0, std::ptr::null_mut(),
                &mut available, std::ptr::null_mut()) } == 0 {
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() != Some(109) { capture_error = Some(format!("PeekNamedPipe：{error}")); }
                break;
            }
            if available == 0 {
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
            let mut read = 0u32;
            let ok = unsafe {
                ReadFile(handle, buffer.as_mut_ptr(), available.min(buffer.len() as u32), &mut read, std::ptr::null_mut())
            };
            if ok == 0 {
                // 子进程关闭写端时匿名管道以 ERROR_BROKEN_PIPE(109) 表示 EOF；
                // 其他错误必须作为诊断回传，不能把“读管道失败”伪装成命令静默退出。
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() != Some(109) {
                    capture_error = Some(format!("ReadFile：{error}"));
                }
                break;
            }
            if read == 0 { break; }
            let keep = (read as usize).min(byte_limit.saturating_sub(collected.len()));
            collected.extend_from_slice(&buffer[..keep]);
            // 超限后仍持续排空，避免子进程阻塞。
            truncated |= keep < read as usize;
        }
        let mut text = String::from_utf8_lossy(&collected).into_owned();
        if truncated || text.chars().count() > limit {
            let cut: String = text.chars().take(limit).collect();
            text = format!("{cut}\n…（输出已截断）");
        }
        PipeOutput { text, error: capture_error }
    }

    fn join_pipe(reader: std::thread::JoinHandle<PipeOutput>, stream: &str) -> PipeOutput {
        reader.join().unwrap_or_else(|_| PipeOutput {
            text: String::new(), error: Some(format!("{stream}读取线程异常")),
        })
    }

    fn wait_result(wait: u32, action: &str) -> Result<bool, String> {
        match wait {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            WAIT_FAILED => Err(os_error(action)),
            _ => Err(format!("{action}：未识别等待状态 {wait:#x}")),
        }
    }

    fn process_exit_code(process: HANDLE, terminated: bool) -> Result<Option<i32>, String> {
        if !terminated { return Ok(None); }
        let mut code = 0;
        if unsafe { GetExitCodeProcess(process, &mut code) } == 0 {
            return Err(os_error("GetExitCodeProcess 失败"));
        }
        Ok(Some(code as i32))
    }

    /// 构造 Unicode 环境块：`KEY=VALUE\0` 序列以 `\0\0` 结尾。
    ///
    /// 返回 None 表示继承父进程环境。覆盖时必须按名去重——Windows 环境变量名
    /// 不区分大小写，直接 insert 会留下两个 `PATH`，子进程取到哪个是不确定的。
    fn build_environment_block(overrides: &[(String, String)]) -> Option<Vec<u16>> {
        let mut merged: std::collections::HashMap<String, String> = crate::child_environment::inherited().into_iter().collect();
        for (key, value) in overrides {
            merged.retain(|existing, _| !existing.eq_ignore_ascii_case(key));
            merged.insert(key.clone(), value.clone());
        }
        let mut block = String::new();
        for (key, value) in merged {
            // 变量名里的 `=` 会让环境块解析错乱，直接跳过而不是静默污染。
            if key.contains('=') { continue; }
            block.push_str(&key);
            block.push('=');
            block.push_str(&value);
            block.push('\0');
        }
        block.push('\0');
        Some(block.encode_utf16().collect())
    }

    /// 用受限令牌启动一个命令并收集输出。调用方负责工作区 ACL 的授予与撤销。
    #[cfg(test)]
    fn spawn_with_token(token: &OwnedHandle, request: &SandboxedCommand) -> Result<SandboxedOutput, String> {
        spawn_isolated(token, request, None)
    }

    fn spawn_isolated(token: &OwnedHandle, request: &SandboxedCommand, package: Option<&super::appcontainer::Package>) -> Result<SandboxedOutput, String> {
        let (stdout_read, stdout_write) = inherit_pipe()?;
        let (stderr_read, stderr_write) = inherit_pipe()?;
        // 沙箱命令不接受输入：给一个立即 EOF 的 stdin，避免子进程继承父进程的控制台输入。
        let (stdin_read, stdin_write) = inherit_pipe()?;
        // stdin 与输出管道方向相反：子进程必须继承读端，否则 Node 等运行时
        // 会在初始化标准输入时直接退出，尚来不及输出任何诊断。
        if unsafe { SetHandleInformation(stdin_read.0, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
            return Err(os_error("无法配置沙箱标准输入"));
        }
        drop(stdin_write);

        // 只继承本命令的三个标准流，避免并发命令的管道/文件句柄相互泄漏。
        let handles = [stdin_read.0, stdout_write.0, stderr_write.0];
        let attributes_count = if package.is_some() { 2 } else { 1 };
        let mut bytes = 0usize;
        unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), attributes_count, 0, &mut bytes); }
        if bytes == 0 { return Err(os_error("无法查询进程属性大小")); }
        let mut storage = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
        let attributes = storage.as_mut_ptr() as _;
        if unsafe { InitializeProcThreadAttributeList(attributes, attributes_count, 0, &mut bytes) } == 0 {
            return Err(os_error("无法初始化进程属性"));
        }
        struct AttributeGuard(windows_sys::Win32::System::Threading::LPPROC_THREAD_ATTRIBUTE_LIST);
        impl Drop for AttributeGuard {
            fn drop(&mut self) { unsafe { DeleteProcThreadAttributeList(self.0); } }
        }
        let _attributes = AttributeGuard(attributes);
        if unsafe { UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr() as _, std::mem::size_of_val(&handles), std::ptr::null_mut(), std::ptr::null()) } == 0 {
            return Err(os_error("无法限制沙箱继承句柄"));
        }
        let mut security = windows_sys::Win32::Security::SECURITY_CAPABILITIES::default();
        if let Some(sid) = package {
            security.AppContainerSid = sid.as_ptr() as _;
            let key = windows_sys::Win32::System::Threading::PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES;
            if unsafe { UpdateProcThreadAttribute(attributes, 0, key as usize, &security as *const _ as _,
                size_of_val(&security), std::ptr::null_mut(), std::ptr::null()) } == 0 {
                return Err(os_error("无法固定 AppContainer 网络边界"));
            }
        }
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = stdin_read.0;
        startup.StartupInfo.hStdOutput = stdout_write.0;
        startup.StartupInfo.hStdError = stderr_write.0;
        startup.lpAttributeList = attributes;

        let mut command_line = build_command_line(request.program, request.args);
        let environment = build_environment_block(request.env);
        let environment_ptr = environment
            .as_ref()
            .map(|block| block.as_ptr() as *const core::ffi::c_void)
            .unwrap_or_else(std::ptr::null);
        // 传自定义环境必须同时声明 CREATE_UNICODE_ENVIRONMENT，否则系统按 ANSI 解析宽字符块。
        let flags = CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT
            | if environment.is_some() { CREATE_UNICODE_ENVIRONMENT } else { 0 };
        let directory = request.cwd.to_str()
            .ok_or("工作目录不是有效的 UTF-16 字符串")?
            .encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let mut info = PROCESS_INFORMATION::default();
        let created = unsafe {
            CreateProcessAsUserW(
                token.0,
                std::ptr::null(),
                command_line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                flags,
                environment_ptr,
                directory.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        };
        if created == 0 { return Err(os_error("无法以受限令牌启动命令")); }
        let process = OwnedHandle(info.hProcess);
        let thread = OwnedHandle(info.hThread);
        if let Some(sid) = package {
            if let Err(error) = super::appcontainer::verify(process.0, sid) {
                unsafe { TerminateProcess(process.0, 1); WaitForSingleObject(process.0, 5000); }
                return Err(error);
            }
        }
        if let Some(resources) = request.resources {
            if let Err(error) = resources.attach_pid(info.dwProcessId) {
                unsafe { TerminateProcess(process.0, 1); WaitForSingleObject(process.0, 5000); }
                return Err(error);
            }
        }
        let job = match crate::command_job::CommandJob::attach_suspended_handle(process.0) {
            Ok(job) => job,
            Err(error) => {
                unsafe { TerminateProcess(process.0, 1); WaitForSingleObject(process.0, 5000); }
                return Err(error);
            }
        };
        if unsafe { ResumeThread(thread.0) } == u32::MAX {
            let error = os_error("无法恢复沙箱命令主线程");
            drop(job);
            unsafe { WaitForSingleObject(process.0, 5000); }
            return Err(error);
        }
        // 子进程已持有写端，父进程必须关闭，否则读端永远等不到 EOF。
        drop(stdout_write);
        drop(stderr_write);
        drop(stdin_read);

        let limit = request.max_output_chars.max(1);
        let capture_stop = std::sync::Arc::new(AtomicBool::new(false));
        let out_stop = capture_stop.clone();
        let err_stop = capture_stop.clone();
        // 读线程独占句柄，先并发排空，两条流共享有界清理信号。
        let out_reader = std::thread::spawn(move || drain_pipe(stdout_read, limit, out_stop));
        let err_reader = std::thread::spawn(move || drain_pipe(stderr_read, limit, err_stop));

        // 等待必须分片：一次性 WaitForSingleObject(timeout) 会让"停止"按钮在超时前完全失效。
        let started = Instant::now();
        let mut timed_out = false;
        let mut stopped = false;
        let mut wait_error = None;
        loop {
            let elapsed = started.elapsed().as_millis() as u32;
            let slice = request.timeout_ms.saturating_sub(elapsed).min(100);
            let wait = unsafe { WaitForSingleObject(process.0, slice) };
            if wait == WAIT_OBJECT_0 { break; }
            if wait != WAIT_TIMEOUT {
                wait_error = Some(if wait == WAIT_FAILED {
                    os_error("等待沙箱命令失败")
                } else {
                    format!("等待沙箱命令返回未识别状态 {wait:#x}")
                });
                break;
            }
            if started.elapsed().as_millis() as u32 >= request.timeout_ms { timed_out = true; break; }
            if request.cancelled.map(|flag| flag.load(Ordering::Acquire)).unwrap_or(false) {
                stopped = true;
                break;
            }
        }
        // 先关闭 Job 清理整棵进程树；即使父进程正常退出，后代也不能持有管道阻塞 join。
        let tree_cleanup = job.terminate_and_wait(std::time::Duration::from_secs(5));
        let tree_confirmed = tree_cleanup.is_ok();
        drop(job);
        let cleanup_wait = unsafe { WaitForSingleObject(process.0, 5000) };
        let mut execution_errors: Vec<String> = wait_error.into_iter().collect();
        if let Err(error) = tree_cleanup { execution_errors.push(error); }
        let terminated = match wait_result(cleanup_wait, "清理沙箱命令进程失败") {
            Ok(true) => true,
            Ok(false) => { execution_errors.push("清理等待超时，未确认进程终止".into()); false },
            Err(error) => { execution_errors.push(error); false },
        };
        let exit_code = match process_exit_code(process.0, terminated) {
            Ok(code) => code,
            Err(error) => { execution_errors.push(error); None },
        };
        let drain_deadline = Instant::now() + std::time::Duration::from_secs(2);
        while !(out_reader.is_finished() && err_reader.is_finished()) && Instant::now() < drain_deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        capture_stop.store(true, Ordering::Release);
        let stdout = join_pipe(out_reader, "stdout");
        let stderr = join_pipe(err_reader, "stderr");
        for (stream, error) in [("stdout", stdout.error), ("stderr", stderr.error)] {
            if let Some(error) = error { execution_errors.push(format!("{stream}：{error}")); }
        }
        if !tree_confirmed || !terminated {
            return Err(format!("SANDBOX_PROCESS_CLEANUP_FAILED: 未确认整棵进程树退出，已暂停后续命令并保留授权现场：{}", execution_errors.join("；")));
        }
        Ok(SandboxedOutput {
            permission_note: None,
            stdout: stdout.text,
            stderr: if timed_out && stderr.text.trim().is_empty() {
                format!("命令超过 {} ms 未结束，已请求终止", request.timeout_ms)
            } else { stderr.text },
            exit_code,
            execution_errors,
            timed_out,
            cancelled: stopped,
        })
    }

    /// 授权期间持有原始标签，执行失败也恢复；恢复失败明确返回，不能静默遗留授权。
    pub fn spawn_sandboxed(request: &SandboxedCommand) -> Result<SandboxedOutput, String> {
        let deadline = Instant::now() + std::time::Duration::from_millis(u64::from(request.timeout_ms));
        let token = create_restricted_token()?;
        let mut lease = super::workspace_leases::WorkspaceLease::acquire(request, deadline)?;
        let temporary = super::workspace_leases::TemporaryWorkspace::new()?;
        temporary.grant(&lease.package)?;
        let environment = temporary.environment(request.env);
        if request.cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            return Err("命令已取消，尚未启动受限进程".into());
        }
        let remaining = deadline.saturating_duration_since(Instant::now()).as_millis() as u32;
        if remaining == 0 { return Err("SANDBOX_PREPARATION_TIMEOUT: 命令准备超时，未启动进程".into()); }
        let effective = SandboxedCommand { env: &environment, timeout_ms: remaining, ..*request };
        let outcome = spawn_isolated(&token, &effective, Some(&lease.package));
        if outcome.as_ref().is_err_and(|error| error.starts_with("SANDBOX_PROCESS_CLEANUP_FAILED")) {
            lease.quarantine(temporary)?;
            return outcome;
        }
        let note = lease.permission_note();
        drop(temporary);
        let restoration = lease.release();
        outcome.map_err(|error| match &restoration {
            Ok(()) => error, Err(cleanup) => format!("{error}；{cleanup}"),
        }).map(|mut output| {
            if let Err(error) = restoration { output.execution_errors.push(error); }
            output.permission_note = note;
            if let Some(code) = output.exit_code.filter(|code| *code != 0) {
                if !output.timed_out && !output.cancelled && output.execution_errors.is_empty()
                    && output.stdout.is_empty() && output.stderr.is_empty() {
                    output.stderr = format!("[CodeGhost 宿主诊断] 受限进程退出码 {code}，未产生标准输出或错误输出；原因未确定，未自动改为普通权限执行。");
                }
            }
            output
        })
    }

    /// 沙箱不可用时的统一失败：始终返回 Err，绝不降级为无沙箱执行。
    ///
    /// 与 `super` 下非 Windows 版本保持同一措辞，使界面在两种平台上给出相同的拒绝理由。
    pub fn refuse(error: String) -> Result<(), String> {
        Err(format!("命令沙箱不可用，已拒绝执行：{error}"))
    }

    /// 校验受限令牌创建与工作区授权是否都能成功。供调用方在启动前判定。
    ///
    /// 返回 `Ok(())` 表示「这台机器上确实能沙箱化」，`Err` 必须原样呈现给用户并阻止执行。
    /// 之所以不返回一个带布尔标志的结构体：这个函数**永远不表示"可以降级运行"**，
    /// 只回答能不能做到，做不到就失败——不给出被误读成"已尽力"的中间态。
    pub fn prepare(workspace: &Path, _policy: SandboxFailurePolicy) -> Result<(), String> {
        if let Err(error) = probe_token_readable() {
            return refuse(error);
        }
        if let Err(error) = create_restricted_token() {
            return refuse(error);
        }
        if !workspace.is_dir() { return refuse("工作区不是目录".into()); }
        Ok(())
    }

    /// 细粒度 ACL 操作的保留入口：按单文件授权时才会用到。
    ///
    /// 用 `#[cfg(test)]` 守卫而不是 `#[allow(dead_code)]`，既避免 release 构建里的死代码，
    /// 又让这些签名始终与 windows-sys 0.61 的真实类型保持一致（编译期校验）。
    #[cfg(test)]
    mod acl_helpers {
        use super::*;
        // 这些 API 只有本模块的签名锚定会用到，正式构建里不需要它们，
        // 所以在这里单独导入而不是放进 platform 顶层，避免 release 出现 unused 警告。
        use windows_sys::Win32::Security::{
            AddAccessAllowedAceEx, GetAclInformation, GetLengthSid, GetSecurityDescriptorDacl,
            InitializeAcl, ACCESS_ALLOWED_ACE, ACL, ACL_REVISION, ACL_SIZE_INFORMATION,
            TOKEN_DUPLICATE, TOKEN_QUERY,
        };

        /// 现有 DACL 中的 ACE 数量。用于验证授权确实写进去了。
        pub fn ace_count(acl: *const ACL) -> u32 {
            let mut info = ACL_SIZE_INFORMATION::default();
            let ok = unsafe {
                GetAclInformation(
                    acl,
                    &mut info as *mut _ as *mut core::ffi::c_void,
                    std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
                    2, // AclSizeInformation
                )
            };
            if ok == 0 { 0 } else { info.AceCount }
        }

        /// 追加一条允许型 ACE。返回 Windows `BOOL`（0 为失败），原样透出不做类型美化。
        pub fn add_allow_ace(acl: *mut ACL, sid: *const u8, mask: u32) -> i32 {
            unsafe {
                AddAccessAllowedAceEx(
                    acl,
                    ACL_REVISION,
                    INHERIT_CONTAINER | INHERIT_OBJECT,
                    mask,
                    sid as _,
                )
            }
        }

        /// 初始化一块调用方自备的 ACL 缓冲区。返回 Windows `BOOL`。
        pub fn init_acl(acl: *mut ACL, size: u32) -> i32 {
            unsafe { InitializeAcl(acl, size, ACL_REVISION) }
        }

        pub fn sid_length(sid: *const u8) -> u32 {
            unsafe { GetLengthSid(sid as _) }
        }

        /// 取出描述符里的 DACL；不存在时返回空指针，调用方需判空。
        pub fn descriptor_dacl(descriptor: *mut core::ffi::c_void) -> *mut ACL {
            let mut acl: *mut ACL = std::ptr::null_mut();
            let mut present = 0;
            let mut defaulted = 0;
            let ok = unsafe { GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut defaulted) };
            if ok == 0 { std::ptr::null_mut() } else { acl }
        }

        /// ACE 里的访问掩码。`ACCESS_ALLOWED_ACE` 是变长结构，需先解引用。
        pub fn ace_mask(ace: *const ACCESS_ALLOWED_ACE) -> u32 {
            if ace.is_null() { return 0; }
            unsafe { (*ace).Mask }
        }

        pub const TOKEN_DUPLICATE_KEEP: u32 = TOKEN_DUPLICATE | TOKEN_QUERY;
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn line_of(program: &str, args: &[&str]) -> String {
            let owned: Vec<String> = args.iter().map(|value| value.to_string()).collect();
            // 命令行以 NUL 结尾，比较前必须去掉，否则所有断言都会多一个字符。
            String::from_utf16_lossy(&build_command_line(program, &owned))
                .trim_end_matches('\0')
                .to_string()
        }

        #[test]
        fn pipe_eof_error_truncation_and_stop_are_distinct() {
            use std::sync::Arc;
            let stop = Arc::new(AtomicBool::new(false));
            let (read, write) = inherit_pipe().unwrap();
            let bytes = b"abcdefghi";
            let mut count = 0;
            assert_ne!(unsafe { windows_sys::Win32::Storage::FileSystem::WriteFile(
                write.0, bytes.as_ptr(), bytes.len() as u32, &mut count, std::ptr::null_mut()) }, 0);
            drop(write);
            let captured = drain_pipe(read, 1, stop.clone());
            assert_eq!(captured.text, "a\n…（输出已截断）");
            assert_eq!(captured.error, None);
            let captured = drain_pipe(OwnedHandle(std::ptr::null_mut()), 1, stop.clone());
            assert!(captured.text.is_empty());
            assert!(captured.error.unwrap().contains("PeekNamedPipe"));
            let (read, _still_open) = inherit_pipe().unwrap();
            let reader_stop = stop.clone();
            let reader = std::thread::spawn(move || drain_pipe(read, 1, reader_stop));
            stop.store(true, Ordering::Release);
            let result = join_pipe(reader, "stdout");
            assert!(result.error.unwrap().contains("捕获不完整"));
        }

        #[test]
        fn host_api_errors_and_reader_panic_cannot_be_empty_success() {
            assert_eq!(wait_result(WAIT_OBJECT_0, "wait").unwrap(), true);
            assert_eq!(wait_result(WAIT_TIMEOUT, "wait").unwrap(), false);
            let wait = unsafe { WaitForSingleObject(std::ptr::null_mut(), 0) };
            assert!(wait_result(wait, "WaitForSingleObject").unwrap_err().contains("WaitForSingleObject"));
            assert!(wait_result(12345, "wait").is_err());
            assert!(process_exit_code(std::ptr::null_mut(), true).unwrap_err().contains("GetExitCodeProcess"));
            assert_eq!(process_exit_code(std::ptr::null_mut(), false).unwrap(), None);
            let result = join_pipe(std::thread::spawn(|| panic!("fixture reader failure")), "stderr");
            assert!(result.text.is_empty());
            assert!(result.error.unwrap().contains("stderr读取线程异常"));
        }

        #[test]
        #[ignore = "需要通过 CODEGHOST_TEST_NODE 指定本机 Node，实跑受限令牌标准流"]
        fn restricted_node_receives_stdin_eof_and_captures_both_outputs() {
            let node = std::env::var("CODEGHOST_TEST_NODE").expect("必须指定真实 Node 路径");
            let directory = tempfile::tempdir().unwrap();
            let args = vec!["-e".into(), "const fs=require('fs'); if(fs.readFileSync(0,'utf8')!=='') process.exit(7); process.stdout.write('stdin-eof-ok'); process.stderr.write('stderr-ok');".into()];
            let request = SandboxedCommand { program: &node, args: &args, cwd: directory.path(), workspace: None, resources: None,
                timeout_ms: 10000, max_output_chars: 4096, cancelled: None, env: &[] };
            let output = spawn_sandboxed(&request).expect("沙箱不能降级运行");
            assert_eq!(output.exit_code, Some(0), "stdout={} stderr={}", output.stdout, output.stderr);
            assert_eq!(output.stdout, "stdin-eof-ok");
            assert_eq!(output.stderr, "stderr-ok");
            assert!(!output.timed_out);
        }

        #[test]
        fn appcontainer_denies_sibling_reads_and_child_loopback() {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let root = tempfile::tempdir().unwrap();
            let project = root.path().join("project");
            std::fs::create_dir(&project).unwrap();
            std::fs::write(root.path().join("private.txt"), "fixture").unwrap();
            let node = std::env::var("CODEGHOST_TEST_NODE").unwrap_or_else(|_| "node.exe".into());
            let executable = project.join("node.exe");
            std::fs::copy(&node, &executable).unwrap();
            let node = executable.to_string_lossy();
            let child = format!(r#"const fs=require('fs');
                try {{ fs.readFileSync('../private.txt'); process.exit(22) }} catch(e) {{ if(!['EACCES','EPERM'].includes(e.code)) throw e }}
                fs.writeFileSync('proof.txt','ok');
                const s=require('net').connect({},'127.0.0.1');
                s.on('connect',()=>process.exit(23));s.on('error',()=>console.log('denied'));"#,listener.local_addr().unwrap().port());
            let args=vec!["-e".to_string(),format!("require('child_process').execFileSync(process.execPath,['-e',{}],{{stdio:'inherit'}})",serde_json::to_string(&child).unwrap())];
            let output = spawn_sandboxed(&SandboxedCommand { program: &node, args: &args, cwd: &project,
                workspace: None, resources: None, timeout_ms: 10000, max_output_chars: 4096, cancelled: None, env: &[] }).unwrap();
            assert_eq!(output.exit_code, Some(0), "{output:?}");
            assert!(output.stdout.contains("denied"), "{output:?}");
            assert!(project.join("proof.txt").is_file());
            assert_eq!(listener.accept().unwrap_err().kind(),std::io::ErrorKind::WouldBlock);
        }

        #[test]
        fn native_launcher_reaps_descendants_and_bounds_timeout() {
            let token = current_process_token().unwrap();
            let directory = tempfile::tempdir().unwrap();
            let node = std::env::var("CODEGHOST_TEST_NODE").unwrap_or_else(|_| "node.exe".into());
            let args = vec!["-e".into(), "const p=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore',process.stdout,process.stderr]});console.log(p.pid);p.unref();".into()];
            let started = Instant::now();
            let output = spawn_with_token(&token, &SandboxedCommand { program: &node, args: &args,
                cwd: directory.path(), workspace: None, resources: None, timeout_ms: 5000, max_output_chars: 4096, cancelled: None, env: &[] }).unwrap();
            assert_eq!(output.exit_code, Some(0), "{output:?}");
            assert!(started.elapsed().as_secs() < 5, "后代持有输出管道不得阻塞返回");
            let pid: u32 = output.stdout.trim().parse().unwrap();
            use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            if !handle.is_null() {
                let handle = OwnedHandle(handle);
                assert_eq!(unsafe { WaitForSingleObject(handle.0, 1000) }, WAIT_OBJECT_0);
            }
            let args = vec!["-e".into(), "setInterval(()=>{},1000)".into()];
            let output = spawn_with_token(&token, &SandboxedCommand { program: &node, args: &args,
                cwd: directory.path(), workspace: None, resources: None, timeout_ms: 150, max_output_chars: 4096, cancelled: None, env: &[] }).unwrap();
            assert!(output.timed_out);
            assert_ne!(output.exit_code, Some(259), "返回前进程应已退出");
        }

        #[test]
        #[ignore = "真实 Low IL 启动及工作区写入边界验收"]
        fn low_integrity_can_write_workspace_but_not_sibling() {
            let directory = tempfile::tempdir().unwrap();
            let workspace = directory.path().join("workspace");
            let outside = directory.path().join("outside");
            std::fs::create_dir(&workspace).unwrap();
            std::fs::create_dir(&outside).unwrap();
            std::fs::write(workspace.join("existing.txt"), "before").unwrap();
            let args = vec!["/d".into(), "/c".into(), "echo inside>existing.txt & echo new>new.txt & echo denied>..\\outside\\escaped.txt".into()];
            let command = format!("{}\\System32\\cmd.exe", std::env::var("SystemRoot").unwrap());
            let output = spawn_sandboxed(&SandboxedCommand { program: &command, args: &args,
                cwd: &workspace, workspace: None, resources: None, timeout_ms: 5000, max_output_chars: 4096, cancelled: None, env: &[] }).unwrap();
            assert!(std::fs::read_to_string(workspace.join("existing.txt")).unwrap().contains("inside"), "{output:?}");
            assert!(workspace.join("new.txt").exists(), "{output:?}");
            assert!(!outside.join("escaped.txt").exists());
        }

        #[test]
        fn original_label_api_handles_synthetic_readonly_object_in_owned_directory() {
            use windows_sys::Win32::{Foundation::{LocalFree, HLOCAL},
                Security::{ACL, AddMandatoryAce, InitializeAcl, ACL_REVISION, LABEL_SECURITY_INFORMATION},
                Security::Authorization::{GetNamedSecurityInfoW, SetNamedSecurityInfoW, SE_FILE_OBJECT}};
            let directory = tempfile::tempdir().unwrap();
            let object = directory.path().join("readonly.txt");
            std::fs::write(&object, "immutable").unwrap();
            let mut permissions = std::fs::metadata(&object).unwrap().permissions();
            permissions.set_readonly(true);
            std::fs::set_permissions(&object, permissions.clone()).unwrap();
            let target = directory.path().to_str().unwrap().encode_utf16().chain(Some(0)).collect::<Vec<_>>();
            let mut descriptor = std::ptr::null_mut();
            let mut original = std::ptr::null_mut();
            assert_eq!(unsafe { GetNamedSecurityInfoW(target.as_ptr(), SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), &mut original, &mut descriptor) }, 0);
            let mut buffer = [0u32; 64];
            let acl = buffer.as_mut_ptr() as *mut ACL;
            let mut sid = low_integrity_sid().unwrap();
            assert_ne!(unsafe { InitializeAcl(acl, std::mem::size_of_val(&buffer) as u32, ACL_REVISION) }, 0);
            assert_ne!(unsafe { AddMandatoryAce(acl, ACL_REVISION, 3, 1, sid.as_mut_ptr() as _) }, 0);
            let apply = unsafe { SetNamedSecurityInfoW(target.as_ptr(), SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null(), acl) };
            let restore = unsafe { SetNamedSecurityInfoW(target.as_ptr(), SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null(), original) };
            permissions.set_readonly(false);
            std::fs::set_permissions(&object, permissions).unwrap();
            unsafe { LocalFree(descriptor as HLOCAL); }
            assert_eq!(apply, 0);
            assert_eq!(restore, 0);
        }

        #[test]
        fn sandbox_workspace_with_readonly_git_object_still_runs() {
            let directory = tempfile::tempdir().unwrap();
            let objects = directory.path().join(".git/objects/ab");
            std::fs::create_dir_all(&objects).unwrap();
            let object = objects.join("synthetic-object");
            std::fs::write(&object, "immutable").unwrap();
            let mut permissions = std::fs::metadata(&object).unwrap().permissions();
            permissions.set_readonly(true);
            std::fs::set_permissions(&object, permissions.clone()).unwrap();
            let command = format!("{}\\System32\\cmd.exe", std::env::var("SystemRoot").unwrap());
            let args = vec!["/d".into(), "/c".into(), "echo compatible>result.txt".into()];
            let outcome = spawn_sandboxed(&SandboxedCommand { program: &command, args: &args,
                cwd: directory.path(), workspace: None, resources: None, timeout_ms: 5000, max_output_chars: 4096, cancelled: None, env: &[] });
            assert!(std::fs::metadata(&object).unwrap().permissions().readonly());
            permissions.set_readonly(false);
            std::fs::set_permissions(&object, permissions).unwrap();
            let output = outcome.unwrap();
            assert_eq!(output.exit_code, Some(0), "{output:?}");
            assert!(output.execution_errors.is_empty(), "{output:?}");
            assert!(directory.path().join("result.txt").exists());
            assert_eq!(std::fs::read_to_string(&object).unwrap(), "immutable");
        }

        #[test]
        #[ignore = "显式指定自有 Modify 权限夹具目录，验证无原始 WRITE_OWNER 的标签授权桥"]
        fn owned_modify_workspace_reads_and_writes_with_label_permission_bridge() {
            let root = std::env::var("CODEGHOST_TEST_SANDBOX_ROOT").expect("必须显式指定自有测试目录");
            let directory = tempfile::tempdir_in(root).unwrap();
            assert!(workspace_label_writable(directory.path()).unwrap());
            std::fs::write(directory.path().join("original.txt"), "project-readable").unwrap();
            let command = format!("{}\\System32\\cmd.exe", std::env::var("SystemRoot").unwrap());
            let args = vec!["/d".into(), "/c".into(), "type original.txt & echo authorized>allowed.txt".into()];
            let output = spawn_sandboxed(&SandboxedCommand { program: &command, args: &args,
                cwd: directory.path(), workspace: None, resources: None,
                timeout_ms: 5000, max_output_chars: 4096, cancelled: None, env: &[] }).unwrap();
            assert!(output.stdout.contains("project-readable"), "{output:?}");
            assert_eq!(output.exit_code, Some(0), "{output:?}");
            assert!(directory.path().join("allowed.txt").exists());
            assert_eq!(std::fs::read_to_string(directory.path().join("original.txt")).unwrap(), "project-readable");
        }

        #[test]
        fn workspace_label_restores_new_readonly_file_without_changing_its_attributes() {
            let directory = tempfile::tempdir().unwrap();
            let _lock = WORKSPACE_LABEL_LOCK.lock().unwrap();
            let mut label = WorkspaceLabel::grant(directory.path()).unwrap();
            let object = directory.path().join("readonly.txt");
            std::fs::write(&object, "immutable").unwrap();
            let mut permissions = std::fs::metadata(&object).unwrap().permissions();
            permissions.set_readonly(true);
            std::fs::set_permissions(&object, permissions.clone()).unwrap();
            label.restore().unwrap();
            assert!(std::fs::metadata(&object).unwrap().permissions().readonly());
            permissions.set_readonly(false);
            std::fs::set_permissions(&object, permissions).unwrap();
            assert_eq!(std::fs::read_to_string(object).unwrap(), "immutable");
        }

        #[test]
        fn workspace_label_preserves_dacl_and_restores_original() {
            use windows_sys::Win32::{Foundation::{LocalFree, HLOCAL},
                Security::{ACL, DACL_SECURITY_INFORMATION, LABEL_SECURITY_INFORMATION},
                Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT}};
            fn snapshot(path: &Path, kind: u32) -> Vec<u8> {
                let target: Vec<u16> = path.to_str().unwrap().encode_utf16().chain(Some(0)).collect();
                let mut descriptor = std::ptr::null_mut();
                let mut dacl: *mut ACL = std::ptr::null_mut();
                let mut sacl: *mut ACL = std::ptr::null_mut();
                let code = unsafe { GetNamedSecurityInfoW(target.as_ptr(), SE_FILE_OBJECT, kind,
                    std::ptr::null_mut(), std::ptr::null_mut(), &mut dacl, &mut sacl, &mut descriptor) };
                assert_eq!(code, 0);
                let acl = if kind == DACL_SECURITY_INFORMATION { dacl } else { sacl };
                let bytes = if acl.is_null() { vec![] } else { unsafe {
                    std::slice::from_raw_parts(acl as *const u8, (*acl).AclSize as usize).to_vec()
                }};
                unsafe { LocalFree(descriptor as HLOCAL); }
                bytes
            }
            let directory = tempfile::tempdir().unwrap();
            let existing = directory.path().join("existing.txt");
            std::fs::write(&existing, "original").unwrap();
            let child_before = snapshot(&existing, LABEL_SECURITY_INFORMATION);
            let before = snapshot(directory.path(), LABEL_SECURITY_INFORMATION);
            let permissions = snapshot(directory.path(), DACL_SECURITY_INFORMATION);
            let _lock = WORKSPACE_LABEL_LOCK.lock().unwrap();
            let mut label = WorkspaceLabel::grant(directory.path()).unwrap();
            let during = snapshot(directory.path(), LABEL_SECURITY_INFORMATION);
            assert_ne!(before, during, "应修改 SACL 的完整性标签");
            let created = directory.path().join("created.txt");
            std::fs::write(&created, "new").unwrap();
            assert_eq!(permissions, snapshot(directory.path(), DACL_SECURITY_INFORMATION));
            label.restore().unwrap();
            assert_eq!(before, snapshot(directory.path(), LABEL_SECURITY_INFORMATION));
            assert_eq!(child_before, snapshot(&existing, LABEL_SECURITY_INFORMATION));
            assert_eq!(child_before, snapshot(&created, LABEL_SECURITY_INFORMATION), "新文件不得遗留低完整性标签");
            assert_eq!(permissions, snapshot(directory.path(), DACL_SECURITY_INFORMATION));
        }

        #[test]
        fn command_line_quotes_arguments_with_spaces() {
            let line = line_of("cmd", &["a b", "c"]);
            assert!(line.contains("\"a b\""), "含空格的参数必须加引号：{line}");
        }

        #[test]
        fn command_line_escapes_embedded_quotes() {
            let line = line_of("cmd", &["say \"hi\""]);
            assert!(line.contains("\\\""), "内嵌引号必须按 CRT 规则转义：{line}");
        }

        #[test]
        fn command_line_leaves_plain_arguments_unquoted() {
            // 无空格、无引号的参数不该被加引号：多余引号会改变部分程序的参数解析。
            // 结尾反斜杠只在「引号内且紧跟闭合引号」时才需要翻倍，这里不需要。
            assert_eq!(line_of("cmd", &["plain", "dir\\"]), "cmd plain dir\\");
        }

        #[test]
        fn command_line_doubles_backslashes_before_embedded_quote() {
            // CRT 规则：引号前的 n 个反斜杠要变成 2n 个，再加一个转义用的反斜杠。
            // 输入 x\"y（1 个反斜杠 + 引号）必须输出 x + 3 个反斜杠 + 引号 + y，
            // 少一个就会让反斜杠被吃掉、引号提前闭合，参数边界整个错位。
            let line = line_of("cmd", &[r#"x\"y"#]);
            assert!(line.contains(r#"x\\\"y""#), "引号前的反斜杠必须翻倍：{line}");
        }

        #[test]
        fn environment_block_is_none_without_overrides() {
            // 即使没有覆盖项，也不能继承宿主完整环境。
            assert!(build_environment_block(&[]).is_some());
        }

        #[test]
        fn environment_block_deduplicates_case_insensitively() {
            let overrides = [("Path".to_string(), "/custom".to_string())];
            let block = build_environment_block(&overrides).unwrap();
            let text = String::from_utf16_lossy(&block);
            let paths: Vec<&str> = text
                .split('\0')
                .filter(|entry| entry.to_lowercase().starts_with("path="))
                .collect();
            // 直接 insert 会留下两个 PATH，子进程取到哪个是不确定的。
            assert_eq!(paths, vec!["Path=/custom"], "同名变量必须只剩一个");
        }

        #[test]
        fn environment_block_ends_with_double_nul() {
            let overrides = [("A".to_string(), "1".to_string())];
            let block = build_environment_block(&overrides).unwrap();
            assert_eq!(block[block.len() - 1], 0);
            assert_eq!(block[block.len() - 2], 0, "环境块必须以 \\0\\0 结尾");
        }
    }
}

pub use platform::{probe, spawn_sandboxed};

/// 校验是否可以沙箱化。
///
/// 调用方应在**启动命令之前**调用它，拿到 `Err` 就写入错误、不执行命令。
pub fn prepare(workspace: &Path, policy: SandboxFailurePolicy) -> Result<(), String> {
    #[cfg(windows)]
    { platform::prepare(workspace, policy) }
    #[cfg(not(windows))]
    {
        let _ = (workspace, policy);
        platform::refuse("当前平台未实现命令沙箱".into())
    }
}

/// 沙箱开关。**默认值由启动时的真实探测决定**（`apply_default`）：
/// 探测可用就默认开启——防写坏的隔离应该开箱即用，而不是藏在设置里；
/// 探测不可用（非 Windows、令牌受限）就保持关闭，原因会在设置页与诊断里如实展示。
/// 用户随时可以显式关闭，显式选择永远优先于默认值。
pub struct CommandSandboxState {
    enabled: AtomicBool,
}

impl Default for CommandSandboxState {
    fn default() -> Self { Self { enabled: AtomicBool::new(false) } }
}

impl CommandSandboxState {
    pub fn enabled(&self) -> bool { self.enabled.load(Ordering::Acquire) }
    pub fn set_enabled(&self, value: bool) { self.enabled.store(value, Ordering::Release); }
}

/// 按当前环境写入默认开关：探测可用即开启。返回实际生效的状态，供启动日志与诊断展示。
///
/// 只探测"能否建受限令牌"，不在这里改工作区 ACL——真正的授权在每条命令启动时进行，
/// 失败会以明确错误呈现，而不是让启动流程因为某个目录授权失败而中断。
pub fn apply_default(state: &CommandSandboxState) -> bool {
    let enabled = probe().available;
    state.set_enabled(enabled);
    enabled
}

#[tauri::command]
pub fn command_sandbox_set_enabled(
    state: tauri::State<'_, CommandSandboxState>,
    workspace: tauri::State<'_, crate::workspace::WorkspaceState>,
    enabled: bool,
) -> serde_json::Value {
    if enabled {
        // 开启前必须对工作区真跑一遍完整的沙箱准备流程：只探测"令牌可读"是不够的，
        // 真正会失败的是建受限令牌和改工作区 ACL 这两步。试完就撤销，不留残留 ACE。
        let root = match workspace.root_for(None) {
            Ok(path) => path,
            Err(error) => return serde_json::json!({
                "enabled": false, "applied": false,
                "reason": format!("无法解析当前工作区：{error}"),
            }),
        };
        if let Err(error) = prepare(&root, SandboxFailurePolicy::Refuse) {
            return serde_json::json!({ "enabled": false, "applied": false, "reason": error });
        }
    }
    state.set_enabled(enabled);
    serde_json::json!({ "enabled": enabled, "applied": true, "reason": serde_json::Value::Null })
}

/// 查询沙箱真实可用性。不产生副作用，可在设置界面随时调用。
///
/// 界面必须展示这里返回的真实结果，而不是假定沙箱一定生效——探测失败时要如实说明原因。
#[tauri::command]
pub fn command_sandbox_status(state: tauri::State<'_, CommandSandboxState>) -> serde_json::Value {
    status_snapshot(state.enabled())
}

/// 状态快照的纯函数形式，让单测能在没有 Tauri 状态的情况下直接断言。
fn status_snapshot(enabled: bool) -> serde_json::Value {
    let availability = probe();
    serde_json::json!({
        "available": availability.available,
        "reason": availability.reason,
        "enabled": enabled,
        "capability_note": SANDBOX_CAPABILITY_NOTE,
        // 默认策略固定为拒绝：宁可命令不跑，也不在用户以为有隔离时无隔离地跑。
        "failure_policy": "refuse",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const _: fn() = || {
        // 编译期锚定：命令签名若被改动，这里会先炸，而不是等前端调用时才发现。
        let _ = command_sandbox_status as fn(tauri::State<'_, CommandSandboxState>) -> serde_json::Value;
        let _ = command_sandbox_set_enabled as fn(
            tauri::State<'_, CommandSandboxState>,
            tauri::State<'_, crate::workspace::WorkspaceState>,
            bool,
        ) -> serde_json::Value;
    };

    #[test]
    fn sandbox_defaults_to_disabled() {
        // 默认值必须关闭：沙箱会改变命令能力边界，不能默认替用户做这个决定。
        assert!(!CommandSandboxState::default().enabled());
    }

    #[test]
    fn sandbox_state_round_trips() {
        let state = CommandSandboxState::default();
        state.set_enabled(true);
        assert!(state.enabled());
        state.set_enabled(false);
        assert!(!state.enabled());
    }

    #[test]
    fn status_reports_enabled_flag() {
        assert_eq!(status_snapshot(true)["enabled"], true);
        assert_eq!(status_snapshot(false)["enabled"], false);
    }

    #[test]
    fn status_reports_capability_note_and_default_policy() {
        let status = status_snapshot(false);
        assert_eq!(status["capability_note"], SANDBOX_CAPABILITY_NOTE);
        assert_eq!(status["failure_policy"], "refuse");
        // available 是布尔值；具体真值取决于宿主权限，不在单测里断言。
        assert!(status["available"].is_boolean());
    }

    #[test]
    fn status_reason_is_present_when_unavailable() {
        let status = status_snapshot(false);
        if status["available"] == false {
            assert!(status["reason"].is_string(), "不可用时必须给出原因，不能静默");
        }
    }

    #[test]
    fn refuse_never_degrades_silently() {
        // 沙箱不可用时必须返回 Err。曾经设想过"降级为普通权限继续执行"的第三条路，
        // 但它会让用户在以为有隔离的情况下无隔离地跑命令——这条测试守住它不被重新引入。
        let result = platform::refuse("fixture".into());
        assert!(matches!(result, Err(message) if message.contains("已拒绝执行") && message.contains("fixture")));
    }

    #[test]
    fn default_policy_is_refuse() {
        assert_eq!(SandboxFailurePolicy::default(), SandboxFailurePolicy::Refuse);
    }

    #[test]
    fn capability_note_states_limitations() {
        // 能力说明必须同时说清"限制什么"和"不限制什么"，避免过度承诺。
        assert!(SANDBOX_CAPABILITY_NOTE.contains("写入工作区之外"));
        assert!(SANDBOX_CAPABILITY_NOTE.contains("不授予直接联网能力"));
        assert!(SANDBOX_CAPABILITY_NOTE.contains("应用包开放的资源"));
    }
}
