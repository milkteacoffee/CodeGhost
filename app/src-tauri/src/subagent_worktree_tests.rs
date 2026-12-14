use super::*;

#[test]
fn managed_worktree_snapshots_bind_the_registered_branch_and_both_pointers() {
    use crate::workspace_changes::WorkspaceSnapshot;
    for branched in [false, true] {
        let directory = repository();
        let root = directory.path().canonicalize().unwrap();
        let mut isolation = begin_with_mode(&root, "验证工作树", vec!["src/a.ts".into()], branched).unwrap();
        let path = PathBuf::from(&isolation.path);
        let snapshot = WorkspaceSnapshot::capture(&path);
        assert!(!snapshot.code_version().unwrap().branch_unverified);
        crate::verification_worktree::unregister(&path);
        assert!(snapshot.code_version().is_none());
        assert!(WorkspaceSnapshot::capture(&path).code_version().unwrap().branch_unverified);
        inspect(&root, &isolation.id).unwrap();
        assert!(!WorkspaceSnapshot::capture(&path).code_version().unwrap().branch_unverified);
        let admin = root.join(".git/worktrees").join(path.file_name().unwrap());
        for file in [admin.join("HEAD"), admin.join("gitdir"), path.join(".git")] {
            let saved = fs::read(&file).unwrap();
            fs::write(&file, "gitdir: ../outside\n").unwrap();
            assert!(snapshot.code_version().is_none());
            assert!(WorkspaceSnapshot::capture(&path).code_version().is_none_or(|v| v.branch_unverified));
            fs::write(&file, saved).unwrap();
        }
        cleanup(&root, &mut isolation).unwrap();
    }
}

#[test]
fn reviewed_worktree_integrates_exact_legacy_bytes_without_utf8_conversion() {
    let directory=repository();let root=directory.path().canonicalize().unwrap();
    let before=crate::encoded_text::write_bytes(None,"中文=old\r\n",Some("gb18030"),None,4096).unwrap();
    fs::write(root.join("src/a.ts"),&before).unwrap();refactor_git::checked(&root,&["add","--","src/a.ts"],None).unwrap();
    refactor_git::checked(&root,&["commit","-m","synthetic legacy baseline"],None).unwrap();
    let isolation=begin_branched(&root,"旧编码候选",vec!["src/a.ts".into()]).unwrap();
    let after=crate::encoded_text::replace_bytes(&before,"old","new",false,Some("gb18030"),None,4096).unwrap().0;
    fs::write(Path::new(&isolation.path).join("src/a.ts"),&after).unwrap();
    let material=review_material(&root,&isolation.id).unwrap();
    finish_reviewed_observed(&root,&isolation.id,material["candidateDigest"].as_str().unwrap(),&mut |_|Ok(())).unwrap();
    assert_eq!(fs::read(root.join("src/a.ts")).unwrap(),after);
    complete_integration(&root,&isolation.id).unwrap();assert_eq!(fs::read(root.join("src/a.ts")).unwrap(),after);
    let mut retained=retain(&root,&isolation.id).unwrap();cleanup(&root,&mut retained).unwrap();
}

#[test]
fn reviewed_digest_binds_exact_bytes_and_inspection_preserves_worker_staging() {
    let directory = repository(); let root = directory.path().canonicalize().unwrap();
    let original = fs::read(root.join("src/a.ts")).unwrap();
    let isolation = begin_branched(&root, "审查漂移", vec!["src/a.ts".into()]).unwrap();
    let path = Path::new(&isolation.path);
    fs::write(path.join("src/a.ts"), "审查时的候选\n").unwrap();
    refactor_git::checked(path, &["add", "--", "src/a.ts"], None).unwrap();
    let index_path = checked_index_path(path, &root).unwrap();
    let index_before = fs::read(&index_path).unwrap();
    let material = review_material(&root, &isolation.id).unwrap();
    assert_eq!(fs::read(&index_path).unwrap(), index_before, "生成审查材料不能改子任务暂存区");
    let digest = material["candidateDigest"].as_str().unwrap();
    fs::write(path.join("src/a.ts"), "审查后被改写\n").unwrap();
    let result = finish_reviewed_observed(&root, &isolation.id, digest, &mut |_| Ok(())).unwrap();
    assert_eq!(result.status, "failed");
    assert!(result.error.unwrap().contains("审查后的候选已变化"));
    assert_eq!(fs::read(root.join("src/a.ts")).unwrap(), original);
    let mut retained = retain(&root, &isolation.id).unwrap(); cleanup(&root, &mut retained).unwrap();
    let second = begin_branched(&root, "回带后漂移", vec!["src/a.ts".into()]).unwrap();
    let path = Path::new(&second.path);
    fs::write(path.join("src/a.ts"), "已审查内容\n").unwrap();
    let material = review_material(&root, &second.id).unwrap();
    finish_reviewed_observed(&root, &second.id, material["candidateDigest"].as_str().unwrap(), &mut |_| Ok(())).unwrap();
    fs::write(path.join("src/a.ts"), "回带后又改写\n").unwrap();
    assert!(complete_integration(&root, &second.id).err().unwrap().contains("审查后的候选已变化"));
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "已审查内容\n");
    let mut retained = retain(&root, &second.id).unwrap(); cleanup(&root, &mut retained).unwrap();
}

