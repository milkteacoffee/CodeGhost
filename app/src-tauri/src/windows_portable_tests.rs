use super::*;

#[test]
fn windows_10_and_11_are_accepted_without_claiming_other_platforms() {
    for build in [10240, 19045, 22000, 22631, 26100] { assert!(validate_windows(10, 0, build).is_ok()); }
    for (major, minor, build) in [(6, 1, 7601), (6, 3, 9600), (10, 0, 10239), (10, 1, 19045), (11, 0, 26100)] {
        assert!(validate_windows(major, minor, build).is_err());
    }
}

#[test]
fn evergreen_versions_use_numeric_admission_and_reject_preview_channels() {
    for version in ["125.0.2535.41", "156.0.4314.50", "200.0.0.0"] { assert!(validate_webview(version).is_ok()); }
    for version in ["", "124.9.9999.999", "99.0.0.0", "125.0.1", "125.0.0.0.1", "125..0.0", "125.0.0.0 beta",
        "156.0.0.0 dev", "156.0.0.0 canary", "156.0.0.-1", "156.0.0.4294967296", "https://example.test/156.0.0.0", "156.0.0.0\n"] {
        assert!(validate_webview(version).is_err(), "{version}");
    }
    assert!(validate_webview(&format!("125.0.0.{}", "0".repeat(65))).is_err());
}

#[test]
fn matching_machine_user_and_app_policy_overrides_fail_closed() {
    for category in POLICY_CATEGORIES {
        for application in ["*", "com.codeghost.dev", "renamed.exe"] {
            let result = validate_policies(|candidate_category, candidate_app|
                Ok(candidate_category == category && candidate_app == application), "renamed.exe");
            assert!(result.is_err(), "{category}/{application}");
        }
    }
    assert!(validate_policies(|_, _| Ok(false), "CodeGhost.exe").is_ok());
    assert_eq!(validate_policies(|_, _| Err("policy access denied".into()), "CodeGhost.exe").unwrap_err(), "policy access denied");
}
