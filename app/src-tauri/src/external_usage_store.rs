//! 独立观察窗口，沿用原生KV CAS，不进入API财务账本。
use crate::{external_usage::Observation, persistent_kv::PersistentKvStore};
use serde::{Deserialize, Serialize};
pub const KEY: &str = "codeghost.external-usage.native.v1";
const MAX_ROWS: usize = 32;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct History { pub version: u8, pub runs: Vec<Observation>, pub omitted: u64 }

fn parse(raw: Option<&str>) -> Result<History, String> {
    let Some(raw) = raw else { return Ok(History { version: 1, ..Default::default() }) };
    if raw.len() > 256 * 1024 { return Err("CLI用量观察超过上限，原值保留".into()); }
    let history: History = serde_json::from_str(raw).map_err(|_| "CLI用量观察损坏，未当作空历史")?;
    if history.version != 1 || history.runs.len() > MAX_ROWS || history.runs.iter().any(|row| !row.validate())
        || history.omitted > crate::external_usage::MAX_SAFE
        || history.runs.iter().map(|row| &row.run_id).collect::<std::collections::HashSet<_>>().len() != history.runs.len() {
        return Err("CLI用量观察身份无效，原值保留".into());
    }
    Ok(history)
}
pub fn history(store: &PersistentKvStore) -> Result<History, String> { parse(store.get(KEY)?.as_deref()) }

pub fn save(store: &PersistentKvStore, observation: &Observation) -> Result<(), String> {
    if !observation.validate() { return Err("CLI观察回执无效，未保存".into()); }
    for _ in 0..8 {
        let before = store.get(KEY)?; let mut history = parse(before.as_deref())?;
        if let Some(previous) = history.runs.iter_mut().find(|row| row.run_id == observation.run_id) {
            if previous.kind != observation.kind || previous.project_digest != observation.project_digest || previous.started_at != observation.started_at {
                return Err("CLI用量运行身份冲突，未覆盖".into());
            }
            let counts_regressed = observation.samples < previous.samples || observation.input_tokens < previous.input_tokens
                || observation.invalid_events < previous.invalid_events || observation.omitted_lines < previous.omitted_lines
                || previous.stdout_complete && !observation.stdout_complete || previous.exit_observed && !observation.exit_observed
                || previous.stream_limited && !observation.stream_limited;
            if counts_regressed { return Err("CLI用量观察为迟到旧快照，未覆盖新记录".into()); }
            if previous.exit_observed && observation.exit_observed && previous.exit_code != observation.exit_code { return Err("CLI退出身份冲突，原值保留".into()); }
            *previous = observation.clone();
        } else {
            // 运行窗口淘汰后，不把更早运行的迟到流快照再次加入并反复计算淘汰量。
            if history.runs.len() == MAX_ROWS && history.runs.first().is_some_and(|first|
                (observation.started_at, &observation.run_id) < (first.started_at, &first.run_id)) { return Err("该CLI运行已在保留窗口之外，当前计数未持久保存".into()); }
            history.runs.push(observation.clone()); history.runs.sort_by(|a,b| (a.started_at, &a.run_id).cmp(&(b.started_at, &b.run_id)));
            if history.runs.len() > MAX_ROWS { history.runs.remove(0); history.omitted = history.omitted.checked_add(1).filter(|n| *n <= crate::external_usage::MAX_SAFE).ok_or("CLI观察淘汰计数超限")?; }
        }
        let next = serde_json::to_string(&history).map_err(|_| "CLI观察无法编码")?;
        if next.len() > 256 * 1024 { return Err("CLI观察达到存储上限，原记录保留".into()); }
        if store.compare_exchange(KEY, before.as_deref(), Some(&next))?.swapped { return Ok(()); }
    }
    Err("CLI观察并发保存未完成，原值保留".into())
}

pub fn protects(command: &str, args: &serde_json::Value) -> Result<(), String> {
    if matches!(command, "persistent_kv_set" | "persistent_kv_remove" | "persistent_kv_compare_exchange" | "persistent_kv_compare_exchange_guarded")
        && args.get("key").and_then(serde_json::Value::as_str).is_some_and(|key| key.replace('.', "__").eq_ignore_ascii_case(&KEY.replace('.', "__"))) {
        return Err("CLI观察记录只由原生流收集器保存，Agent不可改写".into());
    }
    Ok(())
}
