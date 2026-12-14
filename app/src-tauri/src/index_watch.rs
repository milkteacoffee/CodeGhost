use notify::{event::ModifyKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{path::Path, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc}};

pub struct IndexWatch {
    _watcher: Option<RecommendedWatcher>,
    revision: Arc<AtomicU64>,
    failed: Arc<AtomicBool>,
}

fn relevant_event(event: &Event, root: &Path) -> bool {
    if event.need_rescan() { return true; }
    if event.kind.is_access() { return false; }
    if event.paths.is_empty() { return true; }
    event.paths.iter().any(|path| {
        if crate::source_files::ignored_path(path, root) { return false; }
        let directory_metadata = matches!(event.kind,
            EventKind::Modify(ModifyKind::Any | ModifyKind::Metadata(_) | ModifyKind::Data(_)));
        !directory_metadata || !path.is_dir()
    })
}

#[cfg(test)]
#[path = "index_watch_tests.rs"]
mod tests;

impl IndexWatch {
    pub fn new(root: &Path) -> Self {
        let revision = Arc::new(AtomicU64::new(1));
        let failed = Arc::new(AtomicBool::new(false));
        let changed = revision.clone();
        let unhealthy = failed.clone();
        let observed_root = root.to_path_buf();
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            match event {
                Ok(event) if relevant_event(&event, &observed_root) => {
                    changed.fetch_add(1, Ordering::SeqCst);
                }
                Err(_) => { unhealthy.store(true, Ordering::SeqCst); changed.fetch_add(1, Ordering::SeqCst); }
                _ => {}
            }
        }).and_then(|mut watcher| { watcher.watch(root, RecursiveMode::Recursive)?; Ok(watcher) });
        if watcher.is_err() { failed.store(true, Ordering::SeqCst); }
        Self { _watcher: watcher.ok(), revision, failed }
    }

    pub fn revision(&self) -> u64 { self.revision.load(Ordering::SeqCst) }
    pub fn failed(&self) -> bool { self.failed.load(Ordering::SeqCst) }

    #[cfg(test)]
    pub fn fail_for_test(&self) { self.failed.store(true, Ordering::SeqCst); }

    #[cfg(test)]
    pub fn signal_change_for_test(&self) { self.revision.fetch_add(1, Ordering::SeqCst); }

    #[cfg(test)]
    pub fn silence_for_test(&mut self) { self._watcher.take(); }
}
