//! MCP stdin 有界写入。Windows 用可回收的看守线程取消当前同步管道 I/O。
//! 非 Windows 尚不支持打断已进入系统调用的写入。
use std::io::Write;
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant};

pub(crate) fn write_request(
    writer: &mut std::process::ChildStdin, bytes: &[u8], timeout: Duration, cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    if bytes.len() > crate::mcp_frame::MAX_FRAME_BYTES {
        return Err("MCP 请求超过 4 MiB 上限，未发送".into());
    }
    write_bounded(writer, bytes, timeout, cancel, "MCP")
}

/// 调用方负责协议编码和帧上限；Windows 可取消已阻塞的系统写入。
pub(crate) fn write_bounded(
    writer: &mut std::process::ChildStdin, bytes: &[u8], timeout: Duration,
    cancel: Arc<AtomicBool>, protocol: &str,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    let check = || {
        if cancel.load(Ordering::Acquire) { Err(format!("{protocol} 调用已取消")) }
        else if Instant::now() >= deadline { Err(format!("{protocol} 请求写入超时")) }
        else { Ok(()) }
    };
    check()?;
    #[cfg(windows)]
    let _watchdog = {
        use std::os::windows::io::AsRawHandle;
        Watchdog::start(deadline, cancel.clone(), writer.as_raw_handle() as usize)
            .map_err(|error| error.replace("MCP", protocol))?
    };
    let mut remaining = bytes;
    while !remaining.is_empty() {
        check()?;
        let result = writer.write(remaining);
        check()?;
        match result {
            Ok(0) => return Err(format!("{protocol} 请求写入中断，连接不可继续使用")),
            Ok(count) => remaining = &remaining[count..],
            Err(_) => return Err(format!("{protocol} 请求写入失败，连接不可继续使用")),
        }
    }
    let flushed = writer.flush();
    check()?;
    flushed.map_err(|_| format!("{protocol} 请求刷新失败"))
}

#[cfg(windows)]
struct Watchdog {
    done: std::sync::mpsc::Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(windows)]
impl Watchdog {
    fn start(deadline: Instant, cancel: Arc<AtomicBool>, pipe: usize) -> Result<Self, String> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::{IO::{CancelSynchronousIo, CancelIoEx}, Threading::{OpenThread, GetCurrentThreadId, THREAD_TERMINATE}};
        let raw = unsafe { OpenThread(THREAD_TERMINATE, 0, GetCurrentThreadId()) };
        if raw.is_null() { return Err("无法建立 MCP 写入超时保护，未发送请求".into()); }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let (done, receiver) = std::sync::mpsc::channel();
        let thread = std::thread::Builder::new().name("mcp-write-deadline".into()).spawn(move || {
            loop {
                match receiver.recv_timeout(Duration::from_millis(5)) {
                    Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {},
                }
                if cancel.load(Ordering::Acquire) || Instant::now() >= deadline {
                    // 重复取消可覆盖「检查完成但尚未进入 WriteFile」的竞争窗口。
                    // std::process 的管道写入也可能以 overlapped I/O 实现。
                    // writer 在本函数返回前保持借用，且 Drop 会 join，此句柄不会提前关闭。
                    unsafe {
                        CancelIoEx(pipe as _, std::ptr::null());
                        CancelSynchronousIo(handle.as_raw_handle());
                    }
                }
            }
        }).map_err(|_| "无法启动 MCP 写入超时保护，未发送请求".to_string())?;
        Ok(Self { done, thread: Some(thread) })
    }
}

#[cfg(windows)]
impl Drop for Watchdog {
    fn drop(&mut self) {
        let _ = self.done.send(());
        if let Some(thread) = self.thread.take() { let _ = thread.join(); }
    }
}
