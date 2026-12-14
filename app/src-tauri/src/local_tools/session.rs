use super::contract::*;
use super::execution::{Activation, Trial};
use super::files;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
pub fn new_id() -> String {
    let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("{:x}-{time:x}-{}", std::process::id(), NEXT_ID.fetch_add(1, Ordering::Relaxed))
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Role { Inputs, Expected, Holdout, HoldoutExpected, Destination }

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub samples: BTreeMap<Role, Vec<Source>>, pub destination: Option<Destination>,
}

#[derive(Default)]
pub struct Data {
    pub selection: Selection, pub frozen: Option<Frozen>, pub trial: Option<Trial>,
    pub activated: Option<Activation>, pub trials: usize,
}

#[derive(Default)]
struct Control { busy: bool, cancelled: bool }

#[derive(Default)]
pub struct Session { pub data: Mutex<Data>, control: Mutex<Control>, revision: AtomicU64 }

#[derive(Default)]
pub struct LocalToolState(pub Mutex<HashMap<String, Arc<Session>>>);

impl LocalToolState {
    pub fn begin(&self) -> Result<String, String> {
        let mut sessions = self.0.lock().map_err(|_| "制作会话锁失效")?;
        if sessions.len() >= 4 { return Err("最多同时保留 4 个制作窗口，请先关闭旧窗口".into()); }
        let id = new_id();
        sessions.insert(id.clone(), Arc::new(Session::default()));
        Ok(id)
    }
    pub fn session(&self, id: &str) -> Result<Arc<Session>, String> {
        self.0.lock().map_err(|_| "制作会话锁失效")?.get(id).cloned().ok_or("制作会话已关闭，请重新打开".into())
    }
    pub fn close(&self, id: &str) -> Result<(), String> {
        let session = self.0.lock().map_err(|_| "制作会话锁失效")?.remove(id);
        if let Some(session) = session {
            let _control = session.control.lock().map_err(|_| "执行状态锁失效")?;
            session.revision.fetch_add(1, Ordering::SeqCst);
        }
        Ok(())
    }
}

impl Session {
    pub fn cancel(&self) -> Result<bool, String> {
        let mut control = self.control.lock().map_err(|_| "取消状态锁失效")?;
        if !control.busy { return Ok(false); }
        control.cancelled = true;
        Ok(true)
    }
    pub fn invalidate(&self) -> Result<(), String> {
        {
            let _control = self.control.lock().map_err(|_| "执行状态锁失效")?;
            self.revision.fetch_add(1, Ordering::SeqCst);
        }
        let mut data = self.data.lock().map_err(|_| "制作状态锁失效")?;
        data.frozen = None;
        data.trial = None;
        Ok(())
    }
}

pub struct Operation { session: Arc<Session>, revision: u64, start: Instant, done: bool }

impl Operation {
    pub fn restart_clock(&mut self) { self.start = Instant::now(); }
    #[cfg(test)]
    pub fn expire(&mut self) {
        self.start = Instant::now() - std::time::Duration::from_millis(MAX_EXECUTION_MS as u64 + 1);
    }
    pub fn begin(session: Arc<Session>) -> Result<Self, String> {
        {
            let mut control = session.control.lock().map_err(|_| "执行状态锁失效")?;
            if control.busy { return Err("本工具会话已有操作正在执行".into()); }
            control.busy = true;
            control.cancelled = false;
        }
        let revision = session.revision.load(Ordering::SeqCst);
        Ok(Self { session, revision, start: Instant::now(), done: false })
    }
    fn check_control(&self, control: &Control) -> Result<(), String> {
        if control.cancelled || self.revision != self.session.revision.load(Ordering::SeqCst) {
            return Err("操作已取消或确认已变化；本次操作未提交".into());
        }
        if self.start.elapsed().as_millis() > MAX_EXECUTION_MS { return Err("执行超过 10 秒上限，本次操作未提交".into()); }
        Ok(())
    }
    pub fn check(&self) -> Result<(), String> {
        let control = self.session.control.lock().map_err(|_| "执行状态锁失效")?;
        self.check_control(&control)
    }
    pub fn cancelled(&self) -> bool {
        self.session.control.lock().map_or(true, |control| control.cancelled
            || self.revision != self.session.revision.load(Ordering::SeqCst))
    }
    pub fn finish(&mut self) -> Result<(), String> {
        self.commit(|| Ok(()))
    }
    pub fn commit<Value>(&mut self, publish: impl FnOnce() -> Result<Value, String>) -> Result<Value, String> {
        let mut control = self.session.control.lock().map_err(|_| "执行状态锁失效")?;
        self.check_control(&control)?;
        let value = publish()?;
        control.busy = false;
        self.done = true;
        Ok(value)
    }
}

