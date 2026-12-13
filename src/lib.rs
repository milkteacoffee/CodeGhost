//! Bounded UTF-8 CSV codec. Parsing preserves fields without type inference.
pub const MAX_ROWS: usize = 20_000;
pub const MAX_COLUMNS: usize = 64;
pub const MAX_FIELD_BYTES: usize = 8192;
pub const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

/// Apply a two-record recipe (exact source header, ordered output subset).
/// Fails before returning any rows if the schema or a record has changed width.
pub fn project(
    mut rows: Vec<Vec<String>>,
    rule: &[Vec<String>],
) -> Result<Vec<Vec<String>>, String> {
    let [source, selected] = rule else {
        return Err("Column rule requires exactly two records".into());
    };
    for names in [source, selected] {
        if names.is_empty()
            || names.len() > MAX_COLUMNS
            || names
                .iter()
                .enumerate()
                .any(|(i, name)| name.trim().is_empty() || names[..i].contains(name))
        {
            return Err("Column names must be nonempty and unique".into());
        }
    }
    let header = rows.first().ok_or("Missing header")?;
    if source != header {
        let index = source
            .iter()
            .zip(header)
            .position(|(a, b)| a != b)
            .unwrap_or(source.len().min(header.len()));
        return Err(format!(
            "Header changed at column {}. Check the rule before reuse",
            index + 1
        ));
    }
    let columns = selected
        .iter()
        .map(|name| {
            source
                .iter()
                .position(|s| s == name)
                .ok_or("Unknown output column")
        })
        .collect::<Result<Vec<_>, _>>()?;
    for (i, row) in rows.iter_mut().enumerate() {
        if row.len() != source.len() {
            return Err(format!(
                "Column count differs from header at record {}",
                i + 1
            ));
        }
        *row = columns
            .iter()
            .map(|&index| std::mem::take(&mut row[index]))
            .collect();
    }
    Ok(rows)
}

