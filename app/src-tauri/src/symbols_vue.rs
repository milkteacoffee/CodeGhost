//! Vue 单文件组件（SFC）的精确符号解析。
//!
//! Vue SFC 是三段混合（`<template>` / `<script>` / `<style>`），不能整文件交给单一
//! grammar：template 是 HTML 方言、script 是 TS/JS、style 是 CSS。整体解析会让任一段的
//! 语法错误毁掉全部符号。
//!
//! 因此先做**顶层块切分**（只认顶层标签，不做完整 HTML 解析），再把 script 段交给
//! TS/JS grammar 解析，并把行号/字节偏移映射回原始 source。template 与 style 段当前不
//! 提取符号——组件名与 class 名属于另一类索引，不在本轮范围，如实标注而不是假装覆盖。
//!
//! 块切分的防御点（来自任务 O 的硬性要求）：
//! - 防 template 内嵌套 `<script>`：遇到顶层 `<template>`/`<style>` 整段跳过其内容，
//!   其内部出现的 `<script>` 不会被当作真实脚本块。
//! - 防属性引号：只在标签名位置识别 `<script`/`<template`/`<style>`，写在属性值里的
//!   `<script`（如 `value="<script>"`）不会触发，因为遇到其它标签名就跳到其 `>` 之后。
//! - 防注释：`<！-- ... -->` 直接跳过。
//! - 防外部脚本：`<script src="...">` 没有内联内容，跳过，不假装解析。
//! - 防未闭合块：`<script>` 没有 `</script>` 时吃到底，作为降级而非崩溃。

use crate::symbols::{ParsedSource, Precision, SymbolExtractor};

#[cfg(test)]
#[path = "symbols_vue_offsets_tests.rs"]
mod offsets_tests;

#[cfg(test)]
#[path = "symbols_vue_index_tests.rs"]
mod index_tests;

struct ScriptBlock {
    /// 脚本内容在原始 source 中的起始字节（紧跟 `<script ...>` 的 `>`）。
    content_start: usize,
    /// 脚本内容结束字节（指向 `</script` 的 `<` 或 source 末尾）。
    content_end: usize,
    /// 脚本内容第一行的 1-based 行号，用于行号偏移对齐。
    first_line: usize,
    /// 是否为 TypeScript（lang="ts"/"tsx"），否则按 JavaScript 解析。
    typescript: bool,
}

pub fn parse_vue_sfc(extractor: &mut SymbolExtractor, source: &str, relative: &str) -> ParsedSource {
    let mut parsed = ParsedSource {
        source: source.to_string(),
        identifiers: Some(Vec::new()),
        ..ParsedSource::default()
    };
    parsed.warnings.push("Vue 的 template/style 段未做精确符号解析，仅 script 段提供精确符号".into());

    let blocks = split_top_level_script_blocks(source);
    if blocks.is_empty() {
        let heuristic = crate::symbol_fallback::parse(source, relative, "Vue 文件无内联 script 段，使用启发式降级");
        parsed.symbols.extend(heuristic.symbols);
        parsed.comments.push_str(&heuristic.comments);
        return parsed;
    }

    for block in blocks {
        let virtual_path = if block.typescript { "block.ts" } else { "block.js" };
        let content = &source[block.content_start..block.content_end];
        // 用前导换行把脚本内容的行号对齐到原始 source，使 describe_symbol 产出的
        // line/column 直接对应原始文件；字节偏移则按需再映射回原始 source。
        let prepend_newlines = block.first_line - 1;
        let patched = format!("{}{}", "\n".repeat(prepend_newlines), content);
        let sub = extractor.parse(&patched, virtual_path);

        // 开标签与脚本内容同一行时（如 `<script lang="ts">const x = 1</script>`），
        // 内容相对“行首”存在列偏移，需要补回到原始列号；内容从新行开始
        // （content_start 指向换行符）则列偏移为 0。
        let column_offset = if source.as_bytes().get(block.content_start) == Some(&b'\n') {
            0
        } else {
            crate::symbol_tree::column(source, block.content_start) - 1
        };

        for mut symbol in sub.symbols {
            symbol.relative_path = relative.to_string();
            if symbol.line == block.first_line { symbol.column += column_offset; }
            parsed.symbols.push(symbol);
        }
        if let Some(mut ids) = sub.identifiers {
            for id in ids.iter_mut() {
                // patched 空间 -> 原始 source 空间：content 在 patched 中从
                // prepend_newlines 处开始，且与原始 source 的字节完全一致。
                id.start_byte = block.content_start + id.start_byte.saturating_sub(prepend_newlines);
                id.end_byte = block.content_start + id.end_byte.saturating_sub(prepend_newlines);
                if id.line == block.first_line { id.column += column_offset; }
            }
            parsed.identifiers.as_mut().unwrap().extend(ids);
        }
        for mut call in sub.calls {
            call.relative_path = relative.to_string();
            if call.line == block.first_line { call.column += column_offset; }
            parsed.calls.push(call);
        }
        parsed.comments.push_str(&sub.comments);
        parsed.warnings.extend(sub.warnings);
    }

    parsed.symbols.sort_by_key(|symbol| (symbol.line, symbol.column, symbol.precision == Precision::Heuristic));
    parsed.symbols.dedup_by(|right, left| right.line == left.line && right.column == left.column && right.name == left.name);
    parsed.identifiers.as_mut().unwrap().sort_by_key(|id| (id.line, id.column));
    parsed
}