#[test]
fn dirty_parent_and_existing_git_index_lock_are_never_overwritten() {
    let directory = repository(); let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("untracked.txt"), "用户未提交数据").unwrap();
    assert!(begin_branched(&root, "脏工作区", vec!["src/a.ts".into()]).is_err());
    assert_eq!(fs::read_to_string(root.join("untracked.txt")).unwrap(), "用户未提交数据");
    fs::remove_file(root.join("untracked.txt")).unwrap();
    let isolation = begin_branched(&root, "索引锁", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&isolation.path).join("src/a.ts"), "候选\n").unwrap();
    finish_retaining_observed(&root, &isolation.id, &mut |_| Ok(())).unwrap();
    let head = refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap();
    let lock = root.join(".git/index.lock"); fs::write(&lock, "其他 Git 操作的锁").unwrap();
    assert!(complete_integration(&root, &isolation.id).is_err());
    assert_eq!(fs::read_to_string(&lock).unwrap(), "其他 Git 操作的锁");
    assert_eq!(refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap(), head);
    fs::remove_file(lock).unwrap();
    let mut retained = retain(&root, &isolation.id).unwrap(); cleanup(&root, &mut retained).unwrap();
}

#[test]
fn rollback_only_updates_owned_ref_and_preserves_candidate_files_and_index() {
    let directory = repository(); let root = directory.path().canonicalize().unwrap();
    let original = refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap();
    let isolation = begin_branched(&root, "回退已验证提交", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&isolation.path).join("src/a.ts"), "保留未验证文件\n").unwrap();
    finish_retaining_observed(&root, &isolation.id, &mut |_| Ok(())).unwrap();
    complete_integration(&root, &isolation.id).unwrap();
    assert_eq!(rollback_integration(&root, &isolation.id).unwrap()["status"], "rolled_back");
    assert_eq!(refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap(), original);
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "保留未验证文件\n");
    assert!(!refactor_git::text(&root, &["diff", "--cached", "--name-only"]).unwrap().is_empty());
    assert!(Path::new(&isolation.path).is_dir());
    assert!(refactor_git::text(&root, &["rev-parse", isolation.retained_branch.as_ref().unwrap()]).is_ok());
    assert_eq!(rollback_integration(&root, &isolation.id).unwrap()["status"], "rolled_back");
    let mut retained = retain(&root, &isolation.id).unwrap(); cleanup(&root, &mut retained).unwrap();
}