#[derive(Debug, Clone, Copy)]
pub enum Delimiter {
    Comma,
    Semicolon,
    Tab,
}
impl Delimiter {
    pub fn byte(self) -> u8 {
        match self {
            Self::Comma => b',',
            Self::Semicolon => b';',
            Self::Tab => b'\t',
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum QuoteState {
    Start,
    Bare,
    Quoted,
    Closed,
}

pub fn parse(bytes: &[u8], delimiter: Delimiter) -> Result<Vec<Vec<String>>, String> {
    let text =
        std::str::from_utf8(bytes).map_err(|_| "CSV 必须为 UTF-8，不能自动猜测 GBK/二进制编码")?;
    let raw = text.strip_prefix('\u{feff}').unwrap_or(text).as_bytes();
    let mut parser = Parser {
        rows: Vec::new(),
        row: Vec::new(),
        field: Vec::new(),
        state: QuoteState::Start,
    };
    let mut offset = 0;
    while offset < raw.len() {
        let byte = raw[offset];
        if byte == 0 {
            return Err("CSV 不接受 NUL 字节".into());
        }
        let quoted = parser.state == QuoteState::Quoted;
        if !quoted && (byte == b'\n' || byte == b'\r') {
            if byte == b'\r' {
                if raw.get(offset + 1) != Some(&b'\n') {
                    return Err("CSV 记录分隔只支持 LF 或 CRLF".into());
                }
                offset += 1;
            }
            parser.finish_row()?;
        } else if !quoted && byte == delimiter.byte() {
            parser.finish_field()?;
        } else {
            parser.push(byte)?;
        }
        offset += 1;
    }
    if parser.state == QuoteState::Quoted {
        return Err("CSV 引号未闭合".into());
    }
    if parser.state != QuoteState::Start || !parser.row.is_empty() || !parser.field.is_empty() {
        parser.finish_row()?;
    }
    if parser.rows.is_empty() {
        return Err("CSV 为空，缺少标题行".into());
    }
    Ok(parser.rows)
}

struct Parser {
    rows: Vec<Vec<String>>,
    row: Vec<String>,
    field: Vec<u8>,
    state: QuoteState,
}

impl Parser {
    fn push(&mut self, byte: u8) -> Result<(), String> {
        match (self.state, byte) {
            (QuoteState::Start, b'"') => self.state = QuoteState::Quoted,
            (QuoteState::Quoted, b'"') => self.state = QuoteState::Closed,
            (QuoteState::Closed, b'"') => {
                self.field.push(byte);
                self.state = QuoteState::Quoted;
            }
            (QuoteState::Closed, _) | (QuoteState::Bare, b'"') => {
                return Err("CSV 引号位置无效；引号后只能是分隔符或换行".into())
            }
            (QuoteState::Start, _) => {
                self.state = QuoteState::Bare;
                self.field.push(byte);
            }
            _ => self.field.push(byte),
        }
        if self.field.len() > MAX_FIELD_BYTES {
            return Err("CSV 字段超过 8192 UTF-8 字节".into());
        }
        Ok(())
    }

    fn finish_field(&mut self) -> Result<(), String> {
        let value =
            String::from_utf8(std::mem::take(&mut self.field)).map_err(|_| "CSV 字段编码无效")?;
        self.row.push(value);
        self.state = QuoteState::Start;
        if self.row.len() > MAX_COLUMNS {
            return Err("CSV 超过 64 列".into());
        }
        Ok(())
    }

    fn finish_row(&mut self) -> Result<(), String> {
        if self.state == QuoteState::Start && self.row.is_empty() && self.field.is_empty() {
            return Err("CSV 含空白记录行；请显式清理后重新选择，平台不会静默跳过".into());
        }
        self.finish_field()?;
        self.rows.push(std::mem::take(&mut self.row));
        if self.rows.len() > MAX_ROWS + 1 {
            return Err("CSV 超过 20000 条数据记录".into());
        }
        Ok(())
    }
}

fn needs_quotes(value: &str, columns: usize, delimiter: Delimiter) -> bool {
    (columns == 1 && value.is_empty())
        || value
            .bytes()
            .any(|item| [delimiter.byte(), b'"', b'\r', b'\n'].contains(&item))
}

pub fn encode(rows: &[Vec<String>], delimiter: Delimiter) -> Result<Vec<u8>, String> {
    if rows.is_empty() || rows.len() > MAX_ROWS + 1 {
        return Err("??????".into());
    }
    let mut output = vec![0xef, 0xbb, 0xbf];
    for row in rows {
        if row.is_empty()
            || row.len() > MAX_COLUMNS
            || row
                .iter()
                .any(|v| v.len() > MAX_FIELD_BYTES || v.contains('\0'))
        {
            return Err("???????".into());
        }
        if output.len() + encoded_row_bytes(row, delimiter) > MAX_OUTPUT_BYTES {
            return Err("输出超过 4 MiB，已拒绝而非截断".into());
        }
        for (column, value) in row.iter().enumerate() {
            if column > 0 {
                output.push(delimiter.byte());
            }
            let quoted = needs_quotes(value, row.len(), delimiter);
            if quoted {
                output.push(b'"');
            }
            for byte in value.bytes() {
                output.push(byte);
                if quoted && byte == b'"' {
                    output.push(byte);
                }
            }
            if quoted {
                output.push(b'"');
            }
        }
        output.extend_from_slice(b"\r\n");
        if output.len() > MAX_OUTPUT_BYTES {
            return Err("输出超过 4 MiB，已拒绝而非截断".into());
        }
    }
    Ok(output)
}

pub fn encoded_row_bytes(row: &[String], delimiter: Delimiter) -> usize {
    row.iter()
        .map(|value| {
            let quoted = needs_quotes(value, row.len(), delimiter);
            value.len()
                + if quoted {
                    2 + value.bytes().filter(|item| *item == b'"').count()
                } else {
                    0
                }
        })
        .sum::<usize>()
        + row.len().saturating_sub(1)
        + 2
}
