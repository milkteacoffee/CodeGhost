use super::*;
use tempfile::TempDir;

#[test]
fn change_reader_rejects_a_path_that_no_longer_matches_the_open_handle() {
    let (workspace, temp) = setup(&[("opened.txt", "opened"), ("current.txt", "current")]);
    let opened = File::open(temp.path().join("opened.txt")).unwrap();
    let path = temp.path().join("current.txt");
    let result = ensure_opened_file_matches_path(&opened, &path, &workspace.root().unwrap());
    assert!(result.is_err());
}

fn setup(files: &[(&str, &str)]) -> (WorkspaceState, TempDir) {
    let temp = TempDir::new().unwrap();
    for (path, content) in files {
        let target = temp.path().join(path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target, content).unwrap();
    }
    (WorkspaceState::new(temp.path().to_path_buf()), temp)
}

fn capture(ws: &WorkspaceState, run: &str, paths: &[&str]) {
    create_at(ws, None, run, None, paths.iter().map(|path| (*path).into()).collect()).unwrap();
}

fn changes(ws: &WorkspaceState, temp: &TempDir, run: Option<&str>) -> Result<TaskChangesReport> {
    task_changes_at(ws, temp.path().to_str().unwrap(), run)
}

#[test]
fn task_changes_non_git_added_modified_deleted_and_read_only() {
    let (ws, temp) = setup(&[
        ("modified.txt", "top\nold\nkeep\nlast\n"),
        ("deleted.txt", "deleted\n"), ("same.txt", "same\n"),
    ]);
    capture(&ws, "run", &["modified.txt", "deleted.txt", "same.txt", "added.txt", "empty.txt", "absent.txt"]);
    let index_before = fs::read(dir_of(temp.path(), "run").join("index.json")).unwrap();
    fs::write(temp.path().join("modified.txt"), "top\nnew\nkeep\nextra\nlast\n").unwrap();
    fs::remove_file(temp.path().join("deleted.txt")).unwrap();
    fs::write(temp.path().join("added.txt"), "new one\nnew two").unwrap();
    fs::write(temp.path().join("empty.txt"), "").unwrap();
    let report = changes(&ws, &temp, Some("run")).unwrap();
    assert_eq!(report.baseline_status, "available");
    assert_eq!(report.comparison, "checkpoint-to-current");
    assert_eq!(report.coverage, "recorded-paths-only");
    assert_eq!((report.recorded_files, report.compared_files, report.unchanged_files), (6, 6, 2));
    assert_eq!((report.additions, report.deletions), (4, 2));
    assert!(report.counts_exact && !report.truncated);
    assert_eq!(report.files.len(), 4);
    let modified = &report.files[0];
    assert_eq!(modified.status, TaskChangeStatus::Modified);
    assert_eq!((modified.additions, modified.deletions), (Some(2), Some(1)));
    assert_eq!(modified.before.as_deref(), Some("top\nold\nkeep\nlast\n"));
    assert_eq!(report.files[1].status, TaskChangeStatus::Deleted);
    assert!(report.files[1].after.is_none());
    assert_eq!(report.files[2].status, TaskChangeStatus::Added);
    assert!(report.files[2].before.is_none());
    assert_eq!(report.files[3].after.as_deref(), Some(""));
    assert_eq!(index_before, fs::read(dir_of(temp.path(), "run").join("index.json")).unwrap());
    assert_eq!(fs::read_to_string(temp.path().join("modified.txt")).unwrap(), "top\nnew\nkeep\nextra\nlast\n");
    // Review did not consume/modify undo preimages or their format.
    restore_at(&ws, None, "run", None).unwrap();
    assert_eq!(fs::read_to_string(temp.path().join("modified.txt")).unwrap(), "top\nold\nkeep\nlast\n");
    assert!(!temp.path().join("added.txt").exists());
}

#[test]
fn task_changes_requires_selected_run_and_compares_current_not_historical_after() {
    let (ws, temp) = setup(&[("a.txt", "first\n")]);
    capture(&ws, "first-run", &["a.txt"]);
    fs::write(temp.path().join("a.txt"), "second\n").unwrap();
    capture(&ws, "second-run", &["a.txt"]);
    fs::write(temp.path().join("a.txt"), "current\n").unwrap();
    let missing = changes(&ws, &temp, None).unwrap();
    assert_eq!(missing.baseline_status, "missing");
    assert!(!missing.counts_exact && missing.reason.is_some());
    assert_eq!(changes(&ws, &temp, Some("unknown")).unwrap().baseline_status, "missing");
    let first = changes(&ws, &temp, Some("first-run")).unwrap();
    assert_eq!(first.files[0].before.as_deref(), Some("first\n"));
    assert_eq!(first.files[0].after.as_deref(), Some("current\n"));
    assert_eq!(changes(&ws, &temp, Some("second-run")).unwrap().files[0].before.as_deref(), Some("second\n"));
    assert!(task_changes_at(&ws, "", Some("first-run")).is_err());
    assert!(changes(&ws, &temp, Some("../escape")).is_err());
    let mut empty = read_index(temp.path(), "first-run").unwrap();
    empty.entries.clear();
    write_index(temp.path(), &empty).unwrap();
    let missing = changes(&ws, &temp, Some("first-run")).unwrap();
    assert_eq!(missing.baseline_status, "missing");
    assert!(!missing.counts_exact && missing.reason.is_some());
}

