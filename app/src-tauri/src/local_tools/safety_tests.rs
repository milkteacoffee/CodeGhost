use super::{contract::*, engine, files, session::*, tests::contract};
use std::sync::Arc;

#[test]
fn file_and_combined_source_budgets_refuse_complete_input_instead_of_truncating() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("large.csv");
    std::fs::write(&path, vec![b'x'; MAX_FILE_BYTES + 1]).unwrap();
    assert!(files::load(&path, MAX_FILE_BYTES).err().unwrap().contains("字节"));
    let mut data = Data::default();
    for (role, count) in [(Role::Inputs, 8), (Role::Expected, 1), (Role::Holdout, 8), (Role::HoldoutExpected, 1)] {
        for index in 0..count {
            let path = temp.path().join(format!("{role:?}-{index}.csv"));
            let mut bytes = vec![b'x'; 800_000];
            bytes.extend_from_slice(format!("{role:?}-{index}").as_bytes());
            std::fs::write(&path, bytes).unwrap();
            data.selection.samples.entry(role).or_default().push(files::load(&path, MAX_FILE_BYTES).unwrap().source);
        }
    }
    assert!(load_selection(&data.selection).err().unwrap().contains("12 MiB"));
}

#[test]
fn candidate_cannot_freeze_without_each_independent_role_or_valid_destination() {
    let data = Data::default();
    assert!(freeze(&data, contract()).is_err());
    let state = LocalToolState::default();
    for _ in 0..4 { state.begin().unwrap(); }
    assert!(state.begin().is_err());
}

#[test]
fn repeated_output_mapping_is_bounded_before_accumulating_expanded_rows() {
    let mut spec = contract();
    spec.fields = vec![Field { name: "value".into(), kind: FieldKind::String, required: true }];
    spec.output = (0..MAX_COLUMNS).map(|index| Mapping { from: "value".into(), to: format!("column-{index}") }).collect();
    spec.unique_key.clear();
    let raw = format!("value\n{}", format!("{}\n", "x".repeat(8000)).repeat(10));
    let error = engine::execute(&spec, &[raw.into_bytes()], &|| Ok(())).err().unwrap();
    assert!(error.contains("4 MiB"));
}

#[test]
fn cancellation_arbitrates_with_publication_without_publishing_after_cancel() {
    let session = Arc::new(Session::default());
    let mut operation = Operation::begin(session.clone()).unwrap();
    let published = std::sync::atomic::AtomicBool::new(false);
    session.cancel().unwrap();
    assert!(operation.commit(|| { published.store(true, std::sync::atomic::Ordering::SeqCst); Ok(()) }).is_err());
    assert!(!published.load(std::sync::atomic::Ordering::SeqCst));
    drop(operation);
    let mut operation = Operation::begin(session.clone()).unwrap();
    operation.commit(|| { published.store(true, std::sync::atomic::Ordering::SeqCst); Ok(()) }).unwrap();
    assert!(!session.cancel().unwrap());
    assert!(published.load(std::sync::atomic::Ordering::SeqCst));
}

#[cfg(windows)]
#[test]
fn held_output_root_and_ancestors_cannot_be_replaced_during_write() {
    let temp = tempfile::tempdir().unwrap();
    let parent = temp.path().join("parent");
    let output = parent.join("output");
    std::fs::create_dir_all(&output).unwrap();
    let destination = files::select_output(&output).unwrap();
    let root = files::output_root(&destination).unwrap();
    assert!(std::fs::rename(&output, parent.join("replaced")).is_err());
    assert!(std::fs::rename(&parent, temp.path().join("moved")).is_err());
    let mut writer = files::Writer::new(&root);
    writer.write("new.csv", b"sku\r\n0007\r\n").unwrap();
    assert!(std::fs::rename(output.join("new.csv"), output.join("moved.csv")).is_err());
    assert!(std::fs::write(output.join("new.csv"), b"tamper").is_err());
    writer.commit();
    drop(root);
    std::fs::rename(&output, parent.join("moved")).unwrap();
    std::fs::create_dir(&output).unwrap();
    assert!(files::output_root(&destination).is_err());
}
