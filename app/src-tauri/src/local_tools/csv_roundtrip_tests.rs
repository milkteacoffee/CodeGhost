use super::{contract::*, csv, engine};

const BOM_BYTES: usize = 3;
const RECORD_END_BYTES: usize = 2;
const QUOTED_EMPTY_RECORD_BYTES: usize = 4;
const DELIMITERS: [Delimiter; 3] = [Delimiter::Comma, Delimiter::Semicolon, Delimiter::Tab];

#[test]
fn single_empty_csv_roundtrips_and_accounts_for_quotes() {
    let rows = vec![
        vec!["value".into()],
        vec![String::new()],
        vec!["plain".into()],
        vec![String::new()],
        vec!["逗号,分号;制表\t和\"换行\n".into()],
    ];
    for delimiter in DELIMITERS {
        let encoded = csv::encode(&rows, delimiter).unwrap();
        assert_eq!(csv::parse(&encoded, delimiter).unwrap(), rows);
        assert_eq!(
            csv::encoded_row_bytes(&[String::new()], delimiter),
            QUOTED_EMPTY_RECORD_BYTES
        );
        assert_eq!(
            encoded.len(),
            BOM_BYTES
                + rows
                    .iter()
                    .map(|row| csv::encoded_row_bytes(row, delimiter))
                    .sum::<usize>()
        );
        assert!(encoded
            .windows(QUOTED_EMPTY_RECORD_BYTES)
            .any(|bytes| bytes == b"\"\"\r\n"));
    }
}

#[test]
fn multi_column_empty_csv_keeps_existing_representation() {
    let rows = vec![
        vec!["left".into(), "right".into()],
        vec![String::new(), String::new()],
    ];
    for delimiter in DELIMITERS {
        let encoded = csv::encode(&rows, delimiter).unwrap();
        assert_eq!(csv::parse(&encoded, delimiter).unwrap(), rows);
        assert_eq!(
            csv::encoded_row_bytes(&rows[1], delimiter),
            RECORD_END_BYTES + 1
        );
        assert_eq!(
            &encoded[encoded.len() - RECORD_END_BYTES - 1..],
            &[delimiter.byte(), b'\r', b'\n']
        );
    }
}

#[test]
fn blank_empty_csv_records_remain_rejected() {
    for delimiter in DELIMITERS {
        for input in [
            b"value\n\n".as_slice(),
            b"value\r\n\r\n",
            b"\nvalue\n",
            b"value\n\nplain\n",
        ] {
            assert!(csv::parse(input, delimiter)
                .unwrap_err()
                .contains("空白记录行"));
        }
        assert_eq!(
            csv::parse(b"value\r\n\"\"\r\n", delimiter).unwrap(),
            vec![vec!["value".to_string()], vec![String::new()]]
        );
    }
}

#[test]
fn empty_csv_output_byte_limit_includes_empty_record_quotes() {
    for delimiter in DELIMITERS {
        let mut rows =
            vec![vec!["x".repeat(MAX_FIELD_BYTES)]; MAX_OUTPUT_BYTES / MAX_FIELD_BYTES - 1];
        let occupied = BOM_BYTES
            + rows
                .iter()
                .map(|row| csv::encoded_row_bytes(row, delimiter))
                .sum::<usize>();
        let remaining = MAX_OUTPUT_BYTES - occupied - RECORD_END_BYTES - QUOTED_EMPTY_RECORD_BYTES;
        assert!(remaining <= MAX_FIELD_BYTES);
        rows.push(vec!["x".repeat(remaining)]);
        rows.push(vec![String::new()]);
        let encoded = csv::encode(&rows, delimiter).unwrap();
        assert_eq!(encoded.len(), MAX_OUTPUT_BYTES);
        assert_eq!(csv::parse(&encoded, delimiter).unwrap(), rows);
        let last_nonempty = rows.len() - 2;
        rows[last_nonempty][0].push('x');
        assert!(csv::encode(&rows, delimiter).unwrap_err().contains("4 MiB"));
    }
}

#[test]
fn optional_empty_csv_projection_is_readable_after_successful_verification() {
    let mut contract = super::tests::contract();
    contract.fields[2].kind = FieldKind::String;
    contract.fields[2].required = false;
    contract.output = vec![Mapping {
        from: "quantity".into(),
        to: "quantity".into(),
    }];
    let result = engine::execute(
        &contract,
        &[b"sku,warehouse,quantity\n0001,A,\n".to_vec()],
        &|| Ok(()),
    )
    .unwrap();
    assert_eq!(result.counts.accepted, 1);
    assert!(
        engine::verify(&contract, &result, b"quantity\n\"\"\n")
            .unwrap()
            .passed
    );
    assert_eq!(
        csv::parse(result.output.as_ref().unwrap(), contract.delimiter).unwrap(),
        result.rows
    );
}
