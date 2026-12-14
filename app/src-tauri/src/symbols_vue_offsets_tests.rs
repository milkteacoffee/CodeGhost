use crate::symbols::{Precision, SymbolExtractor};

fn expected_position(source: &str, name: &str) -> (usize, usize, usize) {
    let byte_offset = source.find(name).unwrap();
    let prefix = &source[..byte_offset];
    let line = prefix.bytes().filter(|byte| *byte == b'\n').count() + 1;
    let line_start = prefix.rfind('\n').map_or(0, |newline| newline + 1);
    let column = source[line_start..byte_offset]
        .chars()
        .map(char::len_utf16)
        .sum::<usize>()
        + 1;
    (line, column, byte_offset)
}

fn assert_positions(source: &str, symbol_name: &str, callee_name: &str) {
    let parsed = SymbolExtractor::default().parse(source, "components/示例.vue");
    assert_eq!(parsed.source, source);
    let symbol = parsed
        .symbols
        .iter()
        .find(|symbol| symbol.name == symbol_name)
        .unwrap();
    let (line, column, _) = expected_position(source, symbol_name);
    assert_eq!(
        (symbol.line, symbol.column),
        (line, column),
        "symbol {symbol_name}"
    );
    assert_eq!(symbol.relative_path, "components/示例.vue");
    assert_eq!(symbol.precision, Precision::Exact);
    let identifiers = parsed.identifiers.as_ref().unwrap();
    for name in [symbol_name, callee_name] {
        let (line, column, byte_offset) = expected_position(source, name);
        let identifier = identifiers
            .iter()
            .find(|identifier| identifier.name(source) == name)
            .unwrap();
        assert_eq!(
            (identifier.line, identifier.column),
            (line, column),
            "identifier {name}"
        );
        assert_eq!(identifier.start_byte, byte_offset);
        assert_eq!(identifier.end_byte, byte_offset + name.len());
    }
    let call = parsed
        .calls
        .iter()
        .find(|call| call.callee == callee_name)
        .unwrap();
    let (line, column, _) = expected_position(source, callee_name);
    assert_eq!(
        (call.line, call.column),
        (line, column),
        "call {callee_name}"
    );
    assert_eq!(call.relative_path, "components/示例.vue");
}

#[test]
fn inline_typescript_maps_chinese_attribute_prefix_to_utf16_columns() {
    assert_positions(
        "<script lang=\"ts\" data-label=\"中文\">export function calculate() { return validate(); }</script>",
        "calculate", "validate",
    );
}

#[test]
fn inline_javascript_maps_astral_attribute_prefix_to_utf16_columns() {
    assert_positions(
        "<script data-label=\"😀🧪\">function calculate() { return validate(); }</script>",
        "calculate",
        "validate",
    );
}

#[test]
fn inline_script_after_unicode_template_maps_original_columns() {
    assert_positions(
        "<template><div>中文😀</div></template><script lang=\"ts\">function calculate() { return validate(); }</script>",
        "calculate", "validate",
    );
}

#[test]
fn inline_script_on_later_line_counts_only_current_line_prefix() {
    assert_positions(
        "<template>上一行😀</template>\n<script data-label=\"本行😀\">function calculate() { return validate(); }</script>",
        "calculate", "validate",
    );
}

#[test]
fn multiline_script_opening_tag_maps_final_attribute_line() {
    assert_positions(
        "<script\n lang=\"ts\"\n data-label=\"中文😀\">export function calculate() { return validate(); }</script>",
        "calculate", "validate",
    );
}

#[test]
fn script_content_on_later_line_has_no_opening_tag_column_offset() {
    for newline in ["\n", "\r\n"] {
        let source = format!(
            concat!(
                "<script lang=\"ts\" data-label=\"中文😀\">{newline}",
                "function calculate() {{ return validate(); }}{newline}</script>"
            ),
            newline = newline
        );
        assert_positions(&source, "calculate", "validate");
    }
}

#[test]
fn multiple_inline_blocks_keep_each_original_utf16_position() {
    let source = concat!(
        "<script data-label=\"中文😀\">function firstValue() { return checkFirst(); }</script>",
        "<script lang=\"ts\" data-label=\"🧪\">export function secondValue() { return checkSecond(); }</script>",
    );
    assert_positions(source, "firstValue", "checkFirst");
    assert_positions(source, "secondValue", "checkSecond");
}

#[test]
fn inline_combining_and_ascii_prefixes_preserve_editor_columns() {
    for label in ["plain", "", "e\u{301}", "中e\u{301}😀"] {
        let source = format!(
            concat!(
                "<script lang=\"ts\" data-label=\"{label}\">",
                "function calculate() {{ return validate(); }}</script>"
            ),
            label = label
        );
        assert_positions(&source, "calculate", "validate");
    }
}

#[test]
fn unicode_inside_script_and_tag_does_not_double_count_column_offsets() {
    assert_positions(
        "<script data-label=\"中文😀\">const label = '汉字🧪'; function calculate() { return validate(); }</script>",
        "calculate", "validate",
    );
}

#[test]
fn malformed_script_keeps_original_positions_and_visible_parse_warning() {
    let source = concat!(
        "<script lang=\"ts\" data-label=\"中文😀\">",
        "function calculate() { return validate(); } const missing = ;</script>"
    );
    assert_positions(source, "calculate", "validate");
    let parsed = SymbolExtractor::default().parse(source, "components/示例.vue");
    assert!(parsed
        .warnings
        .iter()
        .any(|warning| warning.contains("语法树含错误")));
}

#[test]
fn absent_inline_script_keeps_partial_scope_visible_without_fake_positions() {
    for source in [
        "",
        "<template><div>纯模板😀</div></template>",
        "<script src=\"./external.ts\"></script>",
    ] {
        let parsed = SymbolExtractor::default().parse(source, "components/示例.vue");
        assert_eq!(parsed.source, source);
        assert!(parsed.symbols.is_empty());
        assert!(parsed.identifiers.as_ref().unwrap().is_empty());
        assert!(parsed.calls.is_empty());
        assert!(parsed
            .warnings
            .iter()
            .any(|warning| warning.contains("script")));
    }
}
