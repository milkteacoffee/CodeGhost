use super::{relevant_event, IndexWatch};
use notify::{event::{AccessKind, CreateKind, Flag, ModifyKind, RenameMode, RemoveKind}, Event, EventKind};
use std::{fs, thread, time::{Duration, Instant}};

#[test]
fn directory_metadata_does_not_invalidate_but_membership_changes_do() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let feature = root.join("feature");
    fs::create_dir(&feature).unwrap();
    let modified = Event::new(EventKind::Modify(ModifyKind::Any)).add_path(feature.clone());
    assert!(!relevant_event(&modified, root));
    for kind in [EventKind::Create(CreateKind::Folder), EventKind::Remove(RemoveKind::Folder),
        EventKind::Modify(ModifyKind::Name(RenameMode::Any))] {
        assert!(relevant_event(&Event::new(kind).add_path(feature.clone()), root));
    }
    fs::remove_dir(&feature).unwrap();
    assert!(relevant_event(&modified, root));
}

#[test]
fn overflow_unknown_events_and_file_changes_are_never_silently_lost() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function auth() {}\n").unwrap();
    let modified = Event::new(EventKind::Modify(ModifyKind::Any)).add_path(source.clone());
    assert!(relevant_event(&modified, root));
    assert!(relevant_event(&Event::new(EventKind::Any), root));
    assert!(relevant_event(&Event::new(EventKind::Any).set_flag(Flag::Rescan), root));
    assert!(!relevant_event(&Event::new(EventKind::Access(AccessKind::Read)).add_path(source), root));
    assert!(!relevant_event(&Event::new(EventKind::Any).add_path(root.join(".codeghost/index/meta.json")), root));
    assert!(relevant_event(&Event::new(EventKind::Any).add_path(root.join(".gitignore")), root));
}

#[test]
fn real_source_notifications_invalidate_the_workspace() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let watch = IndexWatch::new(&root);
    assert!(!watch.failed());
    let revision = watch.revision();
    fs::write(root.join("auth.ts"), "export function auth() {}\n").unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while watch.revision() == revision && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(watch.revision() > revision);
}
