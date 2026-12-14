use super::contract::*;
use super::csv;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Issue { pub file: usize, pub row: usize, pub rule: String, pub message: String }

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Counts {
    pub processed: usize, pub accepted: usize, pub rejected: usize, pub skipped: usize,
    pub issues_total: usize, pub issues: Vec<Issue>, pub rules: BTreeMap<String, usize>,
}

impl Counts {
    fn hit(&mut self, rule: &str) { *self.rules.entry(rule.to_string()).or_default() += 1; }
    fn issue(&mut self, file: usize, row: usize, rule: &str, message: &str) {
        self.issues_total += 1;
        if self.issues.len() < MAX_ISSUES {
            self.issues.push(Issue { file, row, rule: rule.into(), message: message.into() });
        }
    }
}

pub struct Execution {
    pub rows: Vec<Vec<String>>, pub counts: Counts, pub output: Option<Vec<u8>>, encoded_bytes: usize,
}

pub fn execute(contract: &Contract, inputs: &[Vec<u8>], check: &dyn Fn() -> Result<(), String>) -> Result<Execution, String> {
    contract.validate()?;
    if inputs.is_empty() || inputs.len() > MAX_FILES { return Err("输入文件数量必须为 1～8 个".into()); }
    let headers: Vec<_> = contract.fields.iter().map(|item| item.name.clone()).collect();
    let columns: Vec<_> = contract.output.iter().map(|item| headers.iter().position(|name| *name == item.from).unwrap()).collect();
    let mut result = Execution { rows: vec![contract.output.iter().map(|item| item.to.clone()).collect()],
        counts: Counts::default(), output: None, encoded_bytes: 3 };
    if result.rows[0].iter().any(|item| formula(item)) { return Err("输出列名存在公式风险前缀".into()); }
    result.encoded_bytes += csv::encoded_row_bytes(&result.rows[0], contract.delimiter);
    let mut keys = HashSet::new();
    for (file_index, bytes) in inputs.iter().enumerate() {
        check()?;
        let rows = csv::parse(bytes, contract.delimiter)?;
        if rows[0] != headers { return Err(format!("第 {} 个输入的列名/顺序与合同不符（缺列、增列、重复列均拒绝）", file_index + 1)); }
        for (row_index, row) in rows.into_iter().enumerate().skip(1) {
            check()?;
            result.counts.processed += 1;
            if result.counts.processed > MAX_ROWS { return Err("同一组输入合计超过 20000 行，未输出截断结果".into()); }
            let context = RowContext { file: file_index + 1, row: row_index + 1, headers: &headers };
            process_row(contract, row, context, &columns, &mut keys, &mut result)?;
        }
    }
    check()?;
    if result.counts.rejected == 0 { result.output = Some(csv::encode(&result.rows, contract.delimiter)?); }
    check()?;
    Ok(result)
}

struct RowContext<'a> { file: usize, row: usize, headers: &'a [String] }

fn process_row(contract: &Contract, row: Vec<String>, context: RowContext<'_>, columns: &[usize],
    keys: &mut HashSet<Vec<String>>, result: &mut Execution) -> Result<(), String> {
    let before = result.counts.issues_total;
    validate_row(contract, &row, &context, &mut result.counts);
    if before != result.counts.issues_total { result.counts.rejected += 1; return Ok(()); }
    if !contract.unique_key.is_empty() {
        let key: Vec<_> = contract.unique_key.iter().map(|name| row[context.headers.iter().position(|item| item == name).unwrap()].clone()).collect();
        result.counts.hit("unique");
        if key.iter().any(String::is_empty) || !keys.insert(key) {
            result.counts.issue(context.file, context.row, "unique", "重复键为空或与本组其他记录重复，整批失败");
            result.counts.rejected += 1;
            return Ok(());
        }
    }
    for (index, filter) in contract.filters.iter().enumerate() {
        let column = context.headers.iter().position(|name| *name == filter.field).unwrap();
        let matched = matches_filter(&row[column], filter, contract.fields[column].kind);
        result.counts.hit(&format!("filter:{}:{}", index + 1, if matched { "keep" } else { "skip" }));
        if !matched { result.counts.skipped += 1; return Ok(()); }
    }
    let projected: Vec<_> = columns.iter().map(|column| row[*column].clone()).collect();
    result.encoded_bytes += csv::encoded_row_bytes(&projected, contract.delimiter);
    if result.encoded_bytes > MAX_OUTPUT_BYTES { return Err("输出超过 4 MiB，在累积数据前拒绝扩张；没有截断成果".into()); }
    result.rows.push(projected);
    result.counts.accepted += 1;
    result.counts.hit("select");
    Ok(())
}

