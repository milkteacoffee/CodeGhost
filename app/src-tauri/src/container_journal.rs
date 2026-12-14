//! 原生写前记录只保存身份和状态，不保存Shell命令、参数、环境或项目正文。
use crate::{container_policy::ShellBackend, persistent_kv::PersistentKvStore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const CONFIG_KEY: &str = "codeghost.shell-backend.native.v1";
pub const JOURNAL_KEY: &str = "codeghost.container-journal.native.v1";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Run {
    #[serde(default)] pub operation_id: Option<String>,
    pub name: String, pub container_id: Option<String>, pub project_digest: String, pub command_digest: String,
    pub config_digest: String, pub config: ShellBackend, pub created_at: u64, pub timeout_secs: u64, pub start_requested: bool,
    #[serde(default)] pub start_conflict: bool,
    pub state: RunState, pub exit_code: Option<i32>, pub cleanup_complete: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunState { Prepared, Running, Unknown, Exited, NotStarted }

impl Run {
    pub fn pending(&self) -> bool {
        matches!(self.state, RunState::Prepared | RunState::Running | RunState::Unknown)
            && !(self.start_conflict && self.cleanup_complete)
    }
}

pub fn digest(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
pub fn config_digest(config: &ShellBackend) -> Result<String, String> { Ok(digest(&serde_json::to_vec(config).map_err(|_| "容器配置序列化失败")?)) }
pub fn configuration(store: &PersistentKvStore) -> Result<ShellBackend, String> {
    let config = match store.get(CONFIG_KEY)? {
        None => ShellBackend::Local {},
        Some(raw) => serde_json::from_str(&raw).map_err(|_| "容器配置损坏；保留原值并拒绝命令，不回退本地Shell")?,
    };
    config.validate()?; Ok(config)
}
pub fn runs(store: &PersistentKvStore) -> Result<Vec<Run>, String> {
    let list: Vec<Run> = match store.get(JOURNAL_KEY)? { None => Vec::new(), Some(raw) => serde_json::from_str(&raw).map_err(|_| "容器恢复记录损坏，未当成空记录")? };
    if list.len() > 128 || list.iter().any(|run| run.operation_id.as_deref().is_some_and(|id| !valid_operation(id)) || !valid_name(&run.name) || !is_digest(&run.project_digest) || !is_digest(&run.command_digest)
        || !is_digest(&run.config_digest) || run.config.validate().is_err() || config_digest(&run.config).as_ref().ok() != Some(&run.config_digest)
        || run.container_id.as_ref().is_some_and(|id| !is_digest(id))
        || !(1..=600).contains(&run.timeout_secs) || run.created_at == 0
        || run.start_requested && run.container_id.is_none() || run.pending() && (run.exit_code.is_some() || run.cleanup_complete)
        || run.start_conflict && (run.state != RunState::Unknown || run.start_requested || run.container_id.is_none() || run.exit_code.is_some())
        || run.state == RunState::Exited && (!run.start_requested || run.exit_code.is_none())
        || run.state == RunState::NotStarted && run.exit_code.is_some()) {
        return Err("容器恢复记录身份无效；保留记录，需先核对".into());
    }
    let unique: std::collections::HashSet<_> = list.iter().map(|run| &run.name).collect();
    if unique.len() != list.len() { return Err("容器恢复身份重复，拒绝新命令".into()); }
    let operation_ids: Vec<_> = list.iter().filter_map(|run| run.operation_id.as_ref()).collect();
    let unique_operations: std::collections::HashSet<_> = operation_ids.iter().collect();
    if unique_operations.len() != operation_ids.len() { return Err("宿主操作关联重复，拒绝不确定的容器恢复".into()); }
    Ok(list)
}
pub fn is_digest(value: &str) -> bool { value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) }
pub fn valid_operation(value: &str) -> bool { value.len()==36 && value.bytes().enumerate().all(|(index,byte)|
    if [8,13,18,23].contains(&index) { byte==b'-' } else { byte.is_ascii_hexdigit()&&!byte.is_ascii_uppercase() }) }
fn valid_name(name: &str) -> bool { name.starts_with("codeghost-") && name.len() == 42 && name[10..].bytes().all(|b| b.is_ascii_hexdigit()) }

pub fn begin(store: &PersistentKvStore, config: &ShellBackend, run: Run) -> Result<(), String> {
    let expected = store.get(CONFIG_KEY)?;
    let guards = [crate::persistent_kv::guarded::SnapshotGuard { key: CONFIG_KEY.into(), expected }];
    mutate(store, &guards, |list| {
        // 独立容器不在宿主Job内计量；先限制整机仅一个在途容器，避免并行失控。
        if list.iter().any(Run::pending) { return Err("仍有在途或待核对容器；请先停止或在设置中核对，再执行新命令".into()); }
        if run.operation_id.as_ref().is_some_and(|id| list.iter().any(|previous| previous.operation_id.as_ref()==Some(id))) {
            return Err("同一宿主操作身份已有容器记录，禁止再次执行；请先核对原回执".into());
        }
        if configuration(store)? != *config { return Err("容器配置已变化，尚未执行命令".into()); }
        while list.len() >= 128 {
            let index = list.iter().position(|run| !run.pending() && run.cleanup_complete && !run.start_conflict).ok_or("容器记录已满，请先核对并清理已停止容器")?;
            list.remove(index);
        }
        list.push(run.clone()); Ok(())
    })
}
pub fn update(store: &PersistentKvStore, name: &str, change: impl Fn(&mut Run) -> Result<(), String>) -> Result<Run, String> {
    let mut output = None;
    mutate(store, &[], |list| {
        let run = list.iter_mut().find(|run| run.name == name).ok_or("容器写前身份丢失，不能确认结果")?;
        change(run)?; output = Some(run.clone()); Ok(())
    })?;
    output.ok_or_else(|| "容器状态保存失败".into())
}
fn mutate(store: &PersistentKvStore, guards: &[crate::persistent_kv::guarded::SnapshotGuard], mut change: impl FnMut(&mut Vec<Run>) -> Result<(), String>) -> Result<(), String> {
    for _ in 0..8 {
        let before = store.get(JOURNAL_KEY)?; let mut list = runs(store)?;
        // 第二次读取若变化，CAS会拒绝；不可把不同快照套用到旧expected。
        if store.get(JOURNAL_KEY)? != before { continue; }
        change(&mut list)?;
        let next = serde_json::to_string(&list).map_err(|_| "容器记录序列化失败")?;
        if store.compare_exchange_guarded(JOURNAL_KEY, before.as_deref(), Some(&next), guards)?.swapped { return Ok(()); }
    }
    Err("容器记录并发变更，未继续执行".into())
}

pub fn configure(store: &PersistentKvStore, config: &ShellBackend) -> Result<(), String> {
    config.validate()?;
    let before = store.get(CONFIG_KEY)?; let journal = store.get(JOURNAL_KEY)?;
    if runs(store)?.iter().any(Run::pending) { return Err("仍有在途或未知容器，不能切换到本地Shell；请先核对".into()); }
    let next = serde_json::to_string(config).map_err(|_| "容器配置序列化失败")?;
    let guards = [crate::persistent_kv::guarded::SnapshotGuard { key: JOURNAL_KEY.into(), expected: journal }];
    if !store.compare_exchange_guarded(CONFIG_KEY, before.as_deref(), Some(&next), &guards)?.swapped { return Err("容器状态已变化，请重新核对配置".into()); }
    Ok(())
}

pub fn guard_runtime_storage(command: &str, args: &serde_json::Value) -> Result<(), String> {
    if matches!(command, "persistent_kv_set" | "persistent_kv_remove" | "persistent_kv_compare_exchange" | "persistent_kv_compare_exchange_guarded")
        && args.get("key").and_then(serde_json::Value::as_str).is_some_and(|key| {
            let file = key.replace('.', "__").to_ascii_lowercase();
            [CONFIG_KEY, JOURNAL_KEY].iter().any(|protected| file == protected.replace('.', "__"))
        }) {
        return Err("容器策略与恢复记录只能由可信原生宿主管理，Agent不可改写".into());
    }
    Ok(())
}

#[cfg(test)]
#[path = "container_journal_tests.rs"]
mod tests;
