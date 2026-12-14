use super::*;
use tempfile::TempDir;

fn fixture() -> (WorkspaceState, TempDir, String) {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("first.txt"), b"original\r\n").unwrap();
    fs::write(directory.path().join("deleted.txt"), b"deleted original").unwrap();
    let state = WorkspaceState::new(directory.path().into());
    let workspace = directory.path().to_string_lossy().into_owned();
    create_at(&state, Some(&workspace), "review-run", None, vec!["first.txt".into(), "added.txt".into(), "deleted.txt".into()]).unwrap();
    fs::write(directory.path().join("first.txt"), b"updated\n").unwrap();
    fs::write(directory.path().join("added.txt"), b"new file").unwrap();
    fs::remove_file(directory.path().join("deleted.txt")).unwrap();
    (state, directory, workspace)
}

fn targets(state: &WorkspaceState, workspace: &str) -> Vec<CheckpointReviewTarget> {
    task_changes_at(state, workspace, Some("review-run")).unwrap().review_targets
}

#[test]
fn keeping_one_file_preserves_bytes_and_removes_only_its_recovery_entry() {
    let (state, directory, workspace) = fixture();
    let selection = targets(&state, &workspace).into_iter().filter(|target| target.path == "first.txt").collect();
    let report = review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, selection, false).unwrap();
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"updated\n");
    assert_eq!(report.paths, vec!["first.txt"]);
    assert_eq!(report.remaining.unwrap().file_count, 2);
    assert!(report.cleanup_warnings.is_empty());
    assert!(!dir_of(directory.path(), "review-run").join("files").join(content_name("first.txt")).exists());
    assert_eq!(targets(&state, &workspace).len(), 2);
}

#[test]
fn restore_all_handles_modified_created_and_deleted_files_without_git() {
    let (state, directory, workspace) = fixture();
    let report = review_at(&state, &workspace, "review-run", CheckpointReviewAction::Restore, targets(&state, &workspace), true).unwrap();
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"original\r\n");
    assert!(!directory.path().join("added.txt").exists());
    assert_eq!(fs::read(directory.path().join("deleted.txt")).unwrap(), b"deleted original");
    assert!(report.remaining.is_none());
    let completed = task_changes_at(&state, &workspace, Some("review-run")).unwrap();
    assert_eq!(completed.baseline_status, "available");
    assert_eq!(completed.recorded_files, 0);
    assert!(completed.reason.unwrap().contains("已完成审查"));
}

#[test]
fn stale_current_file_blocks_the_entire_batch_before_any_write() {
    let (state, directory, workspace) = fixture();
    let selection = targets(&state, &workspace);
    fs::write(directory.path().join("deleted.txt"), b"manual work").unwrap();
    let error = review_at(&state, &workspace, "review-run", CheckpointReviewAction::Restore, selection, true).unwrap_err();
    assert!(error.contains("查看差异后已变化"));
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"updated\n");
    assert_eq!(fs::read(directory.path().join("deleted.txt")).unwrap(), b"manual work");
    assert_eq!(targets(&state, &workspace).len(), 3);
}

#[test]
fn corrupt_later_backup_does_not_restore_an_earlier_file() {
    let (state, directory, workspace) = fixture();
    let selection = targets(&state, &workspace);
    fs::write(dir_of(directory.path(), "review-run").join("files").join(content_name("deleted.txt")), b"tampered").unwrap();
    let error = review_at(&state, &workspace, "review-run", CheckpointReviewAction::Restore, selection, true).unwrap_err();
    assert!(error.contains("备份校验失败"));
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"updated\n");
}

#[test]
fn invalid_duplicates_unknown_and_changed_baselines_are_rejected() {
    let (state, _directory, workspace) = fixture();
    let selection = targets(&state, &workspace);
    for (items, all) in [(vec![], false), (vec![selection[0].clone(), selection[0].clone()], false), (vec![selection[0].clone()], true)] {
        assert!(review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, items, all).is_err());
    }
    let mut invalid = selection[0].clone();
    invalid.path = "../outside.txt".into();
    assert!(review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, vec![invalid], false).is_err());
    let mut changed = selection[0].clone();
    changed.before_fingerprint = "missing".into();
    assert!(review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, vec![changed], false).unwrap_err().contains("快照已变化"));
    assert!(review_at(&state, &workspace, "../bad", CheckpointReviewAction::Keep, selection, false).is_err());
}

#[test]
fn keeping_every_file_persists_completion_and_cannot_be_undone_again() {
    let (state, directory, workspace) = fixture();
    let old = targets(&state, &workspace);
    review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, old.clone(), true).unwrap();
    assert!(review_at(&state, &workspace, "review-run", CheckpointReviewAction::Restore, old, true).is_err());
    let reopened = WorkspaceState::new(directory.path().into());
    assert!(targets(&reopened, &workspace).is_empty());
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"updated\n");
    assert!(directory.path().join("added.txt").exists());
}

#[test]
fn unchanged_and_empty_files_have_distinct_review_fingerprints() {
    let (state, directory, workspace) = fixture();
    fs::write(directory.path().join("first.txt"), b"original\r\n").unwrap();
    fs::write(directory.path().join("added.txt"), b"").unwrap();
    let report = task_changes_at(&state, &workspace, Some("review-run")).unwrap();
    assert_eq!(report.unchanged_files, 1);
    assert_eq!(report.review_targets.len(), 3);
    assert_ne!(report.review_targets.iter().find(|target| target.path == "added.txt").unwrap().current_fingerprint, "missing");
    review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, report.review_targets, true).unwrap();
}

#[test]
fn hardlinked_targets_and_index_temporary_files_are_not_written() {
    let (state, directory, workspace) = fixture();
    let selection = targets(&state, &workspace);
    let outside = tempfile::tempdir().unwrap();
    fs::hard_link(directory.path().join("first.txt"), outside.path().join("alias.txt")).unwrap();
    assert!(review_at(&state, &workspace, "review-run", CheckpointReviewAction::Restore, selection, true).unwrap_err().contains("硬链接"));
    fs::remove_file(outside.path().join("alias.txt")).unwrap();
    let selection = targets(&state, &workspace);
    fs::hard_link(directory.path().join("first.txt"), dir_of(directory.path(), "review-run").join("index.json.tmp")).unwrap();
    assert!(review_at(&state, &workspace, "review-run", CheckpointReviewAction::Keep, selection, true).is_err());
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"updated\n");
}

#[test]
fn a_late_file_change_reports_partial_restoration_and_preserves_recovery_records() {
    let (state, directory, workspace) = fixture();
    let selection = targets(&state, &workspace);
    let root = state.root_for(Some(&workspace)).unwrap();
    let index = checked_index(&root, "review-run").unwrap();
    let prepared = prepare_targets(&root, &index, &selection).unwrap();
    fs::write(directory.path().join("added.txt"), b"late manual work").unwrap();
    let error = apply_prepared(&root, &prepared, CheckpointReviewAction::Restore).unwrap_err();
    assert!(error.contains("已有 1 个文件恢复"));
    assert!(error.contains("回滚记录和备份仍保留"));
    assert_eq!(fs::read(directory.path().join("first.txt")).unwrap(), b"original\r\n");
    assert_eq!(fs::read(directory.path().join("added.txt")).unwrap(), b"late manual work");
    assert_eq!(targets(&state, &workspace).len(), 3);
    assert!(dir_of(directory.path(), "review-run").join("files").join(content_name("first.txt")).exists());
}
