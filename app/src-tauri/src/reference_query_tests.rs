use crate::indexer::IndexState;
use std::{fs, path::Path};

fn scans(state: &IndexState, root: &Path) -> usize {
    state
        .with_index(root, false, |index| Ok(index.reference_scans))
        .unwrap()
}

fn fixture() -> (tempfile::TempDir, std::path::PathBuf, IndexState) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(
        root.join("alpha.ts"),
        "export function alpha() {}
alpha(); alpha();
",
    )
    .unwrap();
    let state = IndexState::default();
    state.refresh(&root).unwrap();
    (directory, root, state)
}

#[test]
fn stable_references_reuse_page_but_refresh_status() {
    let (_directory, root, state) = fixture();
    let first = state.references_page(&root, " alpha ", 1).unwrap();
    assert_eq!((first.total, first.items.len(), first.omitted), (3, 1, 2));
    assert!(first.items[0].is_definition);
    state.add_note_for_test(&root, "fresh reference status".into());
    let second = state.references_page(&root, "alpha", 1).unwrap();
    assert_eq!(
        serde_json::to_value(&first.items).unwrap(),
        serde_json::to_value(&second.items).unwrap()
    );
    assert_eq!(second.index.changed_files, 0);
    assert!(second
        .index
        .warnings
        .iter()
        .any(|note| note == "fresh reference status"));
    assert_eq!(
        scans(&state, &root),
        1,
        "unchanged references should not enumerate identifiers twice"
    );
}

#[test]
fn reference_limits_and_case_keep_separate_cache_entries() {
    let (_directory, root, state) = fixture();
    assert_eq!(
        state
            .references_page(&root, "alpha", 1)
            .unwrap()
            .items
            .len(),
        1
    );
    assert_eq!(
        state
            .references_page(&root, "alpha", 2)
            .unwrap()
            .items
            .len(),
        2
    );
    assert_eq!(state.references_page(&root, "ALPHA", 2).unwrap().total, 0);
    assert_eq!(
        state
            .references_page(&root, "alpha", 0)
            .unwrap()
            .items
            .len(),
        1
    );
    assert_eq!(
        state
            .references_page(&root, "alpha", 2)
            .unwrap()
            .items
            .len(),
        2
    );
    assert_eq!(state.references_page(&root, "ALPHA", 2).unwrap().total, 0);
    assert_eq!(scans(&state, &root), 3);
}

#[test]
fn reference_cache_rebuilds_for_same_size_same_mtime_external_edit() {
    let (_directory, root, state) = fixture();
    let source = root.join("alpha.ts");
    let modified = fs::metadata(&source).unwrap().modified().unwrap();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 3);
    fs::write(
        &source,
        "export function omega() {}
omega(); omega();
",
    )
    .unwrap();
    fs::File::options()
        .write(true)
        .open(&source)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 0);
    assert_eq!(state.references_page(&root, "omega", 20).unwrap().total, 3);
    assert_eq!(state.references_page(&root, "omega", 20).unwrap().total, 3);
    assert_eq!(scans(&state, &root), 3);
}

#[test]
fn separate_workspaces_and_reopened_snapshots_do_not_share_reference_pages() {
    let (_directory, root, state) = fixture();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 3);
    let second = tempfile::tempdir().unwrap();
    fs::write(
        second.path().join("empty.ts"),
        "export const empty = 0;
",
    )
    .unwrap();
    assert_eq!(
        state
            .references_page(second.path(), "alpha", 20)
            .unwrap()
            .total,
        0
    );
    let reopened = IndexState::default();
    assert_eq!(
        reopened.references_page(&root, "alpha", 20).unwrap().total,
        3
    );
    assert_eq!(scans(&reopened, &root), 1);
    assert_eq!(
        reopened.references_page(&root, "alpha", 20).unwrap().total,
        3
    );
    assert_eq!(scans(&reopened, &root), 1);
}

#[test]
fn incomplete_scans_and_watcher_failure_do_not_reuse_reference_pages() {
    let (_directory, root, state) = fixture();
    state.references_page(&root, "alpha", 20).unwrap();
    fs::write(root.join("invalid.ts"), [0xff, 0xfe, 0]).unwrap();
    for _iteration in 0..2 {
        let page = state.references_page(&root, "alpha", 20).unwrap();
        assert_eq!(page.total, 3);
        assert_eq!(page.index.scan.unreadable, 1);
    }
    assert_eq!(scans(&state, &root), 3);
    fs::remove_file(root.join("invalid.ts")).unwrap();
    state.fail_watcher_for_test(&root);
    state.references_page(&root, "alpha", 20).unwrap();
    state.references_page(&root, "alpha", 20).unwrap();
    assert_eq!(scans(&state, &root), 5);
}

#[test]
fn deleted_sources_and_ignore_changes_remove_reference_pages() {
    let (_directory, root, state) = fixture();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 3);
    fs::write(
        root.join(".gitignore"),
        "alpha.ts
",
    )
    .unwrap();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 0);
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 0);
    fs::remove_file(root.join(".gitignore")).unwrap();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 3);
    fs::remove_file(root.join("alpha.ts")).unwrap();
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 0);
}

