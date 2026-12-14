use super::{
    modified_ns,
    source_batch::{PreparedSource, SourceJob},
    source_identity, IndexedSource, Snapshot, SourceStamp, WorkspaceIndex,
};
use crate::{
    search_index::SearchDocument,
    source_files,
    symbols::{ParsedSource, Precision},
};
use std::{
    collections::HashMap,
    fs,
    io::{BufWriter, Read, Write},
    path::Path,
    sync::Arc,
};

const MAX_INDEX_FILES: usize = 50_000;
const MAX_INDEX_SOURCE_BYTES: u64 = 512 * 1024 * 1024;

pub(super) fn load_snapshot(cache: &Path) -> Result<Option<Snapshot>, String> {
    let path = cache.join("sources.json");
    if !path.exists() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err("缓存清单超过64MiB上限".into());
    }
    serde_json::from_slice(&bytes).map(Some).map_err(|_| "缓存清单损坏，将重新扫描源码".into())
}

impl WorkspaceIndex {
    pub(super) fn scan_sources(
        &mut self,
        previous: &mut HashMap<String, IndexedSource>,
    ) -> Result<Vec<SourceJob>, String> {
        let mut bytes = 0u64;
        let mut jobs = Vec::new();
        for entry in source_files::workspace_walk(&self.root) {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    self.scan.walk_errors += 1;
                    continue;
                }
            };
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                continue;
            }
            if !source_files::is_text_source(entry.path()) {
                self.scan.non_text += 1;
                continue;
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(_) => {
                    self.scan.unreadable += 1;
                    continue;
                }
            };
            if metadata.len() > source_files::MAX_SOURCE_BYTES {
                self.scan.oversized += 1;
                continue;
            }
            if self.sources.len() + jobs.len() >= MAX_INDEX_FILES || bytes + metadata.len() > MAX_INDEX_SOURCE_BYTES {
                self.scan.over_budget += 1;
                continue;
            }
            bytes += metadata.len();
            let relative =
                entry.path().strip_prefix(&self.root).map_err(|_| "源码路径越界")?.to_string_lossy().replace('\\', "/");
            self.reuse_or_queue(previous, &mut jobs, relative, metadata);
        }
        Ok(jobs)
    }

    fn reuse_or_queue(
        &mut self,
        previous: &mut HashMap<String, IndexedSource>,
        jobs: &mut Vec<SourceJob>,
        relative: String,
        metadata: fs::Metadata,
    ) {
        let fingerprint = if !self.rebuild && previous.contains_key(&relative) {
            match source_identity::read_source(&self.root, &relative, &metadata) {
                Ok(source) => Some(source.content_sha256),
                Err(_) => {
                    self.scan.unreadable += 1;
                    return;
                }
            }
        } else {
            None
        };
        let cached = previous.remove(&relative);
        if cached.as_ref().is_some_and(|source| {
            !self.rebuild
                && source.stamp.modified_ns == modified_ns(&metadata)
                && source.stamp.size == metadata.len()
                && fingerprint.as_ref() == Some(&source.stamp.content_sha256)
        }) {
            self.sources.insert(relative, cached.unwrap());
        } else {
            jobs.push(SourceJob { relative, metadata, existed: cached.is_some(), expected_sha256: fingerprint });
        }
    }

    pub(super) fn store_source(
        &mut self,
        job: &SourceJob,
        source: Result<PreparedSource, String>,
    ) -> Result<(), String> {
        let source = match source {
            Ok(source) => source,
            Err(_) => {
                self.scan.unreadable += 1;
                self.changed += usize::from(job.existed);
                self.engine.remove(&job.relative)?;
                return Ok(());
            }
        };
        let PreparedSource { content, content_sha256, parsed } = source;
        let names = parsed.symbols.iter().map(|symbol| symbol.name.as_str()).collect::<Vec<_>>().join(" ");
        let omitted_terms = self.engine.put(SearchDocument {
            path: &job.relative,
            symbols: &names,
            comments: &parsed.comments,
            body: &content,
        })?;
        let stamp = SourceStamp {
            content_sha256,
            modified_ns: modified_ns(&job.metadata),
            size: job.metadata.len(),
            lines: content.lines().count(),
            symbols: parsed.symbols.len(),
            heuristic: parsed.identifiers.is_none()
                || parsed.symbols.iter().any(|symbol| symbol.precision == Precision::Heuristic),
            warnings: parsed.warnings.clone(),
            omitted_terms,
        };
        self.changed += 1;
        self.sources.insert(job.relative.clone(), IndexedSource { stamp, parsed: Some(Arc::new(parsed)) });
        Ok(())
    }

    pub(super) fn save_snapshot(&self) -> Result<(), String> {
        let snapshot = Snapshot {
            version: 3,
            source_policy_revision:self.source_policy_revision.clone(),
            root: self.root.clone(),
            revision: self.revision,
            updated_ms: self.updated,
            sources: self.sources.iter().map(|(path, source)| (path.clone(), source.stamp.clone())).collect(),
        };
        let mut file = tempfile::NamedTempFile::new_in(&self.cache).map_err(|error| error.to_string())?;
        {
            let mut writer = BufWriter::new(file.as_file_mut());
            serde_json::to_writer(&mut writer, &snapshot).map_err(|error| error.to_string())?;
            writer.flush().map_err(|error| error.to_string())?;
        }
        file.as_file().sync_all().map_err(|error| error.to_string())?;
        file.persist(self.cache.join("sources.json")).map_err(|error| format!("索引清单保存失败：{error}"))?;
        Ok(())
    }

    pub(crate) fn check_search_revision(&mut self) -> Result<(), String> {
        let result = self.engine.disk_revision().and_then(|revision| {
            if revision != self.revision { Err("索引提交点已变更，请重新查询".into()) }
            else { Ok(()) }
        });
        if result.is_err() {
            self.disable_query_caches();
            self.updated = 0;
        }
        result
    }

    pub(crate) fn read_indexed_source(&mut self, relative: &str) -> Result<String, String> {
        let result = (|| {
            let record = self.sources.get(relative).ok_or("文件不在当前索引快照中")?;
            let metadata = fs::symlink_metadata(self.root.join(relative)).map_err(|error| error.to_string())?;
            let source = source_identity::read_source(&self.root, relative, &metadata)?;
            if record.stamp.content_sha256 != source.content_sha256
                || record.stamp.size != metadata.len()
                || record.stamp.modified_ns != modified_ns(&metadata)
            {
                return Err("源码已偏离索引快照，请重新查询".into());
            }
            Ok(source.content)
        })();
        if result.is_err() {
            self.disable_query_caches();
            self.updated = 0;
        }
        result
    }

    pub fn parsed(&mut self, relative: &str) -> Result<Arc<ParsedSource>, String> {
        let result = (|| {
            let record = self.sources.get_mut(relative).ok_or("文件不在当前索引快照中")?;
            if record.parsed.is_none() {
                let metadata = fs::symlink_metadata(self.root.join(relative)).map_err(|error| error.to_string())?;
                let source = source_identity::read_source(&self.root, relative, &metadata)?;
                if record.stamp.content_sha256 != source.content_sha256
                    || record.stamp.size != metadata.len()
                    || record.stamp.modified_ns != modified_ns(&metadata)
                {
                    return Err("源码已偏离索引快照，请刷新索引后重试".into());
                }
                record.parsed = Some(Arc::new(self.extractor.parse(&source.content, relative)));
            }
            Ok(record.parsed.as_ref().unwrap().clone())
        })();
        if result.is_err() {
            self.disable_query_caches();
            self.updated = 0;
        }
        result
    }
}
