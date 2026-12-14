use super::*;
use std::{fs, path::Path};

fn quiet_index(root: &Path) -> IndexState {
    let index = IndexState::default();
    index.refresh(root).unwrap();
    index.with_index(root, false, |workspace| {
        workspace.silence_watcher_for_test();
        Ok(())
    }).unwrap();
    index
}

fn rewrite_same_metadata(path: &Path, content: &[u8]) {
    let metadata = fs::metadata(path).unwrap();
    let modified = metadata.modified().unwrap();
    assert_eq!(metadata.len(), content.len() as u64);
    fs::write(path, content).unwrap();
    fs::File::options().write(true).open(path).unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    let after = fs::metadata(path).unwrap();
    assert_eq!(metadata.len(), after.len());
    assert_eq!(modified, after.modified().unwrap());
}

#[test]
fn search_checks_content_when_notifications_and_metadata_do_not_change() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    let index = quiet_index(root);
    assert_eq!(index.search_code_with_refresh(root, "cedarKey", "", 10, true).unwrap().total, 1);
    rewrite_same_metadata(&source, b"export function quartzId() {}\n");
    assert_eq!(index.search_code_with_refresh(root, "cedarKey", "", 10, true).unwrap().total, 0);
    let current = index.search_code_with_refresh(root, "quartzId", "", 10, true).unwrap();
    assert_eq!(current.total, 1);
    assert!(current.items[0].snippet.contains("quartzId"));
}

#[test]
fn search_discovers_new_sources_without_a_notification() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("first.ts"), "export const oldEntry = 1;\n").unwrap();
    let index = quiet_index(root);
    fs::write(root.join("second.ts"), "export const heliotrope = 2;\n").unwrap();
    let page = index.search_code_with_refresh(root, "heliotrope", "", 10, true).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].relative_path, "second.ts");
    assert_eq!(page.index.files, 2);
}

#[test]
fn search_removes_deleted_sources_instead_of_returning_a_stale_hit_error() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export const removedValue = 1;\n").unwrap();
    let index = quiet_index(root);
    fs::remove_file(source).unwrap();
    let page = index.search_code_with_refresh(root, "removedValue", "", 10, true).unwrap();
    assert_eq!((page.total, page.items.len(), page.omitted), (0, 0, 0));
    assert_eq!(page.index.files, 0);
}

#[test]
fn search_updates_path_prefix_membership_after_an_unreported_rename() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("lib")).unwrap();
    fs::write(root.join("src/auth.ts"), "export const movedValue = 1;\n").unwrap();
    let index = quiet_index(root);
    fs::rename(root.join("src/auth.ts"), root.join("lib/auth.ts")).unwrap();
    assert_eq!(index.search_code_with_refresh(root, "movedValue", "src", 10, true).unwrap().total, 0);
    let page = index.search_code_with_refresh(root, "movedValue", "lib", 10, true).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].relative_path, "lib/auth.ts");
}

#[test]
fn search_rechecks_ignore_rules_without_a_source_edit_or_notification() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("auth.ts"), "export const hiddenValue = 1;\n").unwrap();
    let index = quiet_index(root);
    fs::write(root.join(".gitignore"), "auth.ts\n").unwrap();
    assert_eq!(index.search_code_with_refresh(root, "hiddenValue", "", 10, true).unwrap().total, 0);
    fs::write(root.join(".gitignore"), "").unwrap();
    assert_eq!(index.search_code_with_refresh(root, "hiddenValue", "", 10, true).unwrap().total, 1);
}

#[test]
fn search_reports_invalid_utf8_and_discards_old_terms_without_notification() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    let content = b"export const invalidValue = 1;\n";
    fs::write(&source, content).unwrap();
    let index = quiet_index(root);
    rewrite_same_metadata(&source, &vec![255; content.len()]);
    let page = index.search_code_with_refresh(root, "invalidValue", "", 10, true).unwrap();
    assert_eq!((page.total, page.index.files), (0, 0));
    assert_eq!(page.index.scan.unreadable, 1);
    assert!(!page.index.warnings.is_empty());
}

