use super::*;

#[test]
fn large_unicode_file_pages_are_bounded_complete_and_repeatable() {
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().canonicalize().unwrap();
    let path = root.join("large.md"); let original = "abcdefgh中文🙂".repeat(180_000);
    std::fs::write(&path, &original).unwrap();
    let mut request = PageRequest::default(); let mut restored = String::new(); let mut pages = 0;
    loop {
        let page = read_page(&path, &root, &request).unwrap();
        assert!(page.text.len() <= PAGE_BYTES); assert_eq!(page.offset, restored.len() as u64);
        assert_eq!(page.total_bytes, original.len() as u64);
        assert!(serde_json::to_vec(&page).unwrap().len() < 256 * 1024);
        restored.push_str(&page.text); pages += 1;
        if let Some(offset) = page.next { request = PageRequest { offset, revision: Some(page.revision), ..Default::default() }; } else { break; }
    }
    assert!(pages > 50); assert_eq!(restored, original);
    let first = read_page(&path, &root, &Default::default()).unwrap();
    assert_eq!(first.text, read_page(&path, &root, &Default::default()).unwrap().text);
}

#[test]
fn reference_pages_require_authorization_on_every_page_without_granting_task_identity() {
    let fixture = tempfile::tempdir().unwrap();
    let task = fixture.path().join("task"); let reference = fixture.path().join("reference");
    for path in [&task, &reference] { std::fs::create_dir(path).unwrap(); }
    let file = reference.join("sample.txt");
    let original = "中文reference-page\n".repeat(PAGE_LINES + 10);
    std::fs::write(&file, &original).unwrap();
    let state = crate::workspace::WorkspaceState::new(task.clone());
    let task = task.to_str().unwrap(); let file = file.to_str().unwrap();
    assert!(workspace_page(&state, task, file, &Default::default()).is_err());
    let root = state.authorize_reference_root(&reference.to_string_lossy()).unwrap();
    let first = workspace_page(&state, task, file, &Default::default()).unwrap();
    let next = PageRequest { offset: first.next.unwrap(), revision: Some(first.revision), ..Default::default() };
    let rest = workspace_page(&state, task, file, &next).unwrap();
    assert_eq!(first.text + &rest.text, original);
    assert!(workspace_page(&state, reference.to_str().unwrap(), file, &Default::default()).is_err());
    state.revoke_reference_root(&root.to_string_lossy()).unwrap();
    assert!(workspace_page(&state, task, file, &next).is_err(), "旧修订号不是持续读取授权");
    assert_eq!(std::fs::read_to_string(file).unwrap(), original);
}

#[test]
fn empty_lines_utf8_edges_and_control_bytes_are_explicit() {
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().canonicalize().unwrap(); let path = root.join("file");
    for text in [String::new(), "\n".repeat(PAGE_LINES + 3), "x".repeat(PAGE_BYTES - 1) + "中文🙂"] {
        std::fs::write(&path, &text).unwrap(); let first = read_page(&path, &root, &Default::default()).unwrap();
        assert!(first.text.len() <= PAGE_BYTES); assert!(first.text.lines().count() <= PAGE_LINES);
        if let Some(offset) = first.next {
            let second = read_page(&path, &root, &PageRequest { offset, revision: Some(first.revision), ..Default::default() }).unwrap();
            assert_eq!(first.text + &second.text, text);
        } else { assert_eq!(first.text, text); }
    }
    for bytes in [vec![0, 1, 2], vec![255, 254, 255], vec![240, 159]] {
        std::fs::write(&path, bytes).unwrap(); assert!(read_page(&path, &root, &Default::default()).is_err());
    }
}

#[test]
fn changed_missing_outside_and_invalid_pages_are_rejected() {
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().join("root"); std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap(); let path = root.join("file"); std::fs::write(&path, "中文 text").unwrap();
    let first = read_page(&path, &root, &Default::default()).unwrap();
    assert!(read_page(&path, &root, &PageRequest { offset: 1, revision: None, ..Default::default() }).is_err());
    assert!(read_page(&path, &root, &PageRequest { offset: u64::MAX, revision: Some(first.revision.clone()), ..Default::default() }).is_err());
    assert!(read_page(&path, &root, &PageRequest { offset: 1, revision: Some(first.revision.clone()), ..Default::default() }).is_err());
    std::fs::write(&path, "changed length").unwrap();
    assert!(read_page(&path, &root, &PageRequest { offset: 0, revision: Some(first.revision), ..Default::default() }).is_err());
    let outside = fixture.path().join("outside"); std::fs::write(&outside, "outside").unwrap();
    assert!(read_page(&outside, &root, &Default::default()).is_err());
    assert!(read_page(&root, &root, &Default::default()).is_err());
    std::fs::remove_file(&path).unwrap(); assert!(read_page(&path, &root, &Default::default()).is_err());
}