#[test]
fn task_changes_appended_capture_keeps_original_baseline() {
    let (ws, temp) = setup(&[("a.txt", "first"), ("b.txt", "before")]);
    capture(&ws, "run", &["a.txt"]);
    fs::write(temp.path().join("a.txt"), "middle").unwrap();
    capture(&ws, "run", &["a.txt", "b.txt"]);
    fs::write(temp.path().join("a.txt"), "current").unwrap();
    let report = changes(&ws, &temp, Some("run")).unwrap();
    assert_eq!(report.files[0].before.as_deref(), Some("first"));
    assert_eq!(report.unchanged_files, 1);
}

#[test]
fn task_changes_missing_corrupt_and_binary_contents_are_explicit() {
    let (ws, temp) = setup(&[("missing.txt", "before"), ("corrupt.txt", "before"), ("binary.dat", "before")]);
    capture(&ws, "run", &["missing.txt", "corrupt.txt", "binary.dat"]);
    let stored = dir_of(temp.path(), "run").join("files");
    fs::remove_file(stored.join(content_name("missing.txt"))).unwrap();
    fs::write(stored.join(content_name("corrupt.txt")), "tamper").unwrap();
    fs::write(temp.path().join("binary.dat"), [0, 255, 1]).unwrap();
    let report = changes(&ws, &temp, Some("run")).unwrap();
    assert!(!report.counts_exact);
    assert_eq!(report.compared_files, 0);
    assert_eq!(report.files.len(), 3);
    for file in &report.files {
        assert_eq!(file.status, TaskChangeStatus::Unavailable);
        assert!(file.reason.is_some() && file.additions.is_none() && file.deletions.is_none());
    }
}

#[test]
fn task_changes_enforces_byte_line_file_and_total_budgets() {
    let (ws, temp) = setup(&[("large.txt", "small"), ("lines.txt", "small")]);
    capture(&ws, "run", &["large.txt", "lines.txt"]);
    fs::write(temp.path().join("large.txt"), "x".repeat(MAX_CHANGE_BYTES + 1)).unwrap();
    fs::write(temp.path().join("lines.txt"), "x\n".repeat(MAX_CHANGE_LINES + 1)).unwrap();
    let report = changes(&ws, &temp, Some("run")).unwrap();
    assert!(report.truncated && !report.counts_exact);
    assert!(report.files.iter().all(|file| file.truncated && file.before.is_none() && file.after.is_none()));

    let names: Vec<_> = (0..MAX_CHANGE_FILES + 1).map(|i| format!("file{i}.txt")).collect();
    create_at(&ws, None, "many", None, names.clone()).unwrap();
    for name in &names { fs::write(temp.path().join(name), "x").unwrap(); }
    let report = changes(&ws, &temp, Some("many")).unwrap();
    assert_eq!(report.recorded_files, MAX_CHANGE_FILES + 1);
    assert_eq!(report.files.len(), MAX_CHANGE_FILES);
    assert!(report.truncated && !report.counts_exact && report.reason.is_some());

    let budget_names: Vec<_> = (0..20).map(|i| format!("budget{i}.txt")).collect();
    for name in &budget_names { fs::write(temp.path().join(name), "a".repeat(MAX_CHANGE_BYTES)).unwrap(); }
    create_at(&ws, None, "budget", None, budget_names.clone()).unwrap();
    for name in &budget_names { fs::write(temp.path().join(name), "b".repeat(MAX_CHANGE_BYTES)).unwrap(); }
    let report = changes(&ws, &temp, Some("budget")).unwrap();
    assert!(report.truncated && !report.counts_exact);
    let returned: usize = report.files.iter().map(|file| file.before.as_ref().map_or(0, String::len) + file.after.as_ref().map_or(0, String::len)).sum();
    assert!(returned <= MAX_CHANGE_TOTAL);
    assert!(report.files.iter().any(|file| file.status == TaskChangeStatus::Unavailable));
}

