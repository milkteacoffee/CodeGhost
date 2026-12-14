use crate::{refactor_fs::{self, RefactorResult, MAX_BATCH_BYTES, MAX_BATCH_FILES}, refactor_store};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path, sync::Mutex};

static GATE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileChange {
    pub path: String,
    pub content: Option<String>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub content_base64: Option<String>,
    pub expected_hash: String,
}

impl FileChange {
    pub fn from_bytes(path: String, bytes: Option<Vec<u8>>, expected_hash: String) -> Self {
        let (content,content_base64)=match bytes {
            None=>(None,None),
            Some(bytes)=>match String::from_utf8(bytes) {Ok(text)=>(Some(text),None),Err(error)=>(None,Some(STANDARD.encode(error.into_bytes())))},
        };
        Self{path,content,content_base64,expected_hash}
    }
    pub fn after_bytes(&self) -> RefactorResult<Option<Vec<u8>>> {
        let bytes=match (&self.content,&self.content_base64) {
            (Some(_),Some(_))=>return Err("批次正文不能同时提供文本和原始字节".into()),
            (None,None)=>return Ok(None),
            (Some(text),None)=>{if text.len()>refactor_fs::MAX_FILE_BYTES{return Err("批次文件超过8MiB".into());}text.as_bytes().to_vec()},
            (None,Some(encoded))=>{
                if encoded.len()>refactor_fs::MAX_FILE_BYTES.div_ceil(3)*4{return Err("批次原始字节超过8MiB".into());}
                STANDARD.decode(encoded).map_err(|_|"批次原始字节不是有效base64")?
            },
        };
        if bytes.len()>refactor_fs::MAX_FILE_BYTES{return Err("批次文件超过8MiB".into());}
        Ok(Some(bytes))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BatchPlan {
    pub id: String,
    pub label: String,
    pub changes: Vec<FileChange>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedFile {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub before_hash: String,
    pub after_hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BatchJournal {
    pub id: String,
    pub label: String,
    pub workspace_identity: String,
    pub status: String,
    pub files: Vec<SavedFile>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReport {
    pub id: String,
    pub label: String,
    pub status: String,
    pub changed: Vec<String>,
    pub reverted: Vec<String>,
    pub conflicts: Vec<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchProgress {
    pub id: String,
    pub label: String,
    pub phase: String,
    pub completed: usize,
    pub total: usize,
    pub path: Option<String>,
}

pub fn decode(content: &Option<String>) -> RefactorResult<Option<Vec<u8>>> {
    content.as_ref().map(|value| STANDARD.decode(value).map_err(|_| "快照内容损坏".into())).transpose()
}

fn prepare(root: &Path, plan: BatchPlan) -> RefactorResult<BatchJournal> {
    refactor_store::validate_id(&plan.id)?;
    if plan.label.trim().is_empty() || plan.label.chars().count() > 200
        || plan.changes.is_empty() || plan.changes.len() > MAX_BATCH_FILES {
        return Err("批次需说明且包含1–60个唯一文件".into());
    }
    if refactor_store::record_path(root, "batches", &plan.id)?.exists() {
        return Err("批次标识已经存在，不能重复执行".into());
    }
    let mut files = Vec::new();
    let mut names = HashSet::new();
    let mut total = 0usize;
    for change in plan.changes {
        if !names.insert(change.path.to_lowercase()) { return Err("批次存在重复文件或大小写别名".into()); }
        let before = refactor_fs::read_file(root, &change.path)?;
        let after = change.after_bytes()?;
        let before_hash = refactor_fs::fingerprint(before.as_deref());
        if before_hash != change.expected_hash { return Err(format!("批次预览已过期：{}", change.path)); }
        total += before.as_ref().map_or(0, Vec::len) + after.as_ref().map_or(0, Vec::len);
        if total > MAX_BATCH_BYTES || after.as_ref().is_some_and(|bytes| bytes.len() > refactor_fs::MAX_FILE_BYTES) {
            return Err("批次超过32MiB或单文件8MiB，未执行改动".into());
        }
        let after_hash = refactor_fs::fingerprint(after.as_deref());
        if before_hash == after_hash { continue; }
        files.push(SavedFile { path: change.path, before: before.map(|bytes| STANDARD.encode(bytes)),
            after: after.map(|bytes| STANDARD.encode(bytes)), before_hash, after_hash });
    }
    Ok(BatchJournal { id: plan.id, label: plan.label, workspace_identity: refactor_fs::workspace_identity(root)?,
        status: "applying".into(), files, error: None })
}

fn validate_journal(root: &Path, journal: &BatchJournal) -> RefactorResult<()> {
    if journal.workspace_identity != refactor_fs::workspace_identity(root)? {
        return Err("工作区身份变化，拒绝恢复".into());
    }
    if journal.files.len() > MAX_BATCH_FILES { return Err("快照文件数超限".into()); }
    let mut total = 0usize;
    let mut paths = HashSet::new();
    for entry in &journal.files {
        refactor_fs::checked_path(root, &entry.path)?;
        if !paths.insert(entry.path.to_lowercase()) { return Err("快照存在重复路径".into()); }
        for (content, expected) in [(&entry.before, &entry.before_hash), (&entry.after, &entry.after_hash)] {
            let bytes = decode(content)?;
            total += bytes.as_ref().map_or(0, Vec::len);
            if total > MAX_BATCH_BYTES || bytes.as_ref().is_some_and(|value| value.len() > refactor_fs::MAX_FILE_BYTES)
                || refactor_fs::fingerprint(bytes.as_deref()) != *expected {
                return Err("快照散列或体积校验失败，停止恢复".into());
            }
        }
    }
    Ok(())
}

fn report(journal: &BatchJournal, status: &str) -> BatchReport {
    BatchReport { id: journal.id.clone(), label: journal.label.clone(), status: status.into(),
        changed: Vec::new(), reverted: Vec::new(), conflicts: Vec::new(), error: journal.error.clone() }
}

fn notify(journal: &BatchJournal, phase: &str, completed: usize, path: Option<String>,
    observer: &mut dyn FnMut(&BatchProgress) -> RefactorResult<()>) -> RefactorResult<()> {
    observer(&BatchProgress { id: journal.id.clone(), label: journal.label.clone(), phase: phase.into(),
        completed, total: journal.files.len(), path })
}

fn restore(root: &Path, journal: &mut BatchJournal,
    observer: &mut dyn FnMut(&BatchProgress) -> RefactorResult<()>) -> RefactorResult<BatchReport> {
    validate_journal(root, journal)?;
    let mut result = report(journal, "rolled_back");
    for entry in &journal.files {
        let current = refactor_fs::fingerprint(refactor_fs::read_file(root, &entry.path)?.as_deref());
        if current != entry.before_hash && current != entry.after_hash { result.conflicts.push(entry.path.clone()); }
        if current == entry.after_hash { result.changed.push(entry.path.clone()); }
    }
    if !result.conflicts.is_empty() {
        journal.status = "recovery_required".into();
        result.status = journal.status.clone();
        result.error = Some("检测到第三方修改，保留现场和快照，未覆盖冲突文件".into());
        journal.error = result.error.clone();
        refactor_store::save(root, "batches", &journal.id, journal)?;
        return Ok(result);
    }
    for entry in journal.files.iter().rev() {
        if !result.changed.contains(&entry.path) { continue; }
        let bytes = decode(&entry.before)?;
        if let Err(error) = refactor_fs::write_checked(root, &entry.path, bytes.as_deref(), &entry.after_hash) {
            result.status = "recovery_required".into();
            result.error = Some(format!("回退未完成，快照已保留：{error}"));
            break;
        }
        result.reverted.push(entry.path.clone());
        let _ = notify(journal, "rolling_back", result.reverted.len(), Some(entry.path.clone()), observer);
    }
    journal.status = result.status.clone();
    journal.error = result.error.clone();
    refactor_store::save(root, "batches", &journal.id, journal)?;
    Ok(result)
}

pub fn execute(root: &Path, plan: BatchPlan,
    observer: &mut dyn FnMut(&BatchProgress) -> RefactorResult<()>) -> RefactorResult<BatchReport> {
    let _gate = GATE.lock().map_err(|_| "批次事务状态不可用")?;
    let _lock = refactor_store::lock(root)?;
    let mut journal = prepare(root, plan)?;
    refactor_store::save(root, "batches", &journal.id, &journal)?;
    let applied = apply(root, &journal, observer);
    if let Err(error) = applied {
        journal.error = Some(error);
        return restore(root, &mut journal, observer);
    }
    journal.status = "committed".into();
    if let Err(error) = refactor_store::save(root, "batches", &journal.id, &journal) {
        journal.error = Some(error);
        return restore(root, &mut journal, observer);
    }
    let mut result = report(&journal, "committed");
    result.changed = journal.files.iter().map(|entry| entry.path.clone()).collect();
    let _ = notify(&journal, "committed", result.changed.len(), None, observer);
    Ok(result)
}

fn apply(root: &Path, journal: &BatchJournal,
    observer: &mut dyn FnMut(&BatchProgress) -> RefactorResult<()>) -> RefactorResult<()> {
    for (position, entry) in journal.files.iter().enumerate() {
        notify(journal, "applying", position, Some(entry.path.clone()), observer)?;
        if refactor_fs::workspace_identity(root)? != journal.workspace_identity { return Err("批次工作区身份变化".into()); }
        let after = decode(&entry.after)?;
        refactor_fs::write_checked(root, &entry.path, after.as_deref(), &entry.before_hash)?;
    }
    notify(journal, "applying", journal.files.len(), None, observer)?;
    for entry in &journal.files {
        if refactor_fs::fingerprint(refactor_fs::read_file(root, &entry.path)?.as_deref()) != entry.after_hash {
            return Err(format!("批次完成前文件变化：{}", entry.path));
        }
    }
    Ok(())
}

pub fn rollback(root: &Path, id: &str,
    observer: &mut dyn FnMut(&BatchProgress) -> RefactorResult<()>) -> RefactorResult<BatchReport> {
    let _gate = GATE.lock().map_err(|_| "批次事务状态不可用")?;
    let _lock = refactor_store::lock(root)?;
    let mut journal: BatchJournal = refactor_store::load(root, "batches", id)?;
    if journal.id != id { return Err("批次标识不匹配".into()); }
    restore(root, &mut journal, observer)
}

pub fn list(root: &Path) -> RefactorResult<Vec<BatchReport>> {
    let mut reports = Vec::new();
    for id in refactor_store::list_ids(root, "batches")? {
        let journal: BatchJournal = refactor_store::load(root, "batches", &id)?;
        validate_journal(root, &journal)?;
        let mut entry = report(&journal, &journal.status);
        entry.changed = journal.files.iter().map(|file| file.path.clone()).collect();
        reports.push(entry);
    }
    Ok(reports)
}

#[cfg(test)]
#[path = "batch_transaction_tests.rs"]
mod tests;
