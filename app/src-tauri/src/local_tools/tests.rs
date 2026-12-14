use super::{contract::*, csv, engine, files, session};
use std::sync::Arc;

pub(super) fn contract() -> Contract {
    serde_json::from_value(serde_json::json!({
        "schemaVersion": 1, "toolId": "stock-check", "name": "库存整理", "delimiter": "comma",
        "fields": [{"name":"sku","kind":"string","required":true},
            {"name":"warehouse","kind":"string","required":true},
            {"name":"quantity","kind":"nonNegativeInteger","required":true}],
        "output": [{"from":"sku","to":"sku"},{"from":"warehouse","to":"warehouse"},{"from":"quantity","to":"quantity"}],
        "filters": [], "uniqueKey": ["sku","warehouse"],
        "policies": {"unknownColumns":"reject","invalidRows":"fail","duplicateKeys":"fail","blankRows":"reject","formulaCells":"reject"}
    })).unwrap()
}

const INPUT: &[u8] = b"sku,warehouse,quantity\n0007,A,3\n0010,A,0\n";
fn run(spec: &Contract, values: &[&[u8]]) -> engine::Execution {
    engine::execute(spec, &values.iter().map(|value| value.to_vec()).collect::<Vec<_>>(), &|| Ok(())).unwrap()
}

#[test]
fn csv_roundtrips_bom_quotes_multiline_empty_and_all_delimiters() {
    for delimiter in [Delimiter::Comma, Delimiter::Semicolon, Delimiter::Tab] {
        let rows = vec![vec!["标识".into(), "text".into()],
            vec!["0007".into(), "引用\"内容,;\t\r\n第二行".into()], vec!["0010".into(), "".into()]];
        let encoded = csv::encode(&rows, delimiter).unwrap();
        assert!(encoded.starts_with(&[0xef, 0xbb, 0xbf]));
        assert_eq!(csv::parse(&encoded, delimiter).unwrap(), rows);
    }
    assert_eq!(csv::parse(b"one\n\"\"\n", Delimiter::Comma).unwrap()[1], vec![""]);
}

#[test]
fn malformed_csv_and_resource_overruns_fail_not_truncate() {
    for bytes in [b"".as_slice(), b"\n", b"a\n\n", b"a\rb", b"a\n\"open", b"a\n\"x\" z", b"a\nx\"z", b"a\n\0", &[0xff]] {
        assert!(csv::parse(bytes, Delimiter::Comma).is_err(), "{:?}", bytes);
    }
    assert!(csv::parse(format!("a\n{}", "x".repeat(MAX_FIELD_BYTES + 1)).as_bytes(), Delimiter::Comma).is_err());
    assert!(csv::parse(vec!["x"; MAX_COLUMNS + 1].join(",").as_bytes(), Delimiter::Comma).is_err());
    assert!(csv::parse(format!("a\n{}", "v\n".repeat(MAX_ROWS + 1)).as_bytes(), Delimiter::Comma).is_err());
    assert!(csv::encode(&vec![vec!["x".repeat(MAX_FIELD_BYTES)]; 600], Delimiter::Comma).is_err());
}

#[test]
fn contracts_reject_unknown_fields_operators_permissions_and_policy_changes() {
    let base = serde_json::to_value(contract()).unwrap();
    for key in ["script", "command", "network", "allowedOperations", "outputPath", "expression"] {
        let mut value = base.clone(); value[key] = serde_json::json!("any");
        assert!(serde_json::from_value::<Contract>(value).is_err());
    }
    for value in ["javascript", "regex", "eval"] {
        let mut draft = base.clone();
        draft["filters"] = serde_json::json!([{"field":"quantity","op":value,"value":"1"}]);
        assert!(serde_json::from_value::<Contract>(draft).is_err());
    }
    let mut draft = contract();
    draft.policies.invalid_rows = "skip".into(); assert!(draft.validate().is_err());
    draft = contract(); draft.tool_id = "../escape".into(); assert!(draft.validate().is_err());
    draft = contract(); draft.fields.push(draft.fields[0].clone()); assert!(draft.validate().is_err());
    draft = contract(); draft.output[0].from = "unknown".into(); assert!(draft.validate().is_err());
    draft = contract(); draft.unique_key = vec!["unknown".into()]; assert!(draft.validate().is_err());
    draft = contract(); draft.output[1].to = draft.output[0].to.clone(); assert!(draft.validate().is_err());
    draft = contract(); draft.filters.push(Filter { field: "sku".into(), op: FilterOp::Gt, value: "1".into() });
    assert!(draft.validate().is_err());
}

