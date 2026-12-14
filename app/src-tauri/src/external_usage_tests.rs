use super::*;
fn stream(kind: &str) -> Stream { Stream::new("a".repeat(32), kind.into(), "b".repeat(64), 1).unwrap() }
fn event(input: u64, read: u64) -> String { format!("{{\"type\":\"turn.completed\",\"usage\":{{\"input_tokens\":{input},\"cached_input_tokens\":{read},\"output_tokens\":2}}}}\n") }

#[test]
fn full_stream_counts_terminal_receipts_before_display_tail_and_handles_chunked_utf8() {
    let mut stream = stream("codex"); let first = event(100, 90); let last = event(50, 40);
    for bytes in first.as_bytes().chunks(3) { stream.push(bytes); }
    for _ in 0..1000 { stream.push("普通工具输出，不是用量\n".as_bytes()); }
    stream.push(last.as_bytes()); stream.eof(true); stream.exited(Some(0));
    let value = &stream.observation; assert_eq!(value.samples, 2); assert_eq!(value.input_tokens, 150); assert_eq!(value.read_tokens, Some(130));
    assert!(!value.partial()); assert!(value.validate()); assert!(!serde_json::to_string(value).unwrap().contains("工具输出"));
}

#[test]
fn deduplicates_only_identified_events_and_keeps_unknown_optional_counters() {
    let mut stream = stream("claude");
    let event = b"{\"type\":\"result\",\"is_error\":false,\"session_id\":\"s\",\"uuid\":\"event1\",\"usage\":{\"input_tokens\":10,\"cache_read_input_tokens\":20,\"cache_creation_input_tokens\":5,\"output_tokens\":3}}\n";
    stream.push(event); stream.push(event); assert_eq!(stream.observation.samples, 1); assert_eq!(stream.observation.input_tokens, 35);
    stream.push(b"{\"type\":\"result\",\"is_error\":true,\"session_id\":\"s\",\"usage\":{\"input_tokens\":7}}\n");
    assert_eq!(stream.observation.input_tokens, 42); assert_eq!(stream.observation.read_tokens, None); assert_eq!(stream.observation.output_tokens, None);
    stream.push(event); assert_eq!(stream.observation.samples, 2);
}

#[test]
fn malformed_negative_overflow_and_nested_results_never_invent_tokens() {
    let mut stream = stream("codex");
    for raw in ["{broken\n", "{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":-1}}\n", "{\"type\":\"tool\",\"output\":{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":50}}}\n"] { stream.push(raw.as_bytes()); }
    assert_eq!(stream.observation.samples, 0); assert_eq!(stream.observation.invalid_events, 2);
    stream.push(event(MAX_SAFE, 0).as_bytes()); stream.push(event(1, 0).as_bytes());
    assert_eq!(stream.observation.samples, 1); assert_eq!(stream.observation.input_tokens, MAX_SAFE); assert_eq!(stream.observation.invalid_events, 3);
    stream.eof(false); stream.exited(Some(1)); assert!(stream.observation.partial());
}

#[test]
fn large_lines_and_stream_bounds_preserve_partial_state_and_allow_later_receipts() {
    let mut stream = stream("codex"); stream.push(&vec![b'x'; MAX_LINE + 1]); stream.push(b"\n");
    stream.push(event(10, 5).as_bytes()); stream.eof(true); stream.exited(Some(0));
    assert_eq!(stream.observation.samples, 1); assert_eq!(stream.observation.omitted_lines, 1); assert!(stream.observation.partial());
    assert!(Stream::new("bad".into(), "kimi".into(), "b".repeat(64), 1).is_err());
}

#[test]
fn history_reopens_after_restart_without_raw_output_and_rejects_stale_or_corrupt_replacement() {
    use crate::{external_usage_store as store, persistent_kv::PersistentKvStore};
    let root = tempfile::tempdir().unwrap(); let disk = PersistentKvStore::from_app_data(root.path()).unwrap();
    let mut stream = stream("codex"); store::save(&disk, &stream.observation).unwrap(); let old = stream.observation.clone();
    stream.push(event(100, 80).as_bytes()); stream.eof(true); stream.exited(Some(7)); store::save(&disk, &stream.observation).unwrap();
    assert!(store::save(&disk, &old).is_err());
    let restored = store::history(&PersistentKvStore::from_app_data(root.path()).unwrap()).unwrap(); assert_eq!(restored.runs[0], stream.observation); assert_eq!(restored.runs[0].exit_code, Some(7));
    disk.set(store::KEY, "{broken").unwrap(); assert!(store::history(&disk).is_err()); assert!(store::save(&disk, &old).is_err()); assert_eq!(disk.get(store::KEY).unwrap().as_deref(), Some("{broken"));
    assert!(store::protects("persistent_kv_set", &serde_json::json!({"key":"codeghost.EXTERNAL-USAGE__native.v1"})).is_err());
}

#[test]
fn window_eviction_does_not_resurrect_late_updates_or_repeat_omission_counts() {
    use crate::{external_usage_store as store, persistent_kv::PersistentKvStore};
    let root = tempfile::tempdir().unwrap(); let disk = PersistentKvStore::from_app_data(root.path()).unwrap();
    let original = stream("codex").observation;
    store::save(&disk, &original).unwrap();
    for index in 2..=34 { let mut row = original.clone(); row.run_id = format!("{index:032x}"); row.started_at = index;
        store::save(&disk, &row).unwrap(); }
    let first = store::history(&disk).unwrap(); assert_eq!(first.runs.len(), 32); assert_eq!(first.omitted, 2);
    assert!(store::save(&disk, &original).is_err()); assert!(store::save(&disk, &original).is_err());
    let second = store::history(&disk).unwrap(); assert_eq!(second.omitted, 2); assert_eq!(second.runs.len(), 32);
}
