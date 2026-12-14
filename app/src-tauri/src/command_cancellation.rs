use std::collections::HashMap;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex};
use std::time::{Duration, Instant};
use std::task::{Poll, Waker};

const MAX_EARLY_CANCELLATIONS: usize = 256;
const EARLY_CANCELLATION_TTL: Duration = Duration::from_secs(600);

struct Entry {
    cancelled: Arc<AtomicBool>,
    started: bool,
    created: Instant,
    waker: Arc<Mutex<Option<Waker>>>,
}

#[derive(Clone, Default)]
pub struct CommandState(Arc<Mutex<HashMap<String, Entry>>>);

pub struct CommandTicket {
    state: CommandState,
    id: Option<String>,
    pub cancelled: Arc<AtomicBool>,
    waker: Arc<Mutex<Option<Waker>>>,
}

impl CommandTicket {
    pub async fn run<F: std::future::Future>(&self, future: F) -> Result<F::Output, String> {
        let mut future = std::pin::pin!(future);
        std::future::poll_fn(|cx| {
            if let Ok(mut waker) = self.waker.lock() { *waker = Some(cx.waker().clone()); }
            if self.cancelled.load(Ordering::Acquire) { return Poll::Ready(Err("Request cancelled".into())); }
            future.as_mut().poll(cx).map(Ok)
        }).await
    }
}

impl Drop for CommandTicket {
    fn drop(&mut self) {
        if let Some(id) = &self.id {
            if let Ok(mut entries) = self.state.0.lock() { entries.remove(id); }
        }
    }
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return Err("Invalid command ID".into());
    }
    Ok(())
}

impl CommandState {
    /// 运行宿主结束时取消其全部命令；每个宿主必须持有独立的 CommandState。
    pub(crate) fn cancel_all(&self) -> Result<(), String> {
        let entries = self.0.lock().map_err(|_| "Command state unavailable")?;
        for entry in entries.values() {
            entry.cancelled.store(true, Ordering::Release);
            if let Ok(mut waker) = entry.waker.lock() {
                if let Some(waker) = waker.take() { waker.wake(); }
            }
        }
        Ok(())
    }
    pub fn register(&self, id: Option<String>) -> Result<CommandTicket, String> {
        let mut cancelled = Arc::new(AtomicBool::new(false));
        let mut waker = Arc::new(Mutex::new(None));
        if let Some(id) = &id {
            validate_id(id)?;
            let mut entries = self.0.lock().map_err(|_| "Command state unavailable")?;
            if let Some(entry) = entries.get_mut(id) {
                if entry.started { return Err("Command ID already running".into()); }
                entry.started = true;
                cancelled = Arc::clone(&entry.cancelled);
                waker = Arc::clone(&entry.waker);
            } else {
                entries.insert(id.clone(), Entry { cancelled: Arc::clone(&cancelled), waker: Arc::clone(&waker), started: true, created: Instant::now() });
            }
        }
        Ok(CommandTicket { state: self.clone(), id, cancelled, waker })
    }

    pub fn cancel(&self, id: &str) -> Result<(), String> {
        validate_id(id)?;
        let mut entries = self.0.lock().map_err(|_| "Command state unavailable")?;
        if let Some(entry) = entries.get(id) {
            entry.cancelled.store(true, Ordering::Release);
            if let Ok(mut waker) = entry.waker.lock() { if let Some(waker) = waker.take() { waker.wake(); } }
            return Ok(());
        }
        // IPC may deliver cancellation before the execution future is polled.
        // Keep a bounded tombstone; late cancellation must not affect another ID.
        entries.retain(|_, entry| entry.started || entry.created.elapsed() < EARLY_CANCELLATION_TTL);
        if entries.values().filter(|entry| !entry.started).count() >= MAX_EARLY_CANCELLATIONS {
            return Err("Too many pending command cancellations".into());
        }
        entries.insert(id.to_string(), Entry { cancelled: Arc::new(AtomicBool::new(true)), waker: Arc::new(Mutex::new(None)), started: false, created: Instant::now() });
        Ok(())
    }
}

#[tauri::command]
pub fn cancel_command(state: tauri::State<'_, CommandState>, command_id: String) -> Result<(), String> {
    state.cancel(&command_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_wakes_and_drops_pending_request() {
        let state = CommandState::default();
        let ticket = state.register(Some("pending-network".into())).unwrap();
        let stop = state.clone();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            stop.cancel("pending-network").unwrap();
        });
        let started = Instant::now();
        let result = tauri::async_runtime::block_on(ticket.run(std::future::pending::<()>()));
        thread.join().unwrap();
        assert!(result.is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn cancellation_before_registration_is_preserved() {
        let state = CommandState::default();
        state.cancel("early").unwrap();
        let ticket = state.register(Some("early".into())).unwrap();
        assert!(ticket.cancelled.load(Ordering::Acquire));
        drop(ticket);
        assert!(state.0.lock().unwrap().is_empty());
    }

    #[test]
    fn cancellation_is_isolated_and_duplicate_ids_are_rejected() {
        let state = CommandState::default();
        let first = state.register(Some("first".into())).unwrap();
        let second = state.register(Some("second".into())).unwrap();
        assert!(state.register(Some("first".into())).is_err());
        state.cancel("first").unwrap();
        state.cancel("first").unwrap();
        assert!(first.cancelled.load(Ordering::Acquire));
        assert!(!second.cancelled.load(Ordering::Acquire));
        drop(first);
        state.cancel("first").unwrap();
        assert!(!second.cancelled.load(Ordering::Acquire));
    }

    #[test]
    fn late_cancellation_storage_is_bounded_without_evicting_active_commands() {
        let state = CommandState::default();
        let running = state.register(Some("active".into())).unwrap();
        for index in 0..MAX_EARLY_CANCELLATIONS { state.cancel(&format!("late-{index}")).unwrap(); }
        assert!(state.cancel("overflow").is_err());
        state.cancel("active").unwrap();
        assert!(running.cancelled.load(Ordering::Acquire));
        state.0.lock().unwrap().get_mut("late-0").unwrap().created = Instant::now() - EARLY_CANCELLATION_TTL;
        state.cancel("next").unwrap();
        assert_eq!(state.0.lock().unwrap().len(), MAX_EARLY_CANCELLATIONS + 1);
    }
}
