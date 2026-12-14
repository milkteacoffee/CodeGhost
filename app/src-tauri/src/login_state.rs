use std::{sync::{Mutex, OnceLock}, time::{Duration, Instant}};
static PENDING: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();
pub fn begin() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成安全登录状态")?;
    let state: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    *PENDING.get_or_init(|| Mutex::new(None)).lock().map_err(|_| "登录状态不可用")? = Some((state.clone(), Instant::now()));
    Ok(state)
}
fn consume_inner(pending: &mut Option<(String, Instant)>, state: &str, now: Instant) -> Result<(), String> {
    let Some((expected, started)) = pending.as_ref() else { return Err("请先从客户端发起登录".into()); };
    if now.duration_since(*started) > Duration::from_secs(300) { pending.take(); return Err("登录已超时，请从客户端重新发起".into()); }
    if state != expected { return Err("登录回调状态不匹配，未切换账号".into()); }
    pending.take(); Ok(())
}
pub fn consume(raw: &str) -> Result<(), String> {
    let url = url::Url::parse(raw).map_err(|_| "登录回调无效")?;
    let states: Vec<_> = url.query_pairs().filter(|(key, _)| key == "state").collect();
    if states.len() != 1 { return Err("登录回调缺少唯一状态，请从客户端重新发起".into()); }
    let mut pending = PENDING.get_or_init(|| Mutex::new(None)).lock().map_err(|_| "登录状态不可用")?;
    consume_inner(&mut pending, &states[0].1, Instant::now())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn state_is_expiring_single_use_and_mismatch_does_not_consume_it() {
        let now = Instant::now(); let mut pending = Some(("expected".into(), now));
        assert!(consume_inner(&mut pending, "other", now).is_err());
        assert!(pending.is_some());
        assert!(consume_inner(&mut pending, "expected", now).is_ok());
        assert!(consume_inner(&mut pending, "expected", now).is_err());
        let mut expired = Some(("expected".into(), now));
        assert!(consume_inner(&mut expired, "expected", now + Duration::from_secs(301)).is_err());
    }
}
