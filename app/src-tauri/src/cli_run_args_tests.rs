use super::{OutputFormat, RunOptions};

fn parse(items: &[&str]) -> Result<Option<RunOptions>, String> {
    RunOptions::parse(&items.iter().map(|item| item.to_string()).collect::<Vec<_>>())
}

#[test]
fn rejects_empty_workspace_instead_of_running_in_current_directory() {
    for input in [vec!["-p", "任务", "-w", ""], vec!["-p", "任务", "--workspace", "   "]] {
        assert!(parse(&input).unwrap_err().contains("工作目录"));
    }
}

#[test]
fn rejects_empty_model_instead_of_silently_selecting_another_model() {
    for value in ["", " ", "\t"] {
        assert!(parse(&["-p", "任务", "--model", value]).is_err());
    }
}

#[test]
fn rejects_unknown_short_flags_without_echoing_possible_credentials() {
    for flag in ["-x", "-api-key=fixture-secret", "-p=fixture-secret"] {
        let error = parse(&["-p", "任务", flag]).unwrap_err();
        assert!(error.contains("未知参数"));
        assert!(!error.contains("fixture-secret"));
    }
}

#[test]
fn rejects_flags_consumed_as_missing_values() {
    for flag in ["-p", "-w", "-m", "-o", "--max-rounds"] {
        assert!(parse(&[flag, "--allow-write", "-p", "任务"]).is_err(), "{flag}");
        assert!(parse(&["-p", "任务", flag, "--help"]).is_err(), "{flag}");
    }
}

#[test]
fn rejects_duplicate_singleton_options_including_aliases() {
    for suffix in [
        vec!["-p", "另一个任务"],
        vec!["-w", "one", "--workspace", "two"],
        vec!["-m", "one", "--model", "two"],
        vec!["-o", "json", "--output-format", "text"],
        vec!["--max-rounds", "1", "--max-rounds", "2"],
        vec!["--allow-write", "--allow-write"],
    ] {
        let mut input = vec!["--prompt", "任务"];
        input.extend(suffix);
        assert!(parse(&input).unwrap_err().contains("重复"));
    }
}

#[test]
fn literal_separator_allows_flag_like_tasks_without_authorizing_writes() {
    let parsed = parse(&["--", "--allow-write", "--api-key=not-a-key", "-h"]).unwrap().unwrap();
    assert_eq!(parsed.prompt, "--allow-write --api-key=not-a-key -h");
    assert!(!parsed.allow_write);
    assert!(parsed.api_key.is_none());
}

#[test]
fn separator_preserves_existing_prompt_and_quoted_text() {
    let parsed = parse(&["-p", "引号\"与中文\n", "--", "-x", "C:\\project"]).unwrap().unwrap();
    assert_eq!(parsed.prompt, "引号\"与中文\n -x C:\\project");
    assert!(parse(&["--"]).is_err());
}

#[test]
fn preserves_positional_legacy_and_output_aliases() {
    let parsed = parse(&["修复", "登录超时", "-w", "./repo", "-o", "NDJSON", "--max-rounds", "2"])
        .unwrap().unwrap();
    assert_eq!(parsed.prompt, "修复 登录超时");
    assert_eq!(parsed.workspace.as_deref(), Some("./repo"));
    assert_eq!(parsed.output_format, OutputFormat::StreamJson);
    assert_eq!(parsed.max_rounds, Some(2));
    assert!(parse(&["-h"]).unwrap().is_none());
}

#[test]
fn numeric_errors_do_not_echo_untrusted_values() {
    for value in ["fixture-secret", "-1", "4294967296"] {
        let error = parse(&["-p", "任务", "--max-rounds", value]).unwrap_err();
        assert!(!error.contains(value));
    }
}

#[test]
fn missing_option_values_are_rejected_for_each_flag() {
    for flag in ["-p", "--workspace", "-m", "--output-format", "--max-rounds"] {
        assert!(parse(&[flag]).is_err());
    }
}

#[cfg(feature = "native-cli-runtime")]
#[test]
fn credential_options_are_single_use_and_redacted() {
    for suffix in [vec!["--api-key", "-h"], vec!["--api-key=fixture-secret"],
        vec!["--api-key", "fixture-secret", "--api-key", "another-secret"]] {
        let mut input = vec!["-p", "任务"];
        input.extend(suffix);
        let error = parse(&input).unwrap_err();
        assert!(!error.contains("fixture-secret") && !error.contains("another-secret"));
    }
    let parsed = parse(&["-p", "任务", "--api-key", "fixture-secret"]).unwrap().unwrap();
    assert!(!format!("{parsed:?}").contains("fixture-secret"));
}
