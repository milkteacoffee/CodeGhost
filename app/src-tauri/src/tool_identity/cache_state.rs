use std::{collections::VecDeque, sync::{Mutex, MutexGuard}};

pub(crate) fn lock<Entry>(cache: &Mutex<VecDeque<Entry>>) -> MutexGuard<'_, VecDeque<Entry>> {
    let mut entries = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if cache.is_poisoned() {
        entries.clear();
        cache.clear_poison();
    }
    entries
}

pub(crate) fn io_error(error: std::io::Error) -> String { error.to_string() }
pub(crate) fn json_error(error: serde_json::Error) -> String { error.to_string() }
pub(crate) fn time_error(error: std::time::SystemTimeError) -> String { error.to_string() }

#[cfg(test)]
#[path = "cache_state_tests.rs"]
mod tests;
