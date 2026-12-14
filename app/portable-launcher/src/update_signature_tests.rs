use super::*;
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};

fn signed(id: &'static str) -> (Release, PinnedKey) {
    let private = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    let pair = Ed25519KeyPair::from_pkcs8(private.as_ref()).unwrap();
    let key = PinnedKey {
        id,
        public_key: pair.public_key().as_ref().try_into().unwrap(),
        valid_from: 90,
        valid_until: 210,
    };
    let mut proof = ManifestSignature {
        key_id: id.into(),
        source_commit: "c".repeat(40),
        issued_at: 100,
        expires_at: 200,
        target: TARGET.into(),
        signature: String::new(),
    };
    let mut release = Release {
        version: "0.0.6.3".into(),
        sha256: "a".repeat(64),
        manifest_signature: None,
    };
    let message = proof.message(&release.version, &release.sha256).unwrap();
    let sig = pair.sign(&message);
    proof.signature = sig
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    release.manifest_signature = Some(proof);
    (release, key)
}

#[test]
fn signed_release_binds_version_source_payload_platform_key_and_expiry() {
    let (release, key) = signed("first");
    let keys = [key];
    let verify = |candidate: &Release| verify_at(candidate, Some(&keys), 150);
    verify(&release).unwrap();
    let raw = serde_json::to_value(&release).unwrap();
    for (path, changed) in [
        ("/version", serde_json::json!("0.0.6.4")),
        ("/sha256", serde_json::json!("b".repeat(64))),
        (
            "/manifestSignature/source_commit",
            serde_json::json!("d".repeat(40)),
        ),
        (
            "/manifestSignature/source_commit",
            serde_json::json!("d".repeat(7)),
        ),
        ("/manifestSignature/key_id", serde_json::json!("other")),
        ("/manifestSignature/target", serde_json::json!("macos")),
        ("/manifestSignature/issued_at", serde_json::json!(101)),
        ("/manifestSignature/expires_at", serde_json::json!(201)),
        (
            "/manifestSignature/signature",
            serde_json::json!("00".repeat(64)),
        ),
        (
            "/manifestSignature/signature",
            serde_json::json!("é".repeat(64)),
        ),
        ("/manifestSignature", serde_json::Value::Null),
    ] {
        let mut altered = raw.clone();
        *altered.pointer_mut(path).unwrap() = changed;
        assert!(
            verify(&serde_json::from_value(altered).unwrap()).is_err(),
            "{path}"
        );
    }
    let mut extra = raw;
    extra["manifestSignature"]["public_key"] = serde_json::json!("aa".repeat(32));
    assert!(serde_json::from_value::<Release>(extra).is_err());
    assert!(verify_at(&release, None, 150).is_err());
}

#[test]
fn rotation_requires_independently_pinned_keys_and_valid_windows() {
    let (first, old) = signed("first");
    let (second, new) = signed("next");
    let keys = [old, new];
    for release in [&first, &second] {
        for now in [100, 199] {
            verify_at(release, Some(&keys), now).unwrap();
        }
        for now in [99, 200] {
            assert!(verify_at(release, Some(&keys), now).is_err());
        }
    }
    assert!(verify_at(&first, Some(&keys[1..]), 150).is_err());
    verify_at(&second, Some(&keys[1..]), 150).unwrap();
    let (_, mut other) = signed("first");
    assert!(verify_at(&first, Some(std::slice::from_ref(&other)), 150).is_err());
    other.public_key = keys[0].public_key;
    other.valid_until = 199;
    assert!(verify_at(&first, Some(&[other]), 150).is_err());
    let mut unsigned = first;
    unsigned.manifest_signature = None;
    assert!(verify_at(&unsigned, Some(&[]), 150).is_err());
    verify_at(&unsigned, None, 150).unwrap();
}