fn source_index(root: &Path) -> crate::workspace_index::WorkspaceIndex {
    let mut index = crate::workspace_index::WorkspaceIndex::open(root.canonicalize().unwrap()).unwrap();
    index.sync(true).unwrap();
    index.silence_watcher_for_test();
    index
}

#[test]
fn snippet_rejects_same_metadata_content_drift_and_recovers_on_next_sync() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    let mut index = source_index(root);
    assert_eq!(index.symbols_page("cedarKey", 10).unwrap().total, 1);
    rewrite_same_metadata(&source, b"export function quartzId() {}\n");
    let error = search_page(&mut index, "cedarKey", "", 10, false).err().unwrap();
    assert!(error.contains("不能返回陈旧或混合片段"));
    assert!(error.contains("源码已偏离索引快照"));
    assert!(!index.query_cache_is_current());
    index.sync(false).unwrap();
    assert_eq!(search_page(&mut index, "cedarKey", "", 10, false).unwrap().total, 0);
    assert_eq!(search_page(&mut index, "quartzId", "", 10, false).unwrap().total, 1);
}

#[test]
fn snippet_rejects_size_metadata_deletion_and_non_utf8_drift() {
    for mode in ["size", "metadata", "delete", "utf8"] {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let source = root.join("auth.ts");
        let content = b"export const cedarKey = 1;\n";
        fs::write(&source, content).unwrap();
        let mut index = source_index(root);
        match mode {
            "size" => fs::write(&source, "export const cedarKey = 1000;\n").unwrap(),
            "metadata" => {
                let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1000);
                fs::File::options().write(true).open(&source).unwrap()
                    .set_times(fs::FileTimes::new().set_modified(time)).unwrap();
            }
            "delete" => fs::remove_file(&source).unwrap(),
            "utf8" => rewrite_same_metadata(&source, &vec![255; content.len()]),
            _ => unreachable!(),
        }
        assert!(search_page(&mut index, "cedarKey", "", 10, false).is_err(), "{mode}");
        assert!(!index.query_cache_is_current(), "{mode}");
    }
}

#[test]
fn snippet_never_reads_a_path_outside_the_indexed_sources() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("auth.ts"), "const cedarKey = 1;\n").unwrap();
    let mut index = source_index(directory.path());
    for relative in ["missing.ts", "../outside.ts", "C:/outside.ts"] {
        assert!(index.read_indexed_source(relative).is_err());
    }
}

#[test]
fn search_rejects_a_different_index_commit_even_for_zero_hits() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("auth.ts"), "const cedarKey = 1;\n").unwrap();
    let mut index = source_index(directory.path());
    index.engine.remove("auth.ts").unwrap();
    index.engine.commit().unwrap();
    let error = search_page(&mut index, "unmatchedquartz", "", 10, false).err().unwrap();
    assert!(error.contains("索引提交点已变更"));
    assert!(!index.query_cache_is_current());
    index.engine.release_writer().unwrap();
    index.sync(false).unwrap();
    assert_eq!(search_page(&mut index, "cedarKey", "", 10, false).unwrap().total, 1);
}

#[test]
fn search_rejects_unreadable_commit_metadata_without_resetting_user_sources() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("auth.ts");
    let content = "const cedarKey = 1;\n";
    fs::write(&source, content).unwrap();
    let mut index = source_index(directory.path());
    let metadata = directory.path().join(".codeghost/index/code-v1/meta.json");
    let saved = fs::read(&metadata).unwrap();
    fs::write(&metadata, "invalid-json").unwrap();
    assert!(search_page(&mut index, "cedarKey", "", 10, false).is_err());
    assert!(!index.query_cache_is_current());
    assert_eq!(fs::read_to_string(source).unwrap(), content);
    fs::write(metadata, saved).unwrap();
}

