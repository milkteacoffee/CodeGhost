use super::*;
use serde_json::json;

fn fixture() -> (tempfile::TempDir, WorkspaceState, String) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    fs::write(root.join("large.md"), "原始🙂\n".repeat(80_000)).unwrap();
    let workspace = WorkspaceState::new(root.clone());
    create_at(&workspace, None, "page-test", None, vec!["large.md".into(), "new.ts".into()]).unwrap();
    (temp, workspace, root.to_string_lossy().into_owned())
}

#[test]
fn current_and_snapshot_large_pages_remain_independent_of_diff_budget() {
    let (temp, workspace, root) = fixture();
    let original = fs::read_to_string(temp.path().join("large.md")).unwrap();
    let current = "当前版本\n".repeat(100_000);
    fs::write(temp.path().join("large.md"), &current).unwrap();
    let report = task_changes_at(&workspace, &root, Some("page-test")).unwrap();
    assert!(report.files.iter().any(|file| file.path == "large.md" && file.status == TaskChangeStatus::Unavailable));
    for (side, expected) in [("before", original), ("current", current)] {
        let mut offset = 0; let mut revision = None; let mut text = String::new();
        loop {
            let page = page_at(&workspace, &root, &json!({"runId":"page-test", "path":"large.md",
                "side":side,"offset":offset,"revision":revision})).unwrap();
            assert!(page.text.len() <= crate::text_file_page::PAGE_BYTES);
            text.push_str(&page.text); revision = Some(page.revision);
            match page.next { Some(next) => offset = next, None => break }
        }
        assert_eq!(text, expected);
    }
}

#[test]
fn invalid_task_path_side_snapshot_and_workspace_are_rejected() {
    let (temp, workspace, root) = fixture();
    let valid = json!({"runId":"page-test", "path":"large.md", "side":"before", "offset":0});
    for (key, value) in [("runId", "../escape"), ("runId", "missing"), ("path", "../outside"),
        ("path", ".codeghost/checkpoints/page-test/index.json"), ("path", "unrecorded.md"), ("side", "unknown")] {
        let mut request = valid.clone(); request[key] = json!(value);
        assert!(page_at(&workspace, &root, &request).is_err(), "应拒绝 {request}");
    }
    let outside = tempfile::tempdir().unwrap();
    assert!(page_at(&workspace, outside.path().to_str().unwrap(), &valid).is_err());
    let mut added = valid.clone(); added["path"] = json!("new.ts");
    assert!(page_at(&workspace, &root, &added).unwrap_err().contains("新增"));
    let snapshot = temp.path().join(CHECKPOINT_DIR).join("page-test/files").join(content_name("large.md"));
    let original_size = fs::metadata(&snapshot).unwrap().len() as usize;
    fs::write(&snapshot, "x".repeat(original_size)).unwrap();
    assert!(page_at(&workspace, &root, &valid).unwrap_err().contains("校验失败"));
    fs::write(&snapshot, "damaged").unwrap();
    assert!(page_at(&workspace, &root, &valid).unwrap_err().contains("校验失败"));
    fs::remove_file(&snapshot).unwrap();
    assert!(page_at(&workspace, &root, &valid).is_err());
}

#[test]
fn task_index_identity_duplicate_records_and_deleted_current_fail_closed() {
    let (temp, workspace, root) = fixture();
    let valid = json!({"runId":"page-test", "path":"large.md", "side":"current", "offset":0});
    let index_path = temp.path().join(CHECKPOINT_DIR).join("page-test/index.json");
    let mut index: CheckpointIndex = serde_json::from_slice(&fs::read(&index_path).unwrap()).unwrap();
    let original = index.clone(); index.entries.push(index.entries[0].clone());
    fs::write(&index_path, serde_json::to_vec(&index).unwrap()).unwrap();
    assert!(page_at(&workspace, &root, &valid).unwrap_err().contains("唯一"));
    index = original.clone(); index.workspace_identity = "wrong".into();
    fs::write(&index_path, serde_json::to_vec(&index).unwrap()).unwrap();
    assert!(page_at(&workspace, &root, &valid).unwrap_err().contains("身份"));
    fs::write(&index_path, serde_json::to_vec(&original).unwrap()).unwrap();
    fs::remove_file(temp.path().join("large.md")).unwrap();
    assert!(page_at(&workspace, &root, &valid).is_err());
    let mut before = valid; before["side"] = json!("before");
    assert!(page_at(&workspace, &root, &before).is_ok());
}