/// 找出顶层 `<script>` 块（已排除 template/style 内部与外部脚本）。
fn split_top_level_script_blocks(source: &str) -> Vec<ScriptBlock> {
    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut blocks = Vec::new();
    let mut i = 0;
    while i < len {
        let lt = match find_byte(bytes, i, b'<') {
            Some(p) => p,
            None => break,
        };
        // 注释：<!-- ... --> 直接跳过（防注释里的假标签）。
        if source[lt..].starts_with("<!--") {
            i = match find_sub(source, lt, "-->") {
                Some(end) => end,
                None => break,
            };
            continue;
        }
        // 读取标签名（大小写不敏感）。
        let tag_start = lt + 1;
        let mut j = tag_start;
        while j < len && bytes[j].is_ascii_alphabetic() {
            j += 1;
        }
        if j == tag_start {
            // 不是标签名（如 `</script>` 的 `/`）。
            i = lt + 1;
            continue;
        }
        let tag = source[tag_start..j].to_ascii_lowercase();

        if tag == "script" {
            let tag_open_end = match find_tag_end(bytes, tag_start) {
                Some(p) => p,
                None => break,
            };
            let attrs = &source[tag_start..tag_open_end];
            let has_src = attribute_value(attrs, "src").is_some();
            let lang = attribute_value(attrs, "lang").map(|value| value.to_ascii_lowercase());
            let typescript = matches!(lang.as_deref(), Some("ts") | Some("tsx"));
            let content_start = tag_open_end + 1;
            let close = find_sub(source, content_start, "</script");
            let content_end = close.unwrap_or(len);
            if !has_src {
                let first_line = source[..content_start].bytes().filter(|byte| *byte == b'\n').count() + 1;
                blocks.push(ScriptBlock { content_start, content_end, first_line, typescript });
            }
            // 跳到 `</script>` 的 `>` 之后；未闭合则吃到底。
            i = match close.and_then(|c| find_tag_end(bytes, c)) {
                Some(gt) => gt + 1,
                None => len,
            };
            continue;
        }

        if tag == "template" || tag == "style" {
            // 整段跳过其内容（含内部嵌套的同名标签与任何 `<script>`）。
            let close_tag = format!("</{}>", tag);
            let mut depth = 1;
            let mut scan = tag_start;
            while depth > 0 {
                let next_open = find_sub_insensitive(source, scan, &format!("<{}", tag));
                let next_close = find_sub_insensitive(source, scan, &close_tag);
                match (next_open, next_close) {
                    (Some(o), Some(c)) if o < c => {
                        depth += 1;
                        scan = o + 1;
                    }
                    (_, Some(c)) => {
                        depth -= 1;
                        scan = c + 1;
                    }
                    (Some(o), None) => {
                        depth += 1;
                        scan = o + 1;
                    }
                    (None, None) => break,
                }
            }
            i = match find_tag_end(bytes, scan.saturating_sub(1)) {
                Some(gt) => gt + 1,
                None => scan,
            };
            continue;
        }

        // 其它标签（如 `<div>`）：跳到其 `>` 之后，避免把属性值里的 `<script` 误判。
        i = match find_tag_end(bytes, tag_start) {
            Some(p) => p + 1,
            None => lt + 1,
        };
    }
    blocks
}

