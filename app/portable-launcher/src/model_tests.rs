use super::*;
use crate::test_support;

#[test]
fn embedded_cli_identity_is_optional_for_legacy_and_strict_for_new_payloads() {
    let (bytes, mut manifest) = test_support::fixture();
    assert!(test_support::payload(&bytes, &manifest)
        .manifest
        .runtime_info
        .is_none());
    let valid = serde_json::json!({"productId":"cn.modelghost.codeghost","engine":"CodeGhost","version":"0.0.5.43",
        "protocolVersion":1,"capabilities":["inspect","configuration","history","model-route"],"maxRunSeconds":86400,"networkRequests":0});
    manifest.runtime_info = Some(serde_json::from_value(valid.clone()).unwrap());
    assert_eq!(
        test_support::payload(&bytes, &manifest)
            .manifest
            .runtime_info
            .unwrap()
            .version,
        "0.0.5.43"
    );
    for (key, value) in [
        ("productId", serde_json::json!("other")),
        ("engine", serde_json::json!("other")),
        ("version", serde_json::json!("development")),
        ("protocolVersion", serde_json::json!(2)),
        ("capabilities", serde_json::json!([])),
        ("maxRunSeconds", serde_json::json!(0)),
        ("networkRequests", serde_json::json!(1)),
    ] {
        let mut invalid = valid.clone();
        invalid[key] = value;
        manifest.runtime_info = Some(serde_json::from_value(invalid).unwrap());
        assert!(manifest.validate().is_err(), "{key}");
    }
    let mut private = valid;
    private["apiKey"] = serde_json::json!("fixture-only");
    assert!(serde_json::from_value::<RuntimeIdentity>(private).is_err());
}

#[test]
fn valid_payload_binds_archive_and_required_files() {
    let (bytes, manifest) = test_support::fixture();
    assert!(manifest.validate().is_ok());
    assert_eq!(
        test_support::payload(&bytes, &manifest)
            .manifest
            .files
            .len(),
        4
    );
}

#[test]
fn paths_reject_windows_aliases_traversal_and_case_independent_devices() {
    for path in [
        "",
        "/escape",
        "../escape",
        "C:/file",
        "safe/../escape",
        "a\\b",
        "safe//file",
        "NUL.txt",
        "coM9.log",
        "lPt1/file",
        "file:stream",
        "end.",
        "end ",
        "a/?",
        "a/\n",
        "COM¹.txt",
        "lpt³/file",
        "a\u{85}b",
    ] {
        assert!(!valid_path(path), "accepted {path:?}");
    }
    for path in [
        "CodeGhost.exe",
        "runtimes/node/node_modules/@scope/file.js",
        "CONSOLE.txt",
        "com10.txt",
        "使用说明.txt",
        "资源/中文.txt",
    ] {
        assert!(valid_path(path), "rejected {path}");
    }
    assert!(!valid_path(&"a".repeat(241)));
    assert!(valid_path(&"a".repeat(240)));
}

#[test]
fn rejects_bad_profile_identity_counts_hashes_and_bounds() {
    let (_, manifest) = test_support::fixture();
    let mutations: Vec<Box<dyn Fn(&mut Manifest)>> = vec![
        Box::new(|value| value.schema_version = 2),
        Box::new(|value| value.profile = "offline".into()),
        Box::new(|value| value.platform = "windows-arm64".into()),
        Box::new(|value| value.release_accepted = true),
        Box::new(|value| value.archive_sha256 = "x".repeat(64)),
        Box::new(|value| value.archive_bytes = 0),
        Box::new(|value| value.archive_bytes = MAX_ARCHIVE_BYTES as u64 + 1),
        Box::new(|value| value.inner_source.files = 0),
        Box::new(|value| value.inner_source.commit = "z".repeat(40)),
        Box::new(|value| value.inner_source.sha256.clear()),
        Box::new(|value| value.files.clear()),
        Box::new(|value| value.files[0].path = "../escape".into()),
        Box::new(|value| value.files[0].bytes = MAX_FILE_BYTES + 1),
        Box::new(|value| value.files[0].sha256.clear()),
        Box::new(|value| value.files[0].sha256 = "d".repeat(64)),
        Box::new(|value| {
            value.files.remove(1);
        }),
        Box::new(|value| value.files[2].path = "elsewhere.exe".into()),
        Box::new(|value| {
            let mut asset = value.files[0].clone();
            asset.path = "codeghost.EXE".into();
            value.files.push(asset);
        }),
        Box::new(|value| {
            let mut asset = value.files[0].clone();
            asset.path = "resources".into();
            value.files.push(asset);
        }),
    ];
    for mutate in mutations {
        let mut invalid = manifest.clone();
        mutate(&mut invalid);
        assert!(invalid.validate().is_err());
    }
    let mut oversized = manifest.clone();
    for asset in &mut oversized.files {
        asset.bytes = MAX_FILE_BYTES;
    }
    assert!(oversized.validate().is_err());
    oversized.files = vec![manifest.files[0].clone(); MAX_FILES + 1];
    assert!(oversized.validate().is_err());
}

#[test]
fn archive_tamper_size_mismatch_and_unknown_manifest_fields_fail_closed() {
    let (mut bytes, manifest) = test_support::fixture();
    let json = serde_json::to_vec(&manifest).unwrap();
    bytes[0] ^= 1;
    assert!(Payload::parse(&bytes, &json).is_err());
    bytes[0] ^= 1;
    bytes.push(0);
    assert!(Payload::parse(&bytes, &json).is_err());
    assert!(Payload::parse(&bytes, b"{}").is_err());
    let mut value = serde_json::to_value(manifest).unwrap();
    value["unexpected"] = true.into();
    assert!(Payload::parse(&bytes, &serde_json::to_vec(&value).unwrap()).is_err());
    assert!(Payload::parse(&[], &vec![0; MAX_MANIFEST_BYTES + 1]).is_err());
}
