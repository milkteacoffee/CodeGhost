//! Node fallback request delivery. Payload stays out of argv and stdin errors are not ignored.
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, atomic::{AtomicBool, Ordering}};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

// Includes the trailing LF. Keep in sync with scripts/headless-request.mjs.
pub(crate) const MAX_HEADLESS_REQUEST_BYTES: usize = 1024 * 1024;
pub(crate) const REQUEST_DELIVERY_TIMEOUT: Duration = Duration::from_secs(10);
const FAILED_DELIVERY_CLEANUP: Duration = Duration::from_secs(2);
const POLL: Duration = Duration::from_millis(5);

fn write_payload<W: Write>(input: &mut W, bytes: &[u8], stopped: &AtomicBool, deadline: Instant) -> std::io::Result<()> {
    let check = || if stopped.load(Ordering::Acquire) || Instant::now() >= deadline {
        Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "请求发送已超时或中止"))
    } else { Ok(()) };
    let mut offset = 0;
    while offset < bytes.len() {
        check()?;
        let result = input.write(&bytes[offset..bytes.len().min(offset + 16 * 1024)]);
        // A late successful WriteFile cannot become a successful request or trigger another write.
        check()?;
        match result {
            Ok(0) => return Err(std::io::Error::new(std::io::ErrorKind::WriteZero, "请求输入管道已关闭")),
            Ok(count) => offset += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

struct RequestWriter {
    thread: Option<JoinHandle<()>>,
    result: mpsc::Receiver<std::io::Result<()>>,
    release: Option<mpsc::Sender<()>>,
    stopped: Arc<AtomicBool>,
    #[cfg(windows)]
    pipe: usize,
}
impl RequestWriter {
    fn start(child: &mut Child, payload: &str, deadline: Instant) -> std::io::Result<Self> {
        let mut input = child.stdin.take().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "请求输入管道不可用"))?;
        #[cfg(windows)]
        let pipe = { use std::os::windows::io::AsRawHandle; input.as_raw_handle() as usize };
        let mut bytes = payload.as_bytes().to_vec(); bytes.push(b'\n');
        let stopped = Arc::new(AtomicBool::new(false));
        let worker_stopped = stopped.clone();
        let (sender, result) = mpsc::channel();
        let (release, released) = mpsc::channel();
        let thread = std::thread::Builder::new().name("cli-request-writer".into()).spawn(move || {
            let written = std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
                write_payload(&mut input, &bytes, &worker_stopped, deadline)))
                .unwrap_or_else(|_| Err(std::io::Error::other("请求写线程执行异常")));
            if sender.send(written).is_ok() {
                // Keep the original pipe handle alive until the parent stops cancelling I/O.
                // This prevents handle-reuse races; input is then dropped to send EOF.
                let _ = released.recv();
            }
            drop(input);
        })?;
        Ok(Self { thread: Some(thread), result, release: Some(release), stopped,
            #[cfg(windows)] pipe })
    }
    fn release_pipe(&mut self) { if let Some(sender) = self.release.take() { let _ = sender.send(()); } }
    fn finished(&mut self) -> bool {
        if self.thread.as_ref().is_some_and(|thread| thread.is_finished()) {
            if let Some(thread) = self.thread.take() { let _ = thread.join(); }
        }
        self.thread.is_none()
    }
    fn cancel_io(&self) {
        #[cfg(windows)]
        if self.release.is_some() {
            use std::os::windows::io::AsRawHandle;
            // std child pipes may use overlapped I/O; request both kinds of cancellation.
            // Calls repeat during cleanup to cover check-to-WriteFile races.
            #[link(name = "kernel32")]
            extern "system" {
                fn CancelSynchronousIo(thread: *mut std::ffi::c_void) -> i32;
                fn CancelIoEx(file: *mut std::ffi::c_void, overlapped: *const std::ffi::c_void) -> i32;
            }
            if let Some(thread) = &self.thread {
                unsafe { CancelSynchronousIo(thread.as_raw_handle()); CancelIoEx(self.pipe as _, std::ptr::null()); }
            }
        }
    }
    fn deliver(&mut self, deadline: Instant) -> std::io::Result<()> {
        let result = self.result.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "请求发送超过10秒期限"))?;
        // Acceptance itself must occur before the same deadline, including EOF/thread closure.
        self.release_pipe();
        result?;
        while !self.finished() {
            if Instant::now() >= deadline { return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "请求写线程未及时收尾")); }
            std::thread::sleep(POLL.min(deadline.saturating_duration_since(Instant::now())));
        }
        if Instant::now() >= deadline { return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "请求发送迟于期限")); }
        Ok(())
    }
}

