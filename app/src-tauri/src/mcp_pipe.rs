//! Windows 匿名管道读取期限；不创建后台读线程。
//! 非 Windows 暂沿用阻塞读取，不能据此宣称跨平台超时已验收。
use std::io::{self, Read};
use std::process::ChildStdout;
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant};

pub(crate) struct ResponsePipe {
    inner: ChildStdout,
    deadline: Instant,
    cancel: Arc<AtomicBool>,
}

impl ResponsePipe {
    pub(crate) fn new(inner: ChildStdout) -> Self {
        Self { inner, deadline: Instant::now() + Duration::from_secs(30), cancel: Arc::new(AtomicBool::new(false)) }
    }

    pub(crate) fn set_cancel(&mut self, cancel: Arc<AtomicBool>) { self.cancel = cancel; }
    pub(crate) fn cancel_signal(&self) -> Arc<AtomicBool> { self.cancel.clone() }
    pub(crate) fn cancelled(&self) -> bool { self.cancel.load(Ordering::Acquire) }

    pub(crate) fn begin_response(&mut self, timeout: Duration) {
        self.deadline = Instant::now() + timeout;
    }
}

impl Read for ResponsePipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() { return Ok(0); }
        if self.cancelled() { return Err(io::Error::new(io::ErrorKind::Interrupted, "MCP 调用已取消")); }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::Pipes::PeekNamedPipe;
            loop {
                if self.cancelled() { return Err(io::Error::new(io::ErrorKind::Interrupted, "MCP 调用已取消")); }
                if Instant::now() >= self.deadline {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "MCP 响应超时"));
                }
                let mut available = 0u32;
                let ok = unsafe {
                    PeekNamedPipe(self.inner.as_raw_handle(), std::ptr::null_mut(), 0,
                        std::ptr::null_mut(), &mut available, std::ptr::null_mut())
                };
                if ok == 0 {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() == Some(109) { return Ok(0); }
                    return Err(error);
                }
                if available > 0 {
                    let count = buf.len().min(available as usize);
                    return self.inner.read(&mut buf[..count]);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        #[cfg(not(windows))]
        self.inner.read(buf)
    }
}