/// 在属性串中读取 `attr="..."` / `attr='...'` / `attr=value`，要求属性名前后为边界。
fn attribute_value(tag: &str, attr: &str) -> Option<String> {
    // 顺序扫描属性并跳过完整引号值，不能误认 data-note=" lang='ts'" 内的文本。
    let bytes = tag.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') { i += 1; }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'=' | b'/' | b'>') { i += 1; }
        if start == i { i += 1; continue; }
        let matched = tag[start..i].eq_ignore_ascii_case(attr);
        while i < bytes.len() && bytes[i].is_ascii_whitespace() { i += 1; }
        if bytes.get(i) != Some(&b'=') {
            if matched { return Some(String::new()); }
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() { i += 1; }
        let (value_start, value_end) = if matches!(bytes.get(i), Some(b'\'' | b'"')) {
            let quote = bytes[i];
            i += 1;
            let start = i;
            while i < bytes.len() && bytes[i] != quote { i += 1; }
            if i == bytes.len() { return None; }
            let end = i;
            i += 1;
            (start, end)
        } else {
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' { i += 1; }
            (start, i)
        };
        if matched { return Some(tag[value_start..value_end].to_string()); }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::attribute_value;

    #[test]
    fn attributes_respect_whitespace_quotes_and_boundaries() {
        assert_eq!(attribute_value("script lang = \"ts\"", "lang").as_deref(), Some("ts"));
        assert_eq!(attribute_value("script LANG\t=\t'tsx'", "lang").as_deref(), Some("tsx"));
        assert_eq!(attribute_value("script data-note=\" lang='ts'\"", "lang"), None);
        assert_eq!(attribute_value("script data-lang=ts", "lang"), None);
        assert_eq!(attribute_value("script src = './external.ts'", "src").as_deref(), Some("./external.ts"));
        assert_eq!(attribute_value("script src", "src"), Some(String::new()));
    }
}

fn find_byte(hay: &[u8], from: usize, byte: u8) -> Option<usize> {
    hay[from..].iter().position(|&c| c == byte).map(|p| from + p)
}

fn find_sub(hay: &str, from: usize, needle: &str) -> Option<usize> {
    hay[from..].find(needle).map(|p| from + p)
}

fn find_sub_insensitive(hay: &str, from: usize, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return Some(from);
    }
    let hay = &hay[from..];
    let nlow: Vec<u8> = needle.bytes().map(|b| b.to_ascii_lowercase()).collect();
    let hbytes = hay.as_bytes();
    let hlen = hbytes.len();
    let nlen = nlow.len();
    if nlen > hlen {
        return None;
    }
    for start in 0..=hlen - nlen {
        let mut ok = true;
        for k in 0..nlen {
            if hbytes[start + k].to_ascii_lowercase() != nlow[k] {
                ok = false;
                break;
            }
        }
        if ok {
            return Some(from + start);
        }
    }
    None
}

/// 找到标签结束的 `>`，尊重属性值内的引号（防 `src="a>b"` 误判）。
fn find_tag_end(bytes: &[u8], from: usize) -> Option<usize> {
    let mut i = from;
    let len = bytes.len();
    let mut quote: Option<u8> = None;
    while i < len {
        let c = bytes[i];
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
        } else if c == b'>' {
            return Some(i);
        } else if c == b'"' || c == b'\'' {
            quote = Some(c);
        }
        i += 1;
    }
    None
}