#[derive(Debug)]
struct Cleanup { child_exited: bool, writer_finished: bool }
fn cleanup_failed_delivery(child: &mut Child, mut writer: Option<&mut RequestWriter>) -> Cleanup {
    if let Some(writer) = writer.as_mut() { writer.stopped.store(true, Ordering::Release); writer.cancel_io(); }
    let mut child_exited = matches!(child.try_wait(), Ok(Some(_)));
    if !child_exited { let _ = child.kill(); }
    let deadline = Instant::now() + FAILED_DELIVERY_CLEANUP;
    loop {
        let writer_finished = match writer.as_mut() {
            Some(writer) => {
                writer.cancel_io();
                match writer.result.try_recv() {
                    Ok(_) | Err(mpsc::TryRecvError::Disconnected) => writer.release_pipe(),
                    Err(mpsc::TryRecvError::Empty) => {},
                }
                writer.finished()
            },
            None => true,
        };
        if !child_exited { child_exited = matches!(child.try_wait(), Ok(Some(_))); }
        if (child_exited && writer_finished) || Instant::now() >= deadline {
            return Cleanup { child_exited, writer_finished };
        }
        std::thread::sleep(POLL.min(deadline.saturating_duration_since(Instant::now())));
    }
}

#[cfg(test)]
fn write_request(child: &mut Child, payload: &str) -> std::io::Result<()> {
    let mut input = child.stdin.take().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "请求输入管道不可用"))?;
    input.write_all(payload.as_bytes())?; input.write_all(b"\n")
}
#[cfg(test)]
fn stop_failed_delivery(child: &mut Child) -> Result<(), String> {
    let result = cleanup_failed_delivery(child, None);
    if result.child_exited { Ok(()) } else { Err("直接进程停止未确认".into()) }
}

fn cleanup_exit_code(cleanup: &Cleanup) -> i32 {
    if cleanup.child_exited && cleanup.writer_finished { return 2; }
    eprintln!("2秒内停止收尾未确认：直接进程退出={}，写线程退出={}", cleanup.child_exited, cleanup.writer_finished);
    6
}

