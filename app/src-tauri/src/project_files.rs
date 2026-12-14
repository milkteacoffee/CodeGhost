use std::{path::Path, time::{Duration, Instant, UNIX_EPOCH}};
use serde::Serialize;
use sha2::{Digest, Sha256};

const MAX_PAGE_SIZE: usize = 200;
const MAX_PROJECT_FILES: usize = 20_000;
const MAX_VISITED_ENTRIES: usize = 50_000;
const MAX_RELATIVE_PATH_BYTES: usize = 512;
const SCAN_TIMEOUT: Duration = Duration::from_secs(10);

type FileStamp = (String, u64, u128);

#[derive(Serialize)]
pub struct ProjectFile {
    pub path: String,
    pub bytes: u64,
}

#[derive(Serialize)]
pub struct ProjectFilesPage {
    pub files: Vec<ProjectFile>,
    pub snapshot: String,
    pub offset: usize,
    pub next_offset: Option<usize>,
    pub total: usize,
    pub scan_complete: bool,
    pub skipped: usize,
    pub note: String,
}

fn credential_name(name: &str) -> bool {
    name.starts_with(".env") || name.contains("credential") || name.ends_with(".pem")
        || name.ends_with(".key") || name.starts_with("id_rsa") || name.starts_with("id_ed25519")
}

fn file_stamp(root: &Path, entry: &ignore::DirEntry) -> Result<Option<FileStamp>, String> {
    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
    if credential_name(&name) {
        return Ok(None);
    }
    let metadata = entry.metadata().map_err(|error| error.to_string())?;
    if crate::source_files::is_link(&metadata) {
        return Ok(None);
    }
    let resolved = entry.path().canonicalize().map_err(|error| error.to_string())?;
    if !resolved.starts_with(root) || !resolved.is_file() {
        return Ok(None);
    }
    let relative = entry.path().strip_prefix(root).map_err(|_| "项目文件路径越界")?
        .to_string_lossy().replace('\\', "/");
    if relative.len() > MAX_RELATIVE_PATH_BYTES {
        return Ok(None);
    }
    let modified = metadata.modified().ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_nanos()).unwrap_or(0);
    Ok(Some((relative, metadata.len(), modified)))
}

fn collect_stamps(root: &Path) -> (Vec<FileStamp>, bool, usize) {
    let started = Instant::now();
    let mut stamps = Vec::new();
    let mut skipped = 0;
    let mut complete = true;
    for (visited, entry) in crate::source_files::workspace_walk(root).enumerate() {
        if visited >= MAX_VISITED_ENTRIES || stamps.len() >= MAX_PROJECT_FILES
            || started.elapsed() > SCAN_TIMEOUT {
            complete = false;
            break;
        }
        let entry = match entry {
            Ok(value) => value,
            Err(_) => { skipped += 1; complete = false; continue; }
        };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        match file_stamp(root, &entry) {
            Ok(Some(stamp)) => stamps.push(stamp),
            Ok(None) => skipped += 1,
            Err(_) => { skipped += 1; complete = false; }
        }
    }
    stamps.sort();
    (stamps, complete, skipped)
}

pub fn project_files(
    root: &Path, offset: usize, limit: usize, snapshot: Option<&str>,
) -> Result<ProjectFilesPage, String> {
    if !(1..=MAX_PAGE_SIZE).contains(&limit) || offset > MAX_PROJECT_FILES {
        return Err("项目清单每页1–200项，偏移最多20000".into());
    }
    if offset > 0 && snapshot.is_none() {
        return Err("续页必须携带首批snapshot，防止项目变化后漏读".into());
    }
    let (stamps, complete, skipped) = collect_stamps(root);
    let encoded = serde_json::to_vec(&(&stamps, complete)).map_err(|error| error.to_string())?;
    let digest = format!("{:x}", Sha256::digest(encoded));
    if snapshot.is_some_and(|value| value != digest) {
        return Err("项目文件清单已经变化，请从offset=0重新核对；不会静默跳过文件".into());
    }
    let total = stamps.len();
    if offset > total {
        return Err("项目清单偏移超出当前范围".into());
    }
    let end = (offset + limit).min(total);
    let files = stamps.into_iter().skip(offset).take(limit)
        .map(|(path, bytes, _)| ProjectFile { path, bytes }).collect();
    Ok(ProjectFilesPage {
        files, snapshot: digest, offset, next_offset: (end < total).then_some(end),
        total, scan_complete: complete, skipped,
        note: "这是文件清单，不是正文已读证明；遵循Git忽略，跳过依赖、构建、缓存、链接和常见凭据文件。按页取得清单，再read_files分批读取UTF-8正文，并按next_read续读；二进制或超限文件需另行说明。scan_complete=false时不得声称已枚举整个项目。".into(),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn pages_are_stable_and_refuse_changed_snapshots() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        std::fs::write(root.join("甲.ts"), "export const fixture = 1;").unwrap();
        std::fs::write(root.join("b.ts"), "text").unwrap();
        std::fs::write(root.join(".env"), "fixture").unwrap();
        std::fs::create_dir(root.join("node_modules")).unwrap();
        std::fs::write(root.join("node_modules/dependency.ts"), "not source").unwrap();
        let first = super::project_files(&root, 0, 1, None).unwrap();
        assert_eq!(first.total, 2);
        assert!(first.scan_complete);
        assert_eq!(first.next_offset, Some(1));
        assert!(super::project_files(&root, 1, 1, None).is_err());
        let next = super::project_files(&root, 1, 1, Some(&first.snapshot)).unwrap();
        assert_ne!(next.files[0].path, first.files[0].path);
        assert!(next.next_offset.is_none());
        std::fs::write(root.join("c.ts"), "new").unwrap();
        assert!(super::project_files(&root, 1, 1, Some(&first.snapshot)).is_err());
        assert!(super::project_files(&root, 0, 201, None).is_err());
    }

    #[test]
    fn empty_projects_and_invalid_offsets_are_explicit() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let page = super::project_files(&root, 0, 1, None).unwrap();
        assert!(page.files.is_empty());
        assert!(page.scan_complete);
        assert_eq!(page.next_offset, None);
        assert!(super::project_files(&root, 0, 0, None).is_err());
        assert!(super::project_files(&root, 20_001, 1, Some(&page.snapshot)).is_err());
        assert!(super::project_files(&root, 1, 1, Some(&page.snapshot)).is_err());
        assert!(super::project_files(&root, 0, 1, Some("stale")).is_err());
    }

    #[test]
    fn changed_file_size_invalidates_resume_and_secrets_stay_hidden() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        std::fs::write(root.join("source.ts"), "fixture").unwrap();
        for name in [".env.local", "credentials.json", "private.pem", "api.key", "id_rsa"] {
            std::fs::write(root.join(name), "synthetic").unwrap();
        }
        let first = super::project_files(&root, 0, 200, None).unwrap();
        assert_eq!(first.files.len(), 1);
        assert_eq!(first.files[0].path, "source.ts");
        std::fs::write(root.join("source.ts"), "changed synthetic fixture").unwrap();
        assert!(super::project_files(&root, 0, 200, Some(&first.snapshot)).is_err());
    }
}
