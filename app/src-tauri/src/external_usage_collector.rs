//! 单次CLI运行的后台计数落盘。stdout读取线程只做有界解析，存储失败不杀死CLI。
use crate::{external_usage::{Observation, Stream}, external_usage_store, persistent_kv::PersistentKvStore};
use std::{path::Path, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}, mpsc::{sync_channel, SyncSender}}, time::{Duration, Instant}};

pub struct Collector { stream: Mutex<Stream>, wake: SyncSender<()>, ended: AtomicBool, persisted: AtomicBool }
impl Collector {
    pub fn new(data: &Path, stream: Stream) -> Result<Arc<Self>, String> {
        let (wake, events) = sync_channel(1);
        let collector = Arc::new(Self { stream: Mutex::new(stream), wake, ended: AtomicBool::new(false), persisted: AtomicBool::new(false) });
        let worker = collector.clone(); let root = data.to_path_buf();
        std::thread::Builder::new().name("codeghost-cli-usage".into()).spawn(move || {
            let Ok(store) = PersistentKvStore::from_app_data(&root) else { return; };
            let mut saved = None; let started = Instant::now();
            loop {
                let _ = events.recv_timeout(Duration::from_secs(1));
                let Ok(value) = worker.stream.lock().map(|stream| stream.observation.clone()) else { return; };
                if saved.as_ref() != Some(&value) {
                    match external_usage_store::save(&store, &value) {
                        Ok(()) => { saved = Some(value.clone()); if let Ok(stream) = worker.stream.lock() {
                            worker.persisted.store(stream.observation == value, Ordering::Release);
                        } },
                        Err(_) => worker.persisted.store(false, Ordering::Release),
                    }
                }
                if value.exit_observed && worker.ended.load(Ordering::Acquire) || started.elapsed() > Duration::from_secs(660) { return; }
                // 高频输出也最多每秒持久化一次，读取线程不等待磁盘。
                std::thread::sleep(Duration::from_millis(1000));
            }
        }).map_err(|_| "CLI观察线程不可用，未启动任务")?;
        Ok(collector)
    }
    pub fn capture(&self, bytes: &[u8], eof: bool, clean: bool) {
        if let Ok(mut stream) = self.stream.lock() {
            let changed = if eof { stream.eof(clean); self.ended.store(true, Ordering::Release); true } else { stream.push(bytes) };
            if changed { self.persisted.store(false, Ordering::Release); let _ = self.wake.try_send(()); }
        }
    }
    pub fn exited(&self, code: Option<i32>) {
        if let Ok(mut stream) = self.stream.lock() { if !stream.observation.exit_observed {
            stream.exited(code); self.persisted.store(false, Ordering::Release); let _ = self.wake.try_send(());
        } }
    }
    pub fn snapshot(&self) -> Option<Observation> { self.stream.lock().ok().map(|stream| stream.observation.clone()) }
    pub fn persisted(&self) -> bool { self.persisted.load(Ordering::Acquire) }
}