#[test]
fn rollback_refuses_parallel_head_and_merge_preserves_concurrent_staging() {
    let directory = repository(); let root = directory.path().canonicalize().unwrap();
    let isolation = begin_branched(&root, "并发引用保护", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&isolation.path).join("src/a.ts"), "候选\n").unwrap();
    finish_retaining_observed(&root, &isolation.id, &mut |_| Ok(())).unwrap();
    fs::write(root.join("src/b.ts"), "用户暂存内容\n").unwrap();
    refactor_git::checked(&root, &["add", "--", "src/b.ts"], None).unwrap();
    assert!(complete_integration(&root, &isolation.id).err().unwrap().contains("暂存区"));
    assert_eq!(refactor_git::text(&root, &["show", ":src/b.ts"]).unwrap(), "用户暂存内容");
    refactor_git::checked(&root, &["restore", "--staged", "--worktree", "--", "src/b.ts"], None).unwrap();
    complete_integration(&root, &isolation.id).unwrap();
    refactor_git::checked(&root, &["commit", "--allow-empty", "-qm", "其他任务并行提交"], None).unwrap();
    let concurrent = refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap();
    assert!(rollback_integration(&root, &isolation.id).unwrap_err().contains("其他提交"));
    assert_eq!(refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap(), concurrent);
    assert!(cleanup_integration(&root, &isolation.id).is_err());
    let mut retained = retain(&root, &isolation.id).unwrap(); cleanup(&root, &mut retained).unwrap();
}

#[test]
fn named_candidates_require_integrated_verification_before_cleanup() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let original_head = refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap();
    let isolation = begin_branched(&root, "分支集成", vec!["src/a.ts".into()]).unwrap();
    let path = Path::new(&isolation.path);
    assert!(isolation.retained_branch.is_some());
    assert_eq!(inspect(&root, &isolation.id).unwrap()["commits"], 0);
    assert!(refactor_git::text(path, &["symbolic-ref", "HEAD"]).unwrap().contains(isolation.retained_branch.as_ref().unwrap()));
    fs::write(path.join("src/a.ts"), "独立审查候选\n").unwrap();
    let material = review_material(&root, &isolation.id).unwrap();
    assert_eq!(material["files"][0]["path"], "src/a.ts");
    assert!(material["content"].as_str().unwrap().contains("独立审查候选"));
    let report = finish_retaining_observed(&root, &isolation.id, &mut |_| Ok(())).unwrap();
    assert_eq!(report.status, "integrated");
    assert!(!report.cleaned && path.is_dir());
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "独立审查候选\n");
    assert_eq!(complete_integration(&root, &isolation.id).unwrap().status, "committed");
    assert!(path.is_dir(), "实际提交复验前不能清理候选");
    let integrated = refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap();
    assert_ne!(integrated, original_head);
    assert_eq!(refactor_git::text(&root, &["rev-list", "--parents", "-n", "1", "HEAD"]).unwrap().split_whitespace().count(), 3);
    assert!(cleanup_integration(&root, &isolation.id).unwrap().cleaned);
    assert!(!path.exists());
    assert_eq!(refactor_git::text(&root, &["rev-parse", "HEAD"]).unwrap(), integrated);
    assert!(refactor_git::text(&root, &["rev-parse", isolation.retained_branch.as_ref().unwrap()]).is_ok());
}

#[test]
fn changed_integrated_file_preserves_candidate_for_recovery() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let isolation = begin_branched(&root, "集成漂移", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&isolation.path).join("src/a.ts"), "候选\n").unwrap();
    finish_retaining_observed(&root, &isolation.id, &mut |_| Ok(())).unwrap();
    fs::write(root.join("src/a.ts"), "验证后并行修改\n").unwrap();
    assert!(complete_integration(&root, &isolation.id).err().expect("漂移必须拒绝清理").contains("验证后发生变化"));
    assert!(Path::new(&isolation.path).is_dir());
    let mut retained = retain(&root, &isolation.id).unwrap();
    cleanup(&root, &mut retained).unwrap();
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "验证后并行修改\n");
}

#[test]
fn budget_reads_actual_commits_and_retention_is_idempotent() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let isolation = begin(&root, "预算", vec!["src/a.ts".into()]).unwrap();
    let path = Path::new(&isolation.path);
    assert_eq!(inspect(&root, &isolation.id).unwrap()["commits"], 0);
    fs::write(path.join("src/a.ts"), "预算候选\n").unwrap();
    refactor_git::checked(path, &["add", "--", "src/a.ts"], None).unwrap();
    refactor_git::checked(path, &["commit", "-qm", "预算提交"], None).unwrap();
    assert_eq!(inspect(&root, &isolation.id).unwrap()["commits"], 1);
    let mut retained = retain(&root, &isolation.id).unwrap();
    assert_eq!(retained.status, "retained");
    assert!(retained.retained_branch.is_some());
    assert_eq!(retain(&root, &isolation.id).unwrap().retained_branch, retained.retained_branch);
    assert!(path.is_dir());
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "export const a = 1;\r\n");
    cleanup(&root, &mut retained).unwrap();
}