impl Drop for Operation {
    fn drop(&mut self) {
        if !self.done {
            if let Ok(mut control) = self.session.control.lock() { control.busy = false; }
        }
    }
}

pub struct Sources {
    pub inputs: Vec<files::Loaded>, pub expected: files::Loaded,
    pub holdout: Vec<files::Loaded>, pub holdout_expected: files::Loaded,
}

fn selected(selection: &Selection, role: Role) -> Result<&[Source], String> {
    let sources = selection.samples.get(&role).ok_or("请先选择制作样本、期望、独立保留样本和其期望")?;
    let single = matches!(role, Role::Expected | Role::HoldoutExpected);
    if sources.is_empty() || sources.len() > MAX_FILES || (single && sources.len() != 1) {
        return Err("样本数量不符合要求".into());
    }
    Ok(sources)
}

pub fn load_selection(selection: &Selection) -> Result<Sources, String> {
    let inputs = selected(selection, Role::Inputs)?.iter().map(files::reload).collect::<Result<Vec<_>, _>>()?;
    let expected = files::reload(&selected(selection, Role::Expected)?[0])?;
    let holdout = selected(selection, Role::Holdout)?.iter().map(files::reload).collect::<Result<Vec<_>, _>>()?;
    let holdout_expected = files::reload(&selected(selection, Role::HoldoutExpected)?[0])?;
    let all: Vec<_> = inputs.iter().chain(&holdout).chain([&expected, &holdout_expected]).collect();
    let mut identities = HashSet::new();
    if all.iter().map(|item| item.bytes.len()).sum::<usize>() > MAX_SOURCE_BYTES { return Err("全部授权源文件合计超过 12 MiB".into()); }
    if all.iter().any(|item| !identities.insert(&item.source.identity)) { return Err("输入、预期和保留样本必须是不同文件，禁止把输入当预期文件".into()); }
    if holdout.iter().any(|item| inputs.iter().any(|input| input.source.sha256 == item.source.sha256)) {
        return Err("保留输入与制作输入内容相同，请提供未参与制作的独立样本".into());
    }
    Ok(Sources { inputs, expected, holdout, holdout_expected })
}

pub fn freeze(data: &Data, contract: Contract) -> Result<Frozen, String> {
    if data.activated.is_some() { return Err("首版本已激活，请关闭此窗口；维护属于后续任务".into()); }
    contract.validate()?;
    let sources = load_selection(&data.selection)?;
    let destination = data.selection.destination.clone().ok_or("请先选择空输出目录")?;
    let _root = files::output_root(&destination)?;
    Ok(Frozen { engine: ENGINE.into(), contract, inputs: sources.inputs.iter().map(|item| item.source.clone()).collect(),
        expected: sources.expected.source, holdout: sources.holdout.iter().map(|item| item.source.clone()).collect(),
        holdout_expected: sources.holdout_expected.source, destination, allowed_operations: OPERATIONS.iter().map(|item| item.to_string()).collect(),
        limits: Limits::default(), output_encoding: "UTF-8 BOM + CRLF; delimiter follows contract; cells unchanged".into() })
}
