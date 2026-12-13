use codeghost_csv::{parse, project, Delimiter};
use std::process::{Command, Output};

fn cli(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_codeghost-csv"))
        .args(args)
        .output()
        .unwrap()
}
fn table(text: &str) -> Vec<Vec<String>> {
    parse(text.as_bytes(), Delimiter::Comma).unwrap()
}

#[test]
fn two_batches_and_independent_oracles() {
    for (input, expected) in [
        ("examples/orders.csv", "examples/expected.csv"),
        ("examples/next.csv", "examples/next-expected.csv"),
    ] {
        let output = cli(&[
            input,
            "--columns",
            "examples/columns.csv",
            "--expect",
            expected,
        ]);
        assert!(output.status.success(), "{:?}", output.stderr);
        assert!(output.stdout.is_empty());
    }
    let output = cli(&["examples/next.csv", "--columns", "examples/columns.csv"]);
    assert!(output.status.success());
    assert_eq!(
        output.stdout,
        b"\xef\xbb\xbfitem,id\r\nCoffee,003\r\n,004\r\n"
    );
}

#[test]
fn bad_reference_and_changed_headers_fail_closed() {
    for (input, reference, message) in [
        (
            "examples/orders.csv",
            "examples/next-expected.csv",
            "record 2",
        ),
        ("examples/expected.csv", "examples/expected.csv", "column 1"),
        ("tests/ragged.csv", "examples/expected.csv", "record 3"),
    ] {
        let output = cli(&[
            input,
            "--columns",
            "examples/columns.csv",
            "--expect",
            reference,
        ]);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8_lossy(&output.stderr).contains(message));
    }
}
#[test]
fn refuses_ambiguous_or_incomplete_rules() {
    for rule in [
        "a,b",
        "a,b\na\nb",
        "a,b\nc",
        "a,b\na,a",
        "a,b\n ",
        "a,a\na",
        "a, \na",
    ] {
        assert!(project(table("a,b\n01,2"), &table(rule)).is_err());
    }
    for input in ["a,b\n01", "b,a\n2,01", "a,b,c\n01,2,3", "a\n01"] {
        assert!(project(table(input), &table("a,b\nb")).is_err());
    }
}
#[test]
fn revised_rule_does_not_change_the_original() {
    let old = table("a,b\nb,a");
    let new = table("b,a\nb,a");
    let expected = table("b,a\n\"x\ny\",001");
    assert_eq!(project(expected.clone(), &new).unwrap(), expected);
    assert_eq!(project(table("a,b\n001,\"x\ny\""), &old).unwrap(), expected);
}
#[test]
fn rejects_incomplete_options() {
    for options in [
        vec!["--columns"],
        vec!["--expect"],
        vec!["--columns", "x", "--columns", "x"],
        vec!["--other", "x"],
    ] {
        let mut args = vec!["examples/orders.csv"];
        args.extend(options);
        let result = cli(&args);
        assert!(!result.status.success() && result.stdout.is_empty());
    }
}