#[test]
fn merge_conflict_preserves_worktree_and_branch_with_new_policy() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let isolation = begin(&root, "冲突保留", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&isolation.path).join("src/a.ts"), "候选改动\n").unwrap();
    fs::write(root.join("src/a.ts"), "用户并行改动\n").unwrap();
    let report = finish_retaining_observed(&root, &isolation.id, &mut |_| Ok(())).unwrap();
    assert_eq!(report.status, "conflict");
    assert!(!report.cleaned);
    assert!(Path::new(&isolation.path).is_dir());
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "用户并行改动\n");
    let mut retained = list(&root).unwrap().into_iter().find(|item| item.id == isolation.id).unwrap();
    assert!(retained.retained_branch.is_some());
    cleanup(&root, &mut retained).unwrap();
}

fn repository() -> tempfile::TempDir {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    refactor_git::checked(root, &["init", "-q"], None).unwrap();
    refactor_git::checked(root, &["config", "user.name", "CodeGhost测试"], None).unwrap();
    refactor_git::checked(root, &["config", "user.email", "test@localhost.invalid"], None).unwrap();
    fs::create_dir(root.join("src")).unwrap();
    for name in ["a", "b", "c"] { fs::write(root.join(format!("src/{name}.ts")), format!("export const {name} = 1;\r\n")).unwrap(); }
    refactor_git::checked(root, &["add", "--", "src"], None).unwrap();
    refactor_git::checked(root, &["commit", "-qm", "测试基线"], None).unwrap();
    directory
}

#[test]
fn isolated_patch_keeps_uncommitted_content_and_creates_no_branch() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("src/a.ts"), "用户未提交内容\r\n").unwrap();
    fs::write(root.join("untracked.ts"), "未跟踪但需要保留").unwrap();
    let branches = refactor_git::text(&root, &["branch", "--list"]).unwrap();
    let isolation = begin(&root, "实现", vec!["src/a.ts".into(), "src/new.ts".into()]).unwrap();
    let path = Path::new(&isolation.path);
    assert_eq!(fs::read(path.join("src/a.ts")).unwrap(), fs::read(root.join("src/a.ts")).unwrap());
    assert_eq!(fs::read_to_string(path.join("untracked.ts")).unwrap(), "未跟踪但需要保留");
    assert!(!path.file_name().unwrap().to_string_lossy().contains('/'));
    fs::write(path.join("src/a.ts"), "用户未提交内容\r\n新增实现\r\n").unwrap();
    fs::write(path.join("src/new.ts"), "新增模块").unwrap();
    let result = finish(&root, &isolation.id, true).unwrap();
    assert_eq!(result.status, "merged", "{:?}", result.error);
    assert!(result.cleaned);
    assert_eq!(result.batch.unwrap().changed.len(), 2);
    assert!(result.patch.unwrap().contains("diff --git"));
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "用户未提交内容\r\n新增实现\r\n");
    assert_eq!(branches, refactor_git::text(&root, &["branch", "--list"]).unwrap());
    assert!(list(&root).unwrap().is_empty());
}

#[test]
fn declared_ignored_files_keep_the_actual_parent_baseline() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join(".gitignore"), "ignored.ts\n").unwrap();
    fs::write(root.join("ignored.ts"), "original ignored bytes\r\n").unwrap();
    let isolation = begin(&root, "忽略文件", vec!["ignored.ts".into()]).unwrap();
    let path = Path::new(&isolation.path);
    assert_eq!(fs::read(path.join("ignored.ts")).unwrap(), fs::read(root.join("ignored.ts")).unwrap());
    fs::write(path.join("ignored.ts"), "updated ignored bytes\r\n").unwrap();
    let result = finish(&root, &isolation.id, true).unwrap();
    assert_eq!(result.status, "merged", "{:?}", result.error);
    assert!(result.cleaned);
    assert_eq!(fs::read_to_string(root.join("ignored.ts")).unwrap(), "updated ignored bytes\r\n");
}

