use std::process::Command;

#[test]
fn normalizes_example_without_losing_leading_zeros() {
    let output = Command::new(env!("CARGO_BIN_EXE_codeghost-csv"))
        .arg("examples/orders.csv")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        output.stdout,
        b"\xef\xbb\xbfid,item,quantity\r\n001,\"Tea, green\",3\r\n002,Milk,1\r\n"
    );
}

#[test]
fn ragged_input_emits_no_partial_output() {
    let output = Command::new(env!("CARGO_BIN_EXE_codeghost-csv"))
        .arg("tests/ragged.csv")
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("record 3"));
}
