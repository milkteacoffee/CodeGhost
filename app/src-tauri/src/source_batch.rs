use crate::symbols::{ParsedSource, SymbolExtractor};
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    thread,
};

const MAX_PARSE_WORKERS: usize = 4;

pub struct SourceJob {
    pub relative: String,
    pub metadata: fs::Metadata,
    pub existed: bool,
    pub expected_sha256: Option<String>,
}

#[cfg(test)]
#[path = "source_batch_tests.rs"]
mod tests;

pub struct PreparedSource {
    pub content: String,
    pub content_sha256: String,
    pub parsed: ParsedSource,
}

fn prepare(root: &Path, job: &SourceJob, extractor: &mut SymbolExtractor) -> Result<PreparedSource, String> {
    let source = super::source_identity::read_source(root, &job.relative, &job.metadata)?;
    if job.expected_sha256.as_ref().is_some_and(|expected| *expected != source.content_sha256) {
        return Err("源码内容在扫描后发生变更，下次同步重试".into());
    }
    let mut parsed = extractor.parse(&source.content, &job.relative);
    if let Some(warning)=source.encoding_warning { parsed.warnings.push(warning); }
    Ok(PreparedSource { content: source.content, content_sha256: source.content_sha256, parsed })
}

pub fn load_sources(
    root: &Path,
    jobs: &[SourceJob],
    mut apply: impl FnMut(&SourceJob, Result<PreparedSource, String>) -> Result<(), String>,
) -> Result<(), String> {
    if jobs.is_empty() {
        return Ok(());
    }
    let workers = thread::available_parallelism().map_or(1, usize::from).min(MAX_PARSE_WORKERS).min(jobs.len());
    if workers == 1 {
        let mut extractor = SymbolExtractor::default();
        for job in jobs {
            apply(job, prepare(root, job, &mut extractor))?;
        }
        return Ok(());
    }
    let next = AtomicUsize::new(0);
    thread::scope(|scope| {
        let (sender, receiver) = mpsc::sync_channel(workers * 2);
        let mut handles = Vec::new();
        for _ in 0..workers {
            let sender = sender.clone();
            let next = &next;
            handles.push(scope.spawn(move || {
                let mut extractor = SymbolExtractor::default();
                loop {
                    let position = next.fetch_add(1, Ordering::Relaxed);
                    let Some(job) = jobs.get(position) else {
                        break;
                    };
                    if sender.send((position, prepare(root, job, &mut extractor))).is_err() {
                        break;
                    }
                }
            }));
        }
        drop(sender);
        let result = receiver.into_iter().try_for_each(|(position, source)| apply(&jobs[position], source));
        for handle in handles {
            handle.join().map_err(|_| "源码索引工作线程失败，未提交当前快照".to_string())?;
        }
        result
    })
}