#[test]
fn three_isolated_writers_merge_and_conflicts_are_not_overwritten() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let candidates: Vec<_> = ["a", "b", "c"].iter().map(|name| begin(&root, name, vec![format!("src/{name}.ts")]).unwrap()).collect();
    for (position, isolation) in candidates.iter().enumerate() {
        fs::write(Path::new(&isolation.path).join(&isolation.paths[0]), format!("成功{position}")).unwrap();
    }
    for isolation in candidates { assert_eq!(finish(&root, &isolation.id, true).unwrap().status, "merged"); }
    let first = begin(&root, "冲突一", vec!["src/a.ts".into()]).unwrap();
    let second = begin(&root, "冲突二", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&first.path).join("src/a.ts"), "第一份").unwrap();
    fs::write(Path::new(&second.path).join("src/a.ts"), "第二份").unwrap();
    assert_eq!(finish(&root, &first.id, true).unwrap().status, "merged");
    let rejected = finish(&root, &second.id, true).unwrap();
    assert_eq!(rejected.status, "conflict");
    assert!(rejected.cleaned);
    assert_eq!(fs::read_to_string(root.join("src/a.ts")).unwrap(), "第一份");
}

#[test]
fn failure_cancellation_and_undeclared_writes_do_not_pollute_parent() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    for commit in [false, true] {
        let isolation = begin(&root, "失败", vec!["src/a.ts".into()]).unwrap();
        fs::write(Path::new(&isolation.path).join("partial-garbage.ts"), "残留").unwrap();
        let result = finish(&root, &isolation.id, commit).unwrap();
        assert_eq!(result.status, "failed");
        if commit { assert!(result.cleaned); }
        else {
            assert!(!result.cleaned);
            assert!(Path::new(&isolation.path).join("partial-garbage.ts").exists());
            assert!(result.error.unwrap().contains("未授权"));
            cleanup_confirmed(&root, &isolation.id, &isolation.path_identity).unwrap();
        }
        assert!(!root.join("partial-garbage.ts").exists());
    }
    assert!(list(&root).unwrap().is_empty());
}

#[test]
fn leftover_requires_matching_identity_and_explicit_cleanup() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let isolation = begin(&root, "遗留", vec!["src/a.ts".into()]).unwrap();
    assert_eq!(list(&root).unwrap().len(), 1);
    assert!(Path::new(&isolation.path).exists());
    assert!(cleanup_confirmed(&root, &isolation.id, "另一目录").is_err());
    cleanup_confirmed(&root, &isolation.id, &isolation.path_identity).unwrap();
    assert!(!Path::new(&isolation.path).exists());
    assert!(finish(&root, &isolation.id, true).is_err());
}

#[test]
fn missing_git_unborn_repository_and_outside_paths_fail_closed() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    assert!(begin(&root, "无Git", vec!["a.ts".into()]).is_err());
    refactor_git::checked(&root, &["init", "-q"], None).unwrap();
    assert!(begin(&root, "无HEAD", vec!["a.ts".into()]).is_err());
    assert!(begin(&root, "越界", vec!["../outside".into()]).is_err());
    assert!(begin(&root, "重复", vec!["a.ts".into(), "A.ts".into()]).is_err());
}

#[test]
fn task_bounds_repository_root_and_private_files_are_enforced() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    for (task, paths) in [("".to_string(), vec!["src/a.ts".into()]), ("x".repeat(65), vec!["src/a.ts".into()]),
        ("empty".into(), vec![]), ("too-many".into(), (0..33).map(|index| format!("src/new{index}.ts")).collect())] {
        assert!(begin(&root, &task, paths).err().unwrap().contains("1–32"));
    }
    let nested = root.join("src").canonicalize().unwrap();
    assert!(begin(&nested, "nested", vec!["a.ts".into()]).err().unwrap().contains("根目录"));
    for hidden in [".agents", ".claude", ".codex", ".codebuddy"] {
        fs::create_dir(root.join(hidden)).unwrap();
        fs::write(root.join(hidden).join("private.txt"), "private context").unwrap();
    }
    assert!(relative_files(&root).unwrap().iter().all(|path| !path.contains("private.txt")));
    let unchanged = begin(&root, "unchanged", vec!["src/a.ts".into()]).unwrap();
    let report = finish(&root, &unchanged.id, true).unwrap();
    assert_eq!(report.status, "merged");
    assert!(report.batch.is_none());
    assert!(report.cleaned);
}

