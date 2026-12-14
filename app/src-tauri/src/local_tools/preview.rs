use super::contract::{Delimiter, MAX_SOURCE_BYTES};
use super::csv;
use super::files;
use super::session::{Operation, Role, Selection};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFile {
    pub name: String, pub sha256: String, pub headers: Vec<String>, pub rows: Vec<Vec<String>>,
    pub total_rows: usize, pub shown_rows: usize, pub cell_character_limit: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview { pub inputs: Vec<PreviewFile>, pub expected: PreviewFile, pub notice: String }

pub fn preview(selection: &Selection, delimiter: Delimiter, operation: &Operation) -> Result<Preview, String> {
    let inputs = selection.samples.get(&Role::Inputs).filter(|items| !items.is_empty()).ok_or("先选择制作输入")?;
    let expected = selection.samples.get(&Role::Expected).and_then(|items| items.first()).ok_or("先选择制作期望输出")?;
    let mut total = 0;
    let mut read = |source: &super::contract::Source| -> Result<PreviewFile, String> {
        operation.check()?;
        let loaded = files::reload(source)?;
        total += loaded.bytes.len();
        if total > MAX_SOURCE_BYTES { return Err("制作样本超出合计字节上限".into()); }
        let rows = csv::parse(&loaded.bytes, delimiter)?;
        Ok(PreviewFile { name: source.name.clone(), sha256: source.sha256.clone(), headers: rows[0].clone(),
            rows: rows.iter().skip(1).take(3).map(|row| row.iter().map(|value| value.chars().take(80).collect()).collect()).collect(),
            total_rows: rows.len() - 1, shown_rows: (rows.len() - 1).min(3), cell_character_limit: 80 })
    };
    let inputs = inputs.iter().map(&mut read).collect::<Result<Vec<_>, _>>()?;
    let expected = read(expected)?;
    let result = Preview { inputs, expected, notice: "仅制作输入和制作期望的列名及前 3 条记录；每格最多 80 字符。未展示的内容不发送，保留样本永不进入此预览。预览不是完整验收，完整文件仅本地执行。".into() };
    if serde_json::to_vec(&result).map_err(|_| "预览序列化失败")?.len() > 16 * 1024 {
        return Err("预览超过 16 KiB，请选择更小的脱敏制作样本；不会暗中截断发送".into());
    }
    Ok(result)
}