#[test]
fn task_changes_rejects_tampered_paths_and_workspace_identity() {
    let (ws, temp) = setup(&[("a.txt", "before")]);
    capture(&ws, "run", &["a.txt"]);
    let original = read_index(temp.path(), "run").unwrap();
    for path in ["../outside.txt", "/absolute.txt", "C:/outside.txt", "a:stream", ".codeghost/checkpoints/run/index.json"] {
        let mut index = original.clone();
        index.entries[0].path = path.into();
        write_index(temp.path(), &index).unwrap();
        assert!(changes(&ws, &temp, Some("run")).is_err(), "{path}");
    }
    let mut index = original.clone();
    index.workspace_identity = "different".into();
    write_index(temp.path(), &index).unwrap();
    assert!(changes(&ws, &temp, Some("run")).is_err());
    let other = TempDir::new().unwrap();
    assert!(task_changes_at(&ws, other.path().to_str().unwrap(), Some("run")).is_err());
    fs::write(dir_of(temp.path(), "run").join("index.json"), "{invalid").unwrap();
    assert!(changes(&ws, &temp, Some("run")).is_err());
}

#[test]
fn task_changes_line_counts_preserve_middle_context_and_bound_cpu() {
    let mut work = MAX_CHANGE_WORK;
    assert_eq!(change_counts("a\nb\nc\nd\n", "a\nx\nc\ny\nd\n", &mut work), Some((2, 1)));
    assert_eq!(change_counts("line", "line\n", &mut work), Some((1, 1)));
    assert_eq!(change_counts("", "one\ntwo\n", &mut work), Some((2, 0)));
    assert_eq!(change_counts("a\r\n", "a\n", &mut work), Some((1, 1)));
    assert_eq!(change_counts("a\nb\n", "x\ny\n", &mut 3), None);
}

#[test]
fn task_changes_large_file_small_edit_is_checked_without_relaxing_budgets() {
    let original = (0..5_000).map(|n| format!("line{n}\n")).collect::<String>();
    let (ws, temp) = setup(&[("large.ts", &original)]);
    capture(&ws, "small-edit", &["large.ts"]);
    let changed = original.replace("line2500\n", "changed2500\n");
    fs::write(temp.path().join("large.ts"), &changed).unwrap();
    let report = changes(&ws, &temp, Some("small-edit")).unwrap();
    assert_eq!(report.compared_files, 1);
    assert!(report.counts_exact && !report.truncated);
    assert_eq!((report.additions, report.deletions), (1, 1));
    assert_eq!(report.review_targets.len(), 1);
    assert_eq!(report.files[0].after.as_deref(), Some(changed.as_str()));
    let mut work = MAX_CHANGE_WORK;
    assert_eq!(change_counts(&"old\n".repeat(MAX_CHANGE_LINES + 1), &"new\n".repeat(MAX_CHANGE_LINES + 1), &mut work), None);
    assert_eq!(change_counts("a\nb\n", "x\ny\n", &mut 3), None);
}

#[cfg(unix)]
#[test]
fn task_changes_rejects_links_in_current_paths_and_checkpoint_storage() {
    use std::os::unix::fs::symlink;
    let (ws, temp) = setup(&[("nested/a.txt", "before")]);
    capture(&ws, "run", &["nested/a.txt"]);
    let outside = TempDir::new().unwrap();
    fs::write(outside.path().join("a.txt"), "outside").unwrap();
    fs::remove_dir_all(temp.path().join("nested")).unwrap();
    symlink(outside.path(), temp.path().join("nested")).unwrap();
    assert!(changes(&ws, &temp, Some("run")).is_err());
    fs::remove_file(temp.path().join("nested")).unwrap();
    fs::create_dir(temp.path().join("nested")).unwrap();
    let store = dir_of(temp.path(), "run");
    fs::remove_dir_all(&store).unwrap();
    symlink(outside.path(), store).unwrap();
    assert!(changes(&ws, &temp, Some("run")).is_err());
}

#[cfg(windows)]
#[test]
fn task_changes_rejects_checkpoint_directory_junction() {
    let (ws, temp) = setup(&[("a.txt", "before")]);
    capture(&ws, "run", &["a.txt"]);
    let outside = TempDir::new().unwrap();
    let store = dir_of(temp.path(), "run");
    fs::remove_dir_all(&store).unwrap();
    let store_arg = store.to_string_lossy().replace('/', "\\");
    let outside_arg = outside.path().to_string_lossy().replace('/', "\\");
    let status = std::process::Command::new("cmd").args(["/D", "/C", "mklink", "/J"])
        .arg(&store_arg).arg(&outside_arg).status().unwrap();
    assert!(status.success());
    let rejected = changes(&ws, &temp, Some("run")).is_err();
    fs::remove_dir(&store).unwrap();
    assert!(rejected);
}
