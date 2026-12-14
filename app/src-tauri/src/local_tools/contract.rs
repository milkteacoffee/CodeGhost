use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub const ENGINE: &str = "csv-rules-v1";
pub const MAX_FILES: usize = 8;
pub const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_SOURCE_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_ROWS: usize = 20_000;
pub const MAX_COLUMNS: usize = 64;
pub const MAX_FIELD_BYTES: usize = 8192;
pub const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_ISSUES: usize = 20;
pub const MAX_EXECUTION_MS: u128 = 10_000;
pub const OPERATIONS: [&str; 5] = ["append", "select", "filter", "required", "unique"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contract {
    pub schema_version: u32,
    pub tool_id: String,
    pub name: String,
    pub delimiter: Delimiter,
    pub fields: Vec<Field>,
    pub output: Vec<Mapping>,
    pub filters: Vec<Filter>,
    pub unique_key: Vec<String>,
    pub policies: Policies,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Delimiter { Comma, Semicolon, Tab }

impl Delimiter {
    pub fn byte(self) -> u8 {
        match self { Self::Comma => b',', Self::Semicolon => b';', Self::Tab => b'\t' }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Field { pub name: String, pub kind: FieldKind, pub required: bool }

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FieldKind { String, NonNegativeInteger }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Mapping { pub from: String, pub to: String }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Filter { pub field: String, pub op: FilterOp, pub value: String }

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FilterOp { Eq, Ne, Gt, Ge, Lt, Le }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policies {
    pub unknown_columns: String, pub invalid_rows: String, pub duplicate_keys: String,
    pub blank_rows: String, pub formula_cells: String,
}

impl Contract {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1 || self.tool_id.len() < 3 || self.tool_id.len() > 48
            || !self.tool_id.starts_with(|item: char| item.is_ascii_lowercase())
            || !self.tool_id.bytes().all(|item| item.is_ascii_lowercase() || item.is_ascii_digit() || b"_-".contains(&item)) {
            return Err("合同版本或工具标识无效（3～48 位小写字母/数字/_/-，字母开头）".into());
        }
        valid_name(&self.name)?;
        if self.fields.is_empty() || self.fields.len() > MAX_COLUMNS || self.output.is_empty()
            || self.output.len() > MAX_COLUMNS || self.filters.len() > 16 {
            return Err("合同字段/输出必须为 1～64 个，过滤条件至多 16 个".into());
        }
        let names = unique_names(self.fields.iter().map(|item| item.name.as_str()))?;
        unique_names(self.output.iter().map(|item| item.to.as_str()))?;
        for mapping in &self.output {
            if !names.contains(mapping.from.as_str()) { return Err("输出映射引用了未知字段".into()); }
        }
        let keys = unique_names(self.unique_key.iter().map(String::as_str))?;
        if keys.iter().any(|name| !names.contains(name)) { return Err("重复键引用了未知字段".into()); }
        for filter in &self.filters { self.validate_filter(filter)?; }
        let policy = &self.policies;
        if policy.unknown_columns != "reject" || policy.invalid_rows != "fail"
            || policy.duplicate_keys != "fail" || policy.blank_rows != "reject" || policy.formula_cells != "reject" {
            return Err("首版只支持未知列/空行/公式拒绝、异常与重复整批失败政策".into());
        }
        Ok(())
    }

    fn validate_filter(&self, filter: &Filter) -> Result<(), String> {
        let field = self.fields.iter().find(|item| item.name == filter.field).ok_or("过滤引用了未知字段")?;
        if filter.value.len() > MAX_FIELD_BYTES { return Err("过滤值超限".into()); }
        if matches!(filter.op, FilterOp::Gt | FilterOp::Ge | FilterOp::Lt | FilterOp::Le)
            && field.kind != FieldKind::NonNegativeInteger {
            return Err("大小比较只接受非负整数字段，不支持动态表达式".into());
        }
        if field.kind == FieldKind::NonNegativeInteger && integer(&filter.value).is_none() {
            return Err("数字过滤值必须是 0～18446744073709551615 的十进制整数".into());
        }
        Ok(())
    }
}

pub fn integer(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|item| item.is_ascii_digit()) { return None; }
    value.parse().ok()
}

fn valid_name(value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 160 || value.chars().any(char::is_control) {
        return Err("名称不能为空、含控制字符或超过 160 UTF-8 字节".into());
    }
    Ok(())
}

fn unique_names<'a>(values: impl Iterator<Item = &'a str>) -> Result<HashSet<&'a str>, String> {
    let mut names = HashSet::new();
    for value in values {
        valid_name(value)?;
        if !names.insert(value) { return Err("字段名称或重复键声明重复".into()); }
    }
    Ok(names)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source { pub path: String, pub name: String, pub sha256: String, pub identity: String, pub bytes: usize }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Destination { pub path: String, pub identity: String }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    pub files_per_set: usize, pub file_bytes: usize, pub source_bytes: usize, pub rows_per_set: usize,
    pub columns: usize, pub field_bytes: usize, pub output_bytes: usize, pub execution_ms: u128,
}

impl Default for Limits {
    fn default() -> Self {
        Self { files_per_set: MAX_FILES, file_bytes: MAX_FILE_BYTES, source_bytes: MAX_SOURCE_BYTES,
            rows_per_set: MAX_ROWS, columns: MAX_COLUMNS, field_bytes: MAX_FIELD_BYTES,
            output_bytes: MAX_OUTPUT_BYTES, execution_ms: MAX_EXECUTION_MS }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Frozen {
    pub engine: String, pub contract: Contract, pub inputs: Vec<Source>, pub expected: Source,
    pub holdout: Vec<Source>, pub holdout_expected: Source, pub destination: Destination,
    pub allowed_operations: Vec<String>, pub limits: Limits, pub output_encoding: String,
}

pub fn hash(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
pub fn json_bytes(value: &impl Serialize) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(value).map_err(|_| "工具记录序列化失败".into())
}
