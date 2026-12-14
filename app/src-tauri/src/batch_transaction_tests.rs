use super::*;
use std::fs;

#[test]
fn raw_byte_candidates_are_not_deletions_and_rollback_restores_legacy_bytes() {
    let directory=tempfile::tempdir().unwrap();let root=directory.path().canonicalize().unwrap();
    let before=crate::encoded_text::write_bytes(None,"中文=old\r\n",Some("gb18030"),None,4096).unwrap();
    let after=crate::encoded_text::replace_bytes(&before,"old","new",false,Some("gb18030"),None,4096).unwrap().0;
    fs::write(root.join("legacy.txt"),&before).unwrap();
    let change=FileChange::from_bytes("legacy.txt".into(),Some(after.clone()),refactor_fs::fingerprint(Some(&before)));
    assert!(change.content_base64.is_some());assert_eq!(change.after_bytes().unwrap(),Some(after.clone()));
    let plan=BatchPlan{id:refactor_store::new_id("raw"),label:"旧编码原始字节".into(),changes:vec![change]};
    let report=execute(&root,plan,&mut |_|Ok(())).unwrap();assert_eq!(report.status,"committed");assert_eq!(fs::read(root.join("legacy.txt")).unwrap(),after);
    rollback(&root,&report.id,&mut |_|Ok(())).unwrap();assert_eq!(fs::read(root.join("legacy.txt")).unwrap(),before);
    let ambiguous=FileChange{path:"new.txt".into(),content:Some("text".into()),content_base64:Some("eA==".into()),expected_hash:"missing".into()};
    assert!(ambiguous.after_bytes().is_err());
    assert_eq!(FileChange::from_bytes("empty".into(),Some(Vec::new()),"missing".into()).after_bytes().unwrap(),Some(Vec::new()));
    assert_eq!(FileChange::from_bytes("deleted".into(),None,"missing".into()).after_bytes().unwrap(),None);
}

fn plan(root: &Path, count: usize) -> BatchPlan {
    let changes = (0..count).map(|position| {
        let path = format!("module{position}.ts");
        let bytes = format!("\u{feff}export const config{position} = '原值';\r\n").into_bytes();
        fs::write(root.join(&path), &bytes).unwrap();
        FileChange { path, content_base64:None, content: Some(format!("export const settings{position} = 2;\n")),
            expected_hash: refactor_fs::fingerprint(Some(&bytes)) }
    }).collect();
    BatchPlan { id: refactor_store::new_id("batch"), label: "十五文件重命名".into(), changes }
}

#[test]
fn fifteen_files_commit_and_restore_exact_original_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let plan = plan(&root, 15);
    let originals: Vec<_> = plan.changes.iter().map(|change| fs::read(root.join(&change.path)).unwrap()).collect();
    let mut events = Vec::new();
    let result = execute(&root, plan.clone(), &mut |event| { events.push(event.clone()); Ok(()) }).unwrap();
    assert_eq!(result.status, "committed");
    assert_eq!(result.changed.len(), 15);
    assert_eq!(events.last().unwrap().completed, 15);
    assert_eq!(list(&root).unwrap()[0].status, "committed");
    let restored = rollback(&root, &plan.id, &mut |_| Ok(())).unwrap();
    assert_eq!(restored.reverted.len(), 15);
    for (change, original) in plan.changes.iter().zip(originals) {
        assert_eq!(fs::read(root.join(&change.path)).unwrap(), original);
    }
    assert!(rollback(&root, &plan.id, &mut |_| Ok(())).unwrap().reverted.is_empty());
    assert!(execute(&root, plan, &mut |_| Ok(())).unwrap_err().contains("已经存在"));
}

#[test]
fn failure_at_eleventh_file_restores_ten_and_keeps_unrelated_edit() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let plan = plan(&root, 15);
    fs::write(root.join("unrelated.ts"), "用户正确改动").unwrap();
    let result = execute(&root, plan.clone(), &mut |event| {
        if event.phase == "applying" && event.completed == 10 { return Err("第11个失败".into()); }
        Ok(())
    }).unwrap();
    assert_eq!(result.status, "rolled_back");
    assert_eq!(result.reverted.len(), 10);
    assert_eq!(result.error.as_deref(), Some("第11个失败"));
    for change in &plan.changes {
        assert_eq!(refactor_fs::fingerprint(refactor_fs::read_file(&root, &change.path).unwrap().as_deref()), change.expected_hash);
    }
    assert_eq!(fs::read_to_string(root.join("unrelated.ts")).unwrap(), "用户正确改动");
}

#[test]
fn cancellation_restores_new_files_by_removing_only_owned_content() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let mut plan = plan(&root, 1);
    plan.changes.insert(0, FileChange { path: "new/module.ts".into(), content_base64:None, content: Some("新增".into()), expected_hash: "missing".into() });
    let result = execute(&root, plan, &mut |event| {
        if event.phase == "applying" && event.completed == 1 { return Err("父任务取消".into()); }
        Ok(())
    }).unwrap();
    assert_eq!(result.status, "rolled_back");
    assert_eq!(result.reverted, ["new/module.ts"]);
    assert!(!root.join("new/module.ts").exists());
}

