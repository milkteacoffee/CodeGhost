//! 听写会话的所有权、早到取消与跨窗口隔离，不依赖麦克风或系统识别服务。
use std::sync::{atomic::{AtomicU8, Ordering}, Arc, Mutex, OnceLock};
pub(super) const RUNNING: u8 = 0;
pub(super) const STOP: u8 = 1;
pub(super) const CANCEL: u8 = 2;
pub(super) type Control = Arc<AtomicU8>;
#[derive(Default)]
struct Gate { active: Option<(String, Control)>, cancelled: std::collections::VecDeque<String> }
static GATE: OnceLock<Mutex<Gate>> = OnceLock::new();
fn gate() -> &'static Mutex<Gate> { GATE.get_or_init(|| Mutex::new(Gate::default())) }

pub(super) fn validate(label: &str, id: &str) -> Result<(), String> {
    if label != "main" { return Err("语音输入仅允许在主窗口使用".into()); }
    if id.len() != 36 || !id.bytes().enumerate().all(|(i, b)| {
        if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() }
    }) { return Err("语音会话标识无效".into()); }
    Ok(())
}
impl Gate {
    fn claim(&mut self, id: &str) -> Result<Control, String> {
        if self.cancelled.iter().any(|old| old == id) { return Err("语音输入已取消".into()); }
        if self.active.is_some() { return Err("上一次语音尚在结束，请稍后重试".into()); }
        let control = Arc::new(AtomicU8::new(RUNNING));
        self.active = Some((id.into(), control.clone()));
        Ok(control)
    }
    fn finish(&mut self, id: &str, cancel: bool) {
        if let Some((active, control)) = &self.active {
            if active == id { control.fetch_max(if cancel { CANCEL } else { STOP }, Ordering::SeqCst); }
        }
        // 取消可能先于后台任务执行到达；有界记住该标识，不能让迟到任务打开麦克风。
        if !self.cancelled.iter().any(|old| old == id) {
            self.cancelled.push_back(id.into());
            if self.cancelled.len() > 64 { self.cancelled.pop_front(); }
        }
    }
    fn release(&mut self, id: &str) {
        if self.active.as_ref().is_some_and(|(active, _)| active == id) { self.active = None; }
    }
}
pub(super) fn claim(id: &str) -> Result<Control, String> {
    gate().lock().map_err(|_| "语音会话不可用".to_string())?.claim(id)
}
pub(super) fn finish(id: &str, cancel: bool) -> Result<(), String> {
    gate().lock().map_err(|_| "无法停止语音输入".to_string())?.finish(id, cancel);
    Ok(())
}
pub(super) fn release(id: &str) { if let Ok(mut gate) = gate().lock() { gate.release(id); } }
pub(super) fn cancel_active() {
    if let Ok(gate) = gate().lock() {
        if let Some((_, control)) = &gate.active { control.store(CANCEL, Ordering::SeqCst); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "12345678-1234-1234-1234-123456789abc";
    #[test]
    fn voice_session_rejects_other_windows_and_invalid_identity() {
        assert!(validate("main", ID).is_ok());
        for label in ["", "companion", "other"] { assert!(validate(label, ID).is_err()); }
        for id in ["", "../invalid", "12345678_1234-1234-1234-123456789abc", "z2345678-1234-1234-1234-123456789abc"] {
            assert!(validate("main", id).is_err());
        }
    }
    #[test]
    fn voice_session_has_one_owner_and_stale_release_or_finish_cannot_touch_it() {
        let mut gate = Gate::default(); let control = gate.claim(ID).unwrap();
        assert!(gate.claim("other").is_err());
        gate.finish("other", true); gate.release("other");
        assert_eq!(control.load(Ordering::SeqCst), RUNNING); assert!(gate.active.is_some());
        gate.finish(ID, false); assert_eq!(control.load(Ordering::SeqCst), STOP);
        gate.finish(ID, true); gate.finish(ID, false); assert_eq!(control.load(Ordering::SeqCst), CANCEL);
        gate.release(ID); assert!(gate.claim("new").is_ok());
    }
    #[test]
    fn voice_session_remembers_early_cancellation_with_bounded_storage() {
        let mut gate = Gate::default(); gate.finish(ID, true); assert!(gate.claim(ID).is_err());
        gate.finish(ID, true); assert_eq!(gate.cancelled.len(), 1);
        for index in 0..100 { gate.finish(&format!("id-{index}"), false); }
        assert_eq!(gate.cancelled.len(), 64);
    }
}
