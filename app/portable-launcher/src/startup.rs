use crate::{archive::Progress, cache, embedded, platform, Result};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, TryRecvError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const WINDOW_DELAY: Duration = Duration::from_millis(400);
const POLL_INTERVAL: Duration = Duration::from_millis(16);
const PREPARATION_TIMEOUT: Duration = Duration::from_secs(600);
const PREPARATION_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const CANCELLED: &str = "启动已取消，未启动应用";

#[derive(Clone)]
pub(crate) struct Status {
    pub phase: String,
    pub done: u64,
    pub total: u64,
}

impl Default for Status {
    fn default() -> Self {
        Self {
            phase: "正在检查本地运行文件".into(),
            done: 0,
            total: 0,
        }
    }
}

struct Control {
    cancelled: AtomicBool,
    latest: Mutex<Status>,
    last_progress: Mutex<Instant>,
}

impl Control {
    fn publish(&self, phase: &str, done: u64, total: u64) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(CANCELLED.into());
        }
        let mut status = self.latest.lock().map_err(|_| "启动进度状态不可用")?;
        let same_phase = status.phase == phase;
        let advanced = !same_phase || done > status.done;
        let completed = if same_phase {
            status.done.max(done)
        } else {
            done
        };
        status.phase.clear();
        status.phase.push_str(phase);
        status.done = completed;
        status.total = total;
        if advanced {
            *self
                .last_progress
                .lock()
                .map_err(|_| "启动进度时间不可用")? = Instant::now();
        }
        Ok(())
    }
}

struct CancelOnDrop(Arc<Control>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancelled.store(true, Ordering::Release);
    }
}

pub(crate) struct Frame {
    pub status: Status,
    pub elapsed: Duration,
    pub finished: bool,
}

struct Completion<Value> {
    elapsed: Duration,
    idle: Duration,
    result: Result<Value>,
}

#[cfg(test)]
pub(crate) fn wait<Value: Send + 'static>(
    work: impl FnOnce(&mut Progress<'_>) -> Result<Value> + Send + 'static,
    observe: &mut impl FnMut(&Frame) -> Result<()>,
    timeout: Duration,
) -> Result<Value> {
    wait_with_limits(work, observe, timeout, timeout)
}

pub(crate) fn wait_with_limits<Value: Send + 'static>(
    work: impl FnOnce(&mut Progress<'_>) -> Result<Value> + Send + 'static,
    observe: &mut impl FnMut(&Frame) -> Result<()>,
    idle_timeout: Duration,
    timeout: Duration,
) -> Result<Value> {
    let control = Arc::new(Control {
        cancelled: AtomicBool::new(false),
        latest: Mutex::new(Status::default()),
        last_progress: Mutex::new(Instant::now()),
    });
    let _cancel = CancelOnDrop(Arc::clone(&control));
    let (sender, receiver) = mpsc::sync_channel(1);
    let worker = Arc::clone(&control);
    let started = Instant::now();
    thread::Builder::new()
        .name("codeghost-portable-prepare".into())
        .spawn(move || {
            let result = work(&mut |phase, done, total| worker.publish(phase, done, total));
            let _ = sender.send(Completion {
                elapsed: started.elapsed(),
                idle: worker
                    .last_progress
                    .lock()
                    .map(|instant| instant.elapsed())
                    .unwrap_or(timeout),
                result,
            });
        })
        .map_err(|_| "无法启动本地运行文件检查任务")?;
    loop {
        let elapsed = started.elapsed();
        let result = match receiver.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => {
                return Err("本地运行文件检查任务异常退出，未启动应用".into())
            }
        };
        let status = control
            .latest
            .lock()
            .map_err(|_| "启动进度状态不可用")?
            .clone();
        let idle = control
            .last_progress
            .lock()
            .map_err(|_| "启动进度时间不可用")?
            .elapsed();
        let expired = result
            .as_ref()
            .map_or(elapsed >= timeout || idle >= idle_timeout, |completion| {
                completion.elapsed >= timeout || completion.idle >= idle_timeout
            });
        observe(&Frame {
            status: status.clone(),
            elapsed,
            finished: result.is_some() || expired,
        })?;
        if expired {
            let progress = if status.total == 0 {
                String::new()
            } else {
                format!(" · {}%", status.done.saturating_mul(100) / status.total)
            };
            let (reason, limit) = if elapsed >= timeout {
                ("检查或准备超过", timeout)
            } else {
                ("检查或准备长时间无进展，已超过", idle_timeout)
            };
            return Err(format!(
                "本地运行文件{}{}秒，未启动应用。当前阶段：{}{}。请重试；若再次出现，请保留此提示用于排查",
                reason, limit.as_secs(), status.phase, progress
            ));
        }
        if let Some(completion) = result {
            return completion.result;
        }
        thread::sleep(POLL_INTERVAL);
    }
}

struct StartupView {
    visible: bool,
    window: Option<platform::ProgressWindow>,
}

impl StartupView {
    fn update(&mut self, frame: &Frame) -> Result<()> {
        if self.window.is_none() && self.visible && !frame.finished && frame.elapsed >= WINDOW_DELAY
        {
            self.window = Some(platform::ProgressWindow::new(true)?);
        }
        if let Some(window) = &mut self.window {
            window.update(&frame.status.phase, frame.status.done, frame.status.total)?;
        }
        Ok(())
    }
}

pub fn prepare(visible: bool) -> Result<cache::Prepared> {
    let mut view = StartupView {
        visible,
        window: None,
    };
    wait_with_limits(
        |progress| {
            let payload = embedded()?;
            progress("正在检查本地运行文件", 0, 0)?;
            cache::prepare(&payload, platform::cache_directory()?, progress)
        },
        &mut |frame| view.update(frame),
        PREPARATION_IDLE_TIMEOUT,
        PREPARATION_TIMEOUT,
    )
}

pub fn offer_retry(
    error: &str,
    visible: bool,
    prompt: impl FnOnce(&str) -> bool,
    restart: impl FnOnce() -> Result<()>,
) -> Result<()> {
    if visible && !error.contains("已取消") && prompt(error) {
        restart()?;
    }
    Ok(())
}

pub fn restart() -> Result<()> {
    spawn_retry(&mut std::process::Command::new(
        std::env::current_exe().map_err(|_| "无法定位启动器，请重新打开 CodeGhost")?,
    ))
}

fn spawn_retry(command: &mut std::process::Command) -> Result<()> {
    command
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法重新启动 CodeGhost，请关闭提示后重新打开免安装包".into())
}

#[cfg(test)]
#[path = "startup_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "startup_recovery_tests.rs"]
mod recovery_tests;