#[test]
fn append_mapping_keeps_sku_and_zero_and_exact_counts() {
    let mut spec = contract();
    spec.output = vec![Mapping { from: "sku".into(), to: "商品编号".into() }, Mapping { from: "quantity".into(), to: "数量".into() }];
    let result = run(&spec, &[INPUT, b"sku,warehouse,quantity\n0008,B,5\n"]);
    assert_eq!((result.counts.processed, result.counts.accepted, result.counts.rejected, result.counts.skipped), (3, 3, 0, 0));
    assert_eq!(result.rows[1], vec!["0007", "3"]);
    assert_eq!(result.rows[2], vec!["0010", "0"]);
    assert_eq!(csv::parse(&result.output.unwrap(), spec.delimiter).unwrap(), result.rows);
}

#[test]
fn invalid_rows_duplicate_keys_and_formula_prefixes_fail_entire_batch() {
    for row in ["0007,A,", "0007,A,-1", "0007,A,1.2", "0007,A, 1", "0007,A,18446744073709551616", "=cmd,A,1", "+id,A,1", "  @id,A,1", "\tid,A,1", "0007,A,1,extra", "0007,A"] {
        let result = run(&contract(), &[format!("sku,warehouse,quantity\n{row}\n").as_bytes()]);
        assert_eq!(result.counts.rejected, 1, "{row}"); assert!(result.output.is_none());
    }
    let result = run(&contract(), &[INPUT, INPUT]);
    assert_eq!(result.counts.rejected, 2); assert!(result.output.is_none());
    for input in [b"sku,warehouse\n0001,A".as_slice(), b"sku,warehouse,quantity,extra\n1,A,1,x", b"sku,sku,quantity\n1,A,1"] {
        assert!(engine::execute(&contract(), &[input.to_vec()], &|| Ok(())).is_err());
    }
}

#[test]
fn filters_use_only_typed_literal_comparison_and_report_explicit_skips() {
    for (op, value, accepted) in [(FilterOp::Eq,"0",1), (FilterOp::Ne,"0",1), (FilterOp::Gt,"0",1),
        (FilterOp::Ge,"0",2), (FilterOp::Lt,"3",1), (FilterOp::Le,"3",2)] {
        let mut spec = contract(); spec.filters.push(Filter { field:"quantity".into(), op, value:value.into() });
        let result = run(&spec, &[INPUT]);
        assert_eq!(result.counts.accepted, accepted); assert_eq!(result.counts.skipped, 2 - accepted);
    }
    let mut spec = contract(); spec.filters.push(Filter { field:"warehouse".into(), op:FilterOp::Eq, value:"A".into() });
    assert_eq!(run(&spec, &[INPUT]).counts.accepted, 2);
    spec.filters[0].value = "B".into(); assert_eq!(run(&spec, &[INPUT]).counts.skipped, 2);
    spec.filters[0] = Filter { field:"quantity".into(), op:FilterOp::Eq, value:"process.exit()".into() };
    assert!(spec.validate().is_err());
}

#[test]
fn differences_are_bounded_but_totals_are_real_and_expected_is_untouched() {
    let spec = contract(); let execution = run(&spec, &[INPUT]);
    let expected = b"sku,warehouse,quantity\n0007,A,3\n0010,A,0\n".to_vec();
    let before = hash(&expected);
    let verification = engine::verify(&spec, &execution, &expected).unwrap();
    assert!(verification.passed); assert_eq!(before, hash(&expected));
    let mut wrong = execution.rows.clone(); wrong[1][0] = "7".into(); wrong.push(vec!["0009".into(),"A".into(),"2".into()]);
    let failed = engine::verify(&spec, &execution, &csv::encode(&wrong, spec.delimiter).unwrap()).unwrap();
    assert!(!failed.passed); assert_eq!(failed.difference_count, 4); assert_eq!(failed.differences[0].row, 2);
    let many = format!("sku,warehouse,quantity\n{}", "x,B,1\n".repeat(40));
    let failed = engine::verify(&spec, &execution, many.as_bytes()).unwrap();
    assert!(failed.difference_count > MAX_ISSUES); assert_eq!(failed.differences.len(), MAX_ISSUES);
}