#[test]
fn textual_references_use_the_same_parsed_source_as_definition_locations() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let prefix = format!("local label = '{}'; ", "😀".repeat(320));
    let original = format!(
        "{prefix}local alpha = 1; print(alpha)
-- alpha
"
    );
    let source = root.join("source.lua");
    fs::write(&source, &original).unwrap();
    let mut index = super::WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    fs::write(
        &source,
        "local omega = 0
",
    )
    .unwrap();
    index.disable_query_caches();
    let page = index.references_page("alpha", 20).unwrap();
    assert_eq!(page.total, 3);
    assert!(page.items.iter().all(|item| item.confidence == "textual"));
    let first_line = original.lines().next().unwrap();
    let first_column = first_line[..first_line.find("alpha").unwrap()]
        .encode_utf16()
        .count()
        + 1;
    assert!(page
        .items
        .iter()
        .any(|item| item.line == 1 && item.column == first_column));
    for reference in page.items.iter().filter(|item| item.line == 1) {
        assert_eq!(
            reference.preview,
            first_line.chars().take(300).collect::<String>()
        );
        assert_eq!(
            reference.preview_omitted_chars,
            first_line.chars().count() - 300
        );
    }
    index.sync(true).unwrap();
    assert_eq!(index.references_page("alpha", 20).unwrap().total, 0);
    assert_eq!(index.references_page("omega", 20).unwrap().total, 1);
}

#[test]
fn reference_entry_eviction_and_mutated_return_values_do_not_leak() {
    let (_directory, root, state) = fixture();
    let mut first = state.references_page(&root, "alpha", 20).unwrap();
    first.items[0].preview = "caller mutation".into();
    assert_ne!(
        state.references_page(&root, "alpha", 20).unwrap().items[0].preview,
        "caller mutation"
    );
    for number in 0..32 {
        assert_eq!(
            state
                .references_page(&root, &format!("absent{number}"), 20)
                .unwrap()
                .total,
            0
        );
    }
    assert_eq!(state.references_page(&root, "alpha", 20).unwrap().total, 3);
    assert_eq!(scans(&state, &root), 34);
}

#[test]
fn parsed_snapshot_drift_and_failed_refresh_clear_reference_observations() {
    let (_directory, root, _state) = fixture();
    let mut reopened = super::WorkspaceIndex::open(root.clone()).unwrap();
    reopened.sync(true).unwrap();
    fs::write(
        root.join("alpha.ts"),
        "export function omega() {}
omega(); omega();
",
    )
    .unwrap();
    assert!(reopened.references_page("alpha", 20).is_err());
    assert!(!reopened.query_cache_is_current());
    reopened.sync(true).unwrap();
    assert_eq!(reopened.references_page("alpha", 20).unwrap().total, 0);
    assert_eq!(reopened.references_page("omega", 20).unwrap().total, 3);
    reopened.fail_refresh_for_test(true);
    assert!(reopened.sync(true).is_err());
    assert!(!reopened.query_cache_is_current());
    reopened.fail_refresh_for_test(false);
    reopened.sync(true).unwrap();
    assert_eq!(reopened.references_page("omega", 20).unwrap().total, 3);
    assert_eq!(reopened.reference_scans, 4);
}

#[test]
fn reference_validation_clamps_large_limits_and_preserves_names() {
    let (_directory, root, state) = fixture();
    assert!(state.references_page(&root, "  ", 20).is_err());
    assert!(state.references_page(&root, &"字".repeat(129), 20).is_err());
    assert_eq!(
        state
            .references_page(&root, "alpha", usize::MAX)
            .unwrap()
            .total,
        3
    );
    assert_eq!(state.references_page(&root, "alpha", 500).unwrap().total, 3);
    assert_eq!(scans(&state, &root), 1);
}

#[test]
fn repeated_reference_journeys_match_uncached_pages_without_repeating_identifier_work() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    for number in 0..100 {
        fs::write(
            root.join(format!("source{number}.ts")),
            format!(
                "export const shared = {number};\n{}",
                "use(shared);\n".repeat(20)
            ),
        )
        .unwrap();
    }
    let mut index = super::WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    let mut baseline = Vec::new();
    let baseline_start = std::time::Instant::now();
    for _round in 0..4 {
        index.sync(true).unwrap();
        index.reference_query_cache.clear();
        let page = index.references_page("shared", 50).unwrap();
        assert_eq!(
            (page.total, page.items.len(), page.omitted),
            (2100, 50, 2050)
        );
        baseline.push(serde_json::to_value(page.items).unwrap());
    }
    let baseline_ms = baseline_start.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(index.reference_scans, 4);
    index.reference_query_cache.clear();
    let cached_start = std::time::Instant::now();
    for expected in baseline {
        index.sync(true).unwrap();
        let page = index.references_page("shared", 50).unwrap();
        assert_eq!(
            (page.total, page.items.len(), page.omitted),
            (2100, 50, 2050)
        );
        assert_eq!(serde_json::to_value(page.items).unwrap(), expected);
    }
    assert_eq!(index.reference_scans, 5);
    println!("REFERENCE_EVIDENCE files=100 rounds=4 total=2100 retained=50 omitted=2050 baseline_scans=4 cached_scans=1 baseline_ms={baseline_ms:.4} cached_ms={:.4}; synthetic filesystem; includes full freshness scans, not host/Provider savings", cached_start.elapsed().as_secs_f64() * 1000.0);
}