fn validate_row(contract: &Contract, row: &[String], context: &RowContext<'_>, counts: &mut Counts) {
    if row.len() != contract.fields.len() {
        counts.issue(context.file, context.row, "columns", "记录列数与合同不符，整批失败");
        return;
    }
    for (field, value) in contract.fields.iter().zip(row) {
        if field.required {
            counts.hit(&format!("required:{}", field.name));
            if value.is_empty() { counts.issue(context.file, context.row, &format!("required:{}", field.name), "必需字段为空"); }
        }
        if field.kind == FieldKind::NonNegativeInteger && (!value.is_empty() || field.required) {
            counts.hit(&format!("type:{}", field.name));
            if integer(value).is_none() { counts.issue(context.file, context.row, &format!("type:{}", field.name), "字段不是允许范围内的非负整数"); }
        }
        if formula(value) { counts.issue(context.file, context.row, "formula", "公式风险前缀被拒绝；没有改写原值"); }
    }
}

pub fn formula(value: &str) -> bool {
    if value.starts_with(['\t', '\r', '\n']) { return true; }
    value.trim_start().starts_with(['=', '+', '-', '@'])
}

fn matches_filter(value: &str, filter: &Filter, kind: FieldKind) -> bool {
    if kind == FieldKind::NonNegativeInteger && integer(value).is_none() { return false; }
    let comparison = if kind == FieldKind::NonNegativeInteger { integer(value).cmp(&integer(&filter.value)) }
        else { value.cmp(&filter.value) };
    match filter.op {
        FilterOp::Eq => comparison.is_eq(), FilterOp::Ne => !comparison.is_eq(), FilterOp::Gt => comparison.is_gt(),
        FilterOp::Ge => !comparison.is_lt(), FilterOp::Lt => comparison.is_lt(), FilterOp::Le => !comparison.is_gt(),
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Difference { pub row: usize, pub column: usize, pub expected: Option<String>, pub actual: Option<String> }

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Verification {
    pub passed: bool, pub counts: Counts, pub difference_count: usize, pub differences: Vec<Difference>,
    pub uncovered: Vec<String>, pub output_sha256: Option<String>,
}

pub fn verify(contract: &Contract, execution: &Execution, expected: &[u8]) -> Result<Verification, String> {
    let expected = csv::parse(expected, contract.delimiter)?;
    let mut difference_count = 0;
    let mut differences = Vec::new();
    for row_index in 0..expected.len().max(execution.rows.len()) {
        let desired = expected.get(row_index);
        let actual = execution.rows.get(row_index);
        let columns = desired.map_or(0, Vec::len).max(actual.map_or(0, Vec::len));
        for column in 0..columns {
            let left = desired.and_then(|row| row.get(column));
            let right = actual.and_then(|row| row.get(column));
            if left == right { continue; }
            difference_count += 1;
            if differences.len() < MAX_ISSUES {
                differences.push(Difference { row: row_index + 1, column: column + 1,
                    expected: left.map(|value| value.chars().take(120).collect()),
                    actual: right.map(|value| value.chars().take(120).collect()) });
            }
        }
    }
    let mut uncovered = vec!["业务样本未证明全部异常分支；需按人工用例验证边界".to_string()];
    for index in 0..contract.filters.len() {
        for branch in ["keep", "skip"] {
            let rule = format!("filter:{}:{branch}", index + 1);
            if execution.counts.rules.get(&rule).copied().unwrap_or(0) == 0 { uncovered.push(rule); }
        }
    }
    Ok(Verification { passed: execution.output.is_some() && difference_count == 0,
        counts: execution.counts.clone(), difference_count, differences, uncovered,
        output_sha256: execution.output.as_ref().map(|bytes| hash(bytes)) })
}