pub(crate) fn dispatch_node_request(command: &mut Command, payload: &str) -> i32 {
    dispatch_with_timeout(command, payload, REQUEST_DELIVERY_TIMEOUT)
}
fn dispatch_with_timeout(command: &mut Command, payload: &str, timeout: Duration) -> i32 {
    // Private host-only test hook may shorten the fixed production bound, never extend it.
    assert!(timeout > Duration::ZERO && timeout <= REQUEST_DELIVERY_TIMEOUT);
    if payload.len().checked_add(1).map_or(true, |size| size > MAX_HEADLESS_REQUEST_BYTES) {
        eprintln!("headless 请求超过 1 MiB 传输上限（含换行），未启动 Node"); return 2;
    }
    let deadline = Instant::now() + timeout;
    let mut child = match command.stdin(Stdio::piped()).stdout(Stdio::inherit()).stderr(Stdio::inherit()).spawn() {
        Ok(child) => child,
        Err(_) => { eprintln!("无法启动 headless 启动器，请检查 Node 与启动器路径"); return 2; }
    };
    let mut writer = match RequestWriter::start(&mut child, payload, deadline) {
        Ok(writer) => writer,
        Err(_) => {
            eprintln!("无法建立 headless 请求发送线程，任务传输失败");
            return if cleanup_failed_delivery(&mut child, None).child_exited { 2 } else { 6 };
        }
    };
    if let Err(error) = writer.deliver(deadline) {
        // No payload or argv in diagnostics: a task can contain private context.
        eprintln!("{}", if error.kind() == std::io::ErrorKind::TimedOut { "headless 请求发送超时，任务传输失败" }
            else { "无法完整传入 headless 请求，任务传输失败" });
        let cleanup = cleanup_failed_delivery(&mut child, Some(&mut writer));
        #[cfg(test)] println!("EVIDENCE cleanup pid={} child_exited={} writer_finished={}", child.id(), cleanup.child_exited, cleanup.writer_finished);
        return cleanup_exit_code(&cleanup);
    }
    // Execution/model time is not constrained by the request-send deadline.
    match child.wait() {
        Ok(status) => status.code().unwrap_or(2),
        Err(_) => { eprintln!("等待 headless 进程失败，无法确认任务终态"); 6 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{BufRead, BufReader};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    fn node() -> PathBuf {
        std::env::var_os("CODEGHOST_TEST_NODE").map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" }))
    }
    fn fixture(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("codeghost-transport-{label}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir_all(&root).unwrap();
        root // Retained evidence; no workspace cleanup.
    }
    #[test]
    fn long_unicode_request_uses_stdin_only_and_preserves_exit_code() {
        let root = fixture("unicode");
        let script = root.join("receiver.mjs");
        fs::write(&script, r#"import fs from 'node:fs';
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
fs.writeFileSync('received.bin',Buffer.concat(chunks));
fs.writeFileSync('arguments.json',JSON.stringify(process.argv.slice(2)));process.exitCode=6;"#).unwrap();
        let payload = format!("{{\"prompt\":\"{}\",\"workspace\":\"D:/fixture\"}}", "中文😀".repeat(40000));
        assert!(payload.encode_utf16().count() > 32767);
        let mut command = Command::new(node());
        command.arg(&script).current_dir(&root);
        assert_eq!(dispatch_node_request(&mut command, &payload), 6);
        assert_eq!(fs::read(root.join("received.bin")).unwrap(), format!("{payload}\n").as_bytes());
        assert_eq!(fs::read_to_string(root.join("arguments.json")).unwrap(), "[]");
        println!("EVIDENCE long unicode {} bytes, payload argv absent; retained {}", payload.len() + 1, root.display());
    }
    #[test]
    fn over_limit_is_rejected_before_spawn() {
        let root = fixture("limit");
        let script = root.join("marker.mjs");
        fs::write(&script, "import fs from 'node:fs'; fs.writeFileSync('spawned','unexpected');").unwrap();
        let mut command = Command::new(node()); command.arg(script).current_dir(&root);
        assert_eq!(dispatch_node_request(&mut command, &"x".repeat(MAX_HEADLESS_REQUEST_BYTES)), 2);
        assert!(!root.join("spawned").exists());
    }
    #[test]
    fn exact_limit_including_lf_is_transmitted() {
        let root = fixture("exact");
        let script = root.join("receiver.mjs");
        fs::write(&script, "import fs from 'node:fs';let size=0;for await(const c of process.stdin)size+=c.length;fs.writeFileSync('size',String(size));").unwrap();
        let mut command = Command::new(node()); command.arg(script).current_dir(&root);
        assert_eq!(dispatch_node_request(&mut command, &"x".repeat(MAX_HEADLESS_REQUEST_BYTES - 1)), 0);
        assert_eq!(fs::read_to_string(root.join("size")).unwrap(), MAX_HEADLESS_REQUEST_BYTES.to_string());
    }
    #[test]
    fn broken_stdin_is_reported_and_same_direct_child_is_reaped() {
        let mut child = Command::new(node()).args(["-e", "console.log('ready');process.exit(0);"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
        let pid = child.id();
        let mut ready = String::new(); BufReader::new(child.stdout.take().unwrap()).read_line(&mut ready).unwrap();
        assert_eq!(ready.trim(), "ready");
        // Windows Node/libuv can retain another handle after stdin.destroy/closeSync(0).
        // Actual receiver exit deterministically closes all its input handles.
        assert!(child.wait().unwrap().success());
        let failed = write_request(&mut child, &"x".repeat(MAX_HEADLESS_REQUEST_BYTES - 1));
        let stopped = stop_failed_delivery(&mut child);
        assert!(failed.is_err(), "closed receiver must not report delivered");
        assert!(stopped.is_ok());
        assert!(child.try_wait().unwrap().is_some());
        println!("EVIDENCE exited receiver stdin broken: same direct pid {pid} reaped; active-child termination covered separately; no descendant-tree claim");
    }
    #[test]
    fn dispatcher_rejects_early_receiver_exit_instead_of_returning_its_success() {
        let root = fixture("early-exit");
        let script = root.join("receiver.mjs");
        fs::write(&script, "import fs from 'node:fs';fs.writeFileSync('pid',String(process.pid));process.exit(0);").unwrap();
        let mut command = Command::new(node()); command.arg(script).current_dir(&root);
        assert_eq!(dispatch_node_request(&mut command, &"x".repeat(MAX_HEADLESS_REQUEST_BYTES - 1)), 2);
        assert!(root.join("pid").exists(), "real receiver did start before delivery failed");
        println!("EVIDENCE dispatcher returns2 after receiver exit0; incomplete request not successful; retained {}", root.display());
    }
    #[test]
    fn production_ten_second_deadline_bounds_actual_nonreading_receiver() {
        let root = fixture("nonreading-default");
        let script = root.join("receiver.mjs");
        fs::write(&script, "import fs from 'node:fs';fs.writeFileSync('pid',String(process.pid));setInterval(()=>{},1000);").unwrap();
        let mut command = Command::new(node()); command.arg(script).current_dir(&root);
        let started = Instant::now();
        assert_eq!(dispatch_node_request(&mut command, &"x".repeat(MAX_HEADLESS_REQUEST_BYTES - 1)), 2);
        let elapsed = started.elapsed();
        assert!(root.join("pid").exists());
        assert!(elapsed >= Duration::from_millis(9800) && elapsed < Duration::from_secs(13), "{elapsed:?}");
        println!("EVIDENCE production nonreader {}ms; fixed10s+max2s; child and writer cleanup confirmed; retained {}", elapsed.as_millis(), root.display());
    }
    #[test]
    fn prewarmed_blocked_write_cancels_and_actual_writer_and_child_finish() {
        let mut child = Command::new(node()).args(["-e", "console.log('ready');setInterval(()=>{},1000);"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
        let mut ready = String::new(); BufReader::new(child.stdout.take().unwrap()).read_line(&mut ready).unwrap();
        assert_eq!(ready.trim(), "ready");
        let started = Instant::now(); let deadline = started + Duration::from_millis(150);
        let mut writer = RequestWriter::start(&mut child, &"x".repeat(MAX_HEADLESS_REQUEST_BYTES - 1), deadline).unwrap();
        assert!(writer.deliver(deadline).is_err());
        let cleanup = cleanup_failed_delivery(&mut child, Some(&mut writer));
        assert!(cleanup.child_exited && cleanup.writer_finished, "{cleanup:?}");
        assert!(writer.finished());
        assert!(started.elapsed() < Duration::from_secs(3));
        println!("EVIDENCE prewarmed nonreader {}ms; same child {} and actual write thread both finished", started.elapsed().as_millis(), child.id());
    }
    #[test]
    fn delayed_reader_within_deadline_preserves_bytes_and_execution_exit() {
        let root = fixture("delayed-reader");
        let script = root.join("receiver.mjs");
        fs::write(&script, "import fs from 'node:fs';await new Promise(r=>setTimeout(r,100));const chunks=[];for await(const c of process.stdin)chunks.push(c);fs.writeFileSync('received.bin',Buffer.concat(chunks));process.exitCode=5;").unwrap();
        let mut command = Command::new(node()); command.arg(script).current_dir(&root);
        let payload = "中文😀".repeat(40000);
        assert_eq!(dispatch_with_timeout(&mut command, &payload, Duration::from_secs(3)), 5);
        assert_eq!(fs::read(root.join("received.bin")).unwrap(), format!("{payload}\n").as_bytes());
    }
    #[test]
    fn delivery_deadline_does_not_truncate_execution_after_eof() {
        let root = fixture("execution-after-send");
        let script = root.join("receiver.mjs");
        fs::write(&script, "for await(const c of process.stdin){};await new Promise(r=>setTimeout(r,1200));process.exitCode=5;").unwrap();
        let mut command=Command::new(node());command.arg(script).current_dir(root);
        let started=Instant::now();
        assert_eq!(dispatch_with_timeout(&mut command,"{}",Duration::from_secs(1)),5);
        assert!(started.elapsed()>Duration::from_secs(1), "task execution continues beyond send budget");
    }
    #[test]
    fn late_successful_system_write_cannot_continue_or_report_delivery() {
        struct LateWrite { calls: usize }
        impl Write for LateWrite {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> { self.calls += 1; std::thread::sleep(Duration::from_millis(40)); Ok(bytes.len()) }
            fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
        }
        let mut writer = LateWrite { calls: 0 };
        let stopped = AtomicBool::new(false);
        let error = write_payload(&mut writer, &[1; 40000], &stopped, Instant::now() + Duration::from_millis(10)).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert_eq!(writer.calls, 1, "late completion cannot write more chunks or LF");
        stopped.store(true, Ordering::Release);
        assert!(write_payload(&mut writer, b"late", &stopped, Instant::now()+Duration::from_secs(1)).is_err());
        assert_eq!(writer.calls, 1, "cancelled writer starts no new IO");
    }
    #[test]
    fn unconfirmed_writer_is_not_disguised_as_confirmed_child_cleanup() {
        let mut child = Command::new(node()).args(["-e", "setInterval(()=>{},1000)"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let (result_tx, result) = mpsc::channel();
        let (finish_tx, finish_rx) = mpsc::channel();
        // Explicit stalled worker fixture, not an OS-pipe cancellation proof.
        let thread = std::thread::spawn(move || { let _ = finish_rx.recv(); let _ = result_tx.send(Ok(())); });
        let mut writer = RequestWriter { thread: Some(thread), result, release: None, stopped: Arc::new(AtomicBool::new(false)),
            #[cfg(windows)] pipe: 0 };
        let started = Instant::now();
        let cleanup = cleanup_failed_delivery(&mut child, Some(&mut writer));
        assert!(cleanup.child_exited && !cleanup.writer_finished, "{cleanup:?}");
        assert_eq!(cleanup_exit_code(&cleanup), 6);
        assert!(started.elapsed() >= FAILED_DELIVERY_CLEANUP && started.elapsed()<Duration::from_secs(3));
        finish_tx.send(()).unwrap();
        if let Some(thread)=writer.thread.take() { thread.join().unwrap(); }
        println!("EVIDENCE explicitly stalled worker: child exited but writer unconfirmed => exit6 within max2s; fixture then released");
    }
    #[test]
    fn host_test_budget_cannot_extend_production_deadline() {
        assert_eq!(REQUEST_DELIVERY_TIMEOUT, Duration::from_secs(10));
        let mut command=Command::new("not-started");
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
            dispatch_with_timeout(&mut command, "{}", Duration::from_secs(11)))).is_err());
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
            dispatch_with_timeout(&mut command, "{}", Duration::ZERO))).is_err());
    }
    #[test]
    fn missing_input_pipe_and_spawn_failure_are_explicit() {
        let mut child = Command::new(node()).args(["-e", "setInterval(()=>{},1000)"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let pid = child.id();
        assert!(write_request(&mut child, "{}").is_err());
        assert!(stop_failed_delivery(&mut child).is_ok());
        assert!(child.try_wait().unwrap().is_some());
        println!("EVIDENCE live direct pid {pid} terminated and reaped after missing input pipe; no descendant-tree claim");
        let mut command = Command::new(fixture("missing").join("not-a-node.exe"));
        assert_eq!(dispatch_node_request(&mut command, "{}"), 2);
    }
}