#[test]
fn stale_preimage_rejects_entire_batch_before_any_write() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let plan = plan(&root, 15);
    fs::write(root.join("module14.ts"), "第三方新改动").unwrap();
    assert!(execute(&root, plan.clone(), &mut |_| Ok(())).unwrap_err().contains("过期"));
    assert_eq!(refactor_fs::fingerprint(refactor_fs::read_file(&root, "module0.ts").unwrap().as_deref()), plan.changes[0].expected_hash);
    assert_eq!(fs::read_to_string(root.join("module14.ts")).unwrap(), "第三方新改动");
}

#[test]
fn concurrent_changes_are_not_overwritten_or_reported_as_rolled_back() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let plan = plan(&root, 3);
    let result = execute(&root, plan, &mut |event| {
        if event.phase == "applying" && event.completed == 1 {
            fs::write(root.join("module0.ts"), "并发修改必须保留").unwrap();
            return Err("强制失败".into());
        }
        Ok(())
    }).unwrap();
    assert_eq!(result.status, "recovery_required");
    assert_eq!(result.conflicts, ["module0.ts"]);
    assert!(result.reverted.is_empty());
    assert_eq!(fs::read_to_string(root.join("module0.ts")).unwrap(), "并发修改必须保留");
}

#[test]
fn final_external_change_cannot_be_reported_as_committed() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let plan = plan(&root, 2);
    let result = execute(&root, plan, &mut |event| {
        if event.phase == "applying" && event.completed == 2 { fs::write(root.join("module0.ts"), "外部修改").unwrap(); }
        Ok(())
    }).unwrap();
    assert_eq!(result.status, "recovery_required");
}

#[test]
fn invalid_paths_aliases_and_duplicate_targets_are_rejected() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    for path in ["../escape", "C:/outside", "/outside", ".git/config", ".codeghost/x", "A\\B", "con.txt", "x.", "a//b", "x\n"] {
        let plan = BatchPlan { id: refactor_store::new_id("invalid"), label: "非法".into(),
            changes: vec![FileChange { path: path.into(), content_base64:None, content: Some("禁止".into()), expected_hash: "missing".into() }] };
        assert!(execute(&root, plan, &mut |_| Ok(())).is_err(), "{path}");
    }
    let mut plan = plan(&root, 1);
    plan.changes.push(plan.changes[0].clone());
    assert!(execute(&root, plan, &mut |_| Ok(())).unwrap_err().contains("重复"));
}

#[test]
fn hardlinks_and_corrupt_snapshots_are_refused() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("original"), "原始").unwrap();
    fs::hard_link(root.join("original"), root.join("linked")).unwrap();
    assert!(refactor_fs::read_file(&root, "linked").unwrap_err().contains("硬链接"));
    let plan = plan(&root, 2);
    execute(&root, plan.clone(), &mut |_| Ok(())).unwrap();
    let mut journal: BatchJournal = refactor_store::load(&root, "batches", &plan.id).unwrap();
    journal.files[1].before = Some("损坏base64".into());
    refactor_store::save(&root, "batches", &plan.id, &journal).unwrap();
    assert!(rollback(&root, &plan.id, &mut |_| Ok(())).is_err());
    assert_eq!(fs::read_to_string(root.join("module0.ts")).unwrap(), plan.changes[0].content.as_ref().unwrap().as_str());
}

#[test]
fn budgets_empty_batches_missing_journals_and_locks_fail_closed() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let mut plan = plan(&root, 1);
    plan.changes[0].content = Some("x".repeat(refactor_fs::MAX_FILE_BYTES + 1));
    assert!(execute(&root, plan.clone(), &mut |_| Ok(())).unwrap_err().contains("8MiB"));
    plan.changes.clear();
    assert!(execute(&root, plan, &mut |_| Ok(())).is_err());
    assert!(rollback(&root, "missing", &mut |_| Ok(())).is_err());
    assert!(refactor_store::validate_id("../outside").is_err());
    let _lock = refactor_store::lock(&root).unwrap();
    assert!(refactor_store::lock(&root).is_err());
}

#[test]
fn label_file_count_total_bytes_and_unchanged_content_are_checked_before_writes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    for label in [" ".to_string(), "字".repeat(201)] {
        let mut invalid = plan(&root, 1);
        invalid.label = label;
        assert!(execute(&root, invalid, &mut |_| Ok(())).unwrap_err().contains("1–60"));
    }
    let oversized = plan(&root, MAX_BATCH_FILES + 1);
    assert!(execute(&root, oversized, &mut |_| Ok(())).unwrap_err().contains("1–60"));
    let mut bytes = plan(&root, 5);
    for change in &mut bytes.changes { change.content = Some("x".repeat(refactor_fs::MAX_FILE_BYTES)); }
    assert!(execute(&root, bytes, &mut |_| Ok(())).unwrap_err().contains("32MiB"));
    let mut unchanged = plan(&root, 1);
    unchanged.changes[0].content = Some(fs::read_to_string(root.join("module0.ts")).unwrap());
    let report = execute(&root, unchanged.clone(), &mut |_| Ok(())).unwrap();
    assert_eq!(report.status, "committed");
    assert!(report.changed.is_empty());
    let mut journal: BatchJournal = refactor_store::load(&root, "batches", &unchanged.id).unwrap();
    journal.id = refactor_store::new_id("mismatch");
    refactor_store::save(&root, "batches", &unchanged.id, &journal).unwrap();
    assert!(rollback(&root, &unchanged.id, &mut |_| Ok(())).unwrap_err().contains("标识不匹配"));
}