#[test]
fn combined_row_limit_file_limit_and_cooperative_cancellation() {
    let input = format!("sku,warehouse,quantity\n{}", "id,A,1\n".repeat(10_001));
    assert!(engine::execute(&contract(), &[input.as_bytes().to_vec(), input.as_bytes().to_vec()], &|| Ok(())).is_err());
    assert!(engine::execute(&contract(), &vec![INPUT.to_vec(); MAX_FILES + 1], &|| Ok(())).is_err());
    let session = Arc::new(session::Session::default()); let operation = session::Operation::begin(session.clone()).unwrap();
    assert!(session.cancel().unwrap());
    assert!(engine::execute(&contract(), &[INPUT.to_vec()], &|| operation.check()).is_err());
    drop(operation); assert!(!session.cancel().unwrap());
    let operation = session::Operation::begin(session.clone()).unwrap(); session.invalidate().unwrap();
    assert!(operation.check().is_err());
}

#[test]
fn source_and_output_guards_reject_links_overwrite_and_changed_identity() {
    let temp = tempfile::tempdir().unwrap(); let input = temp.path().join("input.csv");
    std::fs::write(&input, INPUT).unwrap(); let loaded = files::load(&input, MAX_FILE_BYTES).unwrap();
    #[cfg(windows)]
    { assert!(std::fs::write(&input, b"changed").is_err()); assert!(std::fs::rename(temp.path(), temp.path().with_extension("moved")).is_err()); }
    let source = loaded.source.clone(); drop(loaded);
    std::fs::write(&input, b"changed").unwrap(); assert!(files::reload(&source).is_err());
    let hardlink = temp.path().join("hardlink.csv"); std::fs::hard_link(&input, &hardlink).unwrap();
    assert!(files::load(&hardlink, MAX_FILE_BYTES).is_err());
    assert!(files::validate_path(&temp.path().join("../escape")).is_err());
    assert!(files::validate_path(std::path::Path::new("relative.csv")).is_err());
    let output = temp.path().join("output"); std::fs::create_dir(&output).unwrap();
    let destination = files::select_output(&output).unwrap(); let root = files::output_root(&destination).unwrap();
    { let mut writer = files::Writer::new(&root); writer.write("owned.csv", INPUT).unwrap(); }
    assert!(!output.join("owned.csv").exists());
    std::fs::write(output.join("keep.csv"), b"keep").unwrap();
    { let mut writer = files::Writer::new(&root); assert!(writer.write("keep.csv", INPUT).is_err()); assert!(writer.write("../escape", INPUT).is_err()); }
    assert_eq!(std::fs::read(output.join("keep.csv")).unwrap(), b"keep");
    assert!(files::select_output(&output).is_err());
}

#[cfg(windows)]
#[test]
fn junction_and_device_ads_paths_fail_closed() {
    use std::os::windows::process::CommandExt;
    let temp = tempfile::tempdir().unwrap(); let target = temp.path().join("target");
    std::fs::create_dir(&target).unwrap(); std::fs::write(target.join("input.csv"), INPUT).unwrap();
    let link = temp.path().join("junction");
    let result = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&target)
        .creation_flags(0x08000000).output().unwrap();
    assert!(result.status.success()); assert!(files::load(&link.join("input.csv"), MAX_FILE_BYTES).is_err());
    for path in [r"\\server\share\file.csv", r"\\?\C:\file.csv", r"C:\file.csv:stream", r"C:\folder.\file.csv"] {
        assert!(files::validate_path(std::path::Path::new(path)).is_err());
    }
}