#[test]
fn search_preserves_limits_omissions_prefixes_and_complete_scan_status() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("src-extra")).unwrap();
    for number in 0..4 {
        fs::write(root.join(format!("src/{number}.ts")), "const heliotrope = 1;\n").unwrap();
    }
    fs::write(root.join("src-extra/other.ts"), "const heliotrope = 2;\n").unwrap();
    let index = quiet_index(root);
    let first = index.search_code_with_refresh(root, "heliotrope", "src", 2, true).unwrap();
    assert_eq!((first.total, first.items.len(), first.omitted), (4, 2, 2));
    assert_eq!((first.index.files, first.index.changed_files), (5, 0));
    assert!(first.items.iter().all(|item| item.relative_path.starts_with("src/")));
    let current = index.search_code_with_refresh(root, "heliotrope", "src", 2, true).unwrap();
    assert_eq!(current.index.snapshot_revision, first.index.snapshot_revision);
    assert_eq!(serde_json::to_value(&current.items).unwrap(), serde_json::to_value(&first.items).unwrap());
    assert!(current.note.contains("不是多文件原子快照"));
}

#[test]
fn snippets_keep_unicode_character_and_line_omissions_honest() {
    let words = HashSet::from(["heliotrope".to_string()]);
    let text = format!("header\n{}\nheliotrope\nafter\ntail\nlast\n", "中".repeat(1400));
    let result = snippet("auth.ts", 1.5, &text, &words);
    assert_eq!((result.line, result.end_line, result.omitted_lines), (1, 5, 1));
    assert_eq!(result.snippet.chars().count(), 1200);
    assert!(result.omitted_chars > 200);
    assert_eq!(result.score, 1.5);
    let empty = snippet("empty.ts", 0.0, "", &HashSet::new());
    assert_eq!((empty.end_line, empty.omitted_lines, empty.omitted_chars), (0, 0, 0));
    assert!(empty.snippet.is_empty());
}

#[test]
fn default_fast_search_refuses_a_mixed_hit_and_next_query_rescans() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    let index = quiet_index(root);
    let first = index.search_code(root, "cedarKey", "", 10).unwrap();
    assert!(first.note.contains("快速模式依赖文件监听"));
    rewrite_same_metadata(&source, b"export function quartzId() {}\n");
    assert!(index.search_code(root, "cedarKey", "", 10).is_err());
    let next = index.search_code(root, "quartzId", "", 10).unwrap();
    assert_eq!(next.total, 1);
    assert!(next.items[0].snippet.contains("quartzId"));
}

#[test]
fn fast_zero_hits_disclose_the_boundary_and_explicit_refresh_finds_new_files() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("auth.ts"), "const cedarKey = 1;\n").unwrap();
    let index = quiet_index(root);
    fs::write(root.join("extra.ts"), "const heliotrope = 1;\n").unwrap();
    let fast = index.search_code(root, "heliotrope", "", 10).unwrap();
    assert_eq!(fast.total, 0);
    assert!(fast.note.contains("未报告的新增、删除或忽略变化可能尚未纳入"));
    let checked = index.search_code_with_refresh(root, "heliotrope", "", 10, true).unwrap();
    assert_eq!(checked.total, 1);
    assert!(checked.note.contains("本次已完整扫描允许范围内的源文件内容"));
}

#[test]
fn refresh_parameter_is_strictly_boolean_and_dispatches_the_requested_mode() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("auth.ts"), "const heliotrope = 1;\n").unwrap();
    let index = quiet_index(root);
    for refresh in [serde_json::json!(null), serde_json::json!(0), serde_json::json!("true")] {
        assert!(serde_json::from_value::<crate::code_intelligence::CodeRequest>(serde_json::json!({
            "operation": "search_code", "query": "heliotrope", "refresh": refresh
        })).is_err());
    }
    for refresh in [false, true] {
        let request = serde_json::from_value(serde_json::json!({
            "operation": "search_code", "query": "heliotrope", "refresh": refresh
        })).unwrap();
        let result = crate::code_intelligence::execute(&index, root, request).unwrap();
        assert_eq!(result["total"], 1);
        assert!(result["note"].as_str().unwrap().contains(if refresh { "本次已完整扫描" } else { "快速模式" }));
    }
}