#[test]
fn deleted_files_merge_and_tampered_identities_are_not_cleaned() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let isolation = begin(&root, "delete", vec!["src/a.ts".into()]).unwrap();
    fs::remove_file(Path::new(&isolation.path).join("src/a.ts")).unwrap();
    assert_eq!(finish(&root, &isolation.id, true).unwrap().status, "merged");
    assert!(!root.join("src/a.ts").exists());
    let original = begin(&root, "identity", vec!["src/b.ts".into()]).unwrap();
    for field in ["id", "root", "path", "path-identity"] {
        let mut corrupt = original.clone();
        match field {
            "id" => corrupt.id = "different".into(),
            "root" => corrupt.root_identity = "different".into(),
            "path" => corrupt.path = root.to_string_lossy().into_owned(),
            "path-identity" => corrupt.path_identity = "different".into(),
            _ => unreachable!(),
        }
        refactor_store::save(&root, "isolations", &original.id, &corrupt).unwrap();
        if field == "id" { assert!(finish(&root, &original.id, false).is_err()); }
        else {
            let rejected = finish(&root, &original.id, false).unwrap();
            assert!(!rejected.cleaned);
            assert!(rejected.error.unwrap().contains("清理未完成"));
        }
        if field == "root" { assert!(list(&root).err().unwrap().contains("身份不匹配")); }
        assert!(Path::new(&original.path).is_dir());
        assert_eq!(fs::read(root.join("src/b.ts")).unwrap(), b"export const b = 1;\r\n");
    }
    save(&root, &original).unwrap();
    assert!(finish(&root, &original.id, false).unwrap().cleaned);
}

#[test]
fn binary_subtask_changes_are_rejected_and_cancelled_merges_roll_back_parent() {
    let directory = repository();
    let root = directory.path().canonicalize().unwrap();
    let original = fs::read(root.join("src/a.ts")).unwrap();
    let binary = begin(&root, "binary", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&binary.path).join("src/a.ts"), [0, 255, 128]).unwrap();
    let rejected = finish(&root, &binary.id, true).unwrap();
    assert_eq!(rejected.status, "failed");
    let error = rejected.error.unwrap();
    assert!(error.starts_with("TEXT_ENCODING_REQUIRED:"), "{error}");
    assert!(rejected.cleaned);
    assert_eq!(fs::read(root.join("src/a.ts")).unwrap(), original);
    let cancelled = begin(&root, "cancel-merge", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&cancelled.path).join("src/a.ts"), b"new content\r\n").unwrap();
    let rejected = finish_observed(&root, &cancelled.id, true, &mut |_| Err("用户取消合并".into())).unwrap();
    assert_eq!(rejected.status, "failed");
    assert_eq!(rejected.batch.unwrap().status, "rolled_back");
    assert!(rejected.cleaned);
    assert_eq!(fs::read(root.join("src/a.ts")).unwrap(), original);
    let retained = list(&root).unwrap();
    assert_eq!(retained.len(), 1);
    assert_eq!(retained[0].id, cancelled.id);
    assert!(read_retained_patch(&root, &cancelled.id).unwrap().contains("new content"));
}

#[test]
fn verification_failure_archives_patch_before_cleanup_and_keeps_parent_unchanged() {
    let directory = repository(); let root = directory.path().canonicalize().unwrap();
    let original = fs::read(root.join("src/a.ts")).unwrap();
    let isolated = begin(&root, "failed-verification", vec!["src/a.ts".into()]).unwrap();
    fs::write(Path::new(&isolated.path).join("src/a.ts"), b"candidate failed check\n").unwrap();
    let report = finish(&root, &isolated.id, false).unwrap();
    assert!(report.cleaned); assert_eq!(report.status, "discarded");
    assert_eq!(fs::read(root.join("src/a.ts")).unwrap(), original);
    assert!(!Path::new(&isolated.path).exists());
    let archived = read_retained_patch(&root, &isolated.id).unwrap();
    assert!(archived.contains("candidate failed check"));
    assert_eq!(list(&root).unwrap()[0].id, isolated.id);
    let foreign = repository(); assert!(read_retained_patch(foreign.path(), &isolated.id).is_err());
}
