use crate::symbols::{CallEdge, Identifier, ParsedSource};
use tree_sitter::Node;

pub fn column(source: &str, offset: usize) -> usize {
    let before = &source[..offset];
    let line_start = before.rfind('\n').map_or(0, |position| position + 1);
    source[line_start..offset].encode_utf16().count() + 1
}

pub fn container(mut node: Node<'_>, source: &str) -> Option<String> {
    while let Some(parent) = node.parent() {
        node = parent;
        let field = match parent.kind() {
            "class_declaration" | "abstract_class_declaration" | "class_definition" | "trait_item" | "mod_item" => "name",
            "interface_declaration" | "enum_declaration" | "record_declaration" | "struct_declaration"
            | "class_specifier" | "struct_specifier" | "union_specifier" | "enum_specifier"
            | "namespace_definition" | "namespace_declaration" => "name",
            "impl_item" => "type",
            _ => continue,
        };
        if let Some(name) = parent.child_by_field_name(field) {
            return name.utf8_text(source.as_bytes()).ok().map(String::from);
        }
    }
    None
}

fn caller(mut node: Node<'_>, source: &str) -> Option<String> {
    while let Some(parent) = node.parent() {
        node = parent;
        if !matches!(parent.kind(), "function_declaration" | "function_definition" | "function_item" | "method_definition" | "method_declaration" | "variable_declarator") { continue; }
        if parent.kind() == "variable_declarator" && !parent.child_by_field_name("value")
            .is_some_and(|value| matches!(value.kind(), "arrow_function" | "function_expression")) { continue; }
        if let Some(name) = parent.child_by_field_name("name") {
            let name = name.utf8_text(source.as_bytes()).ok()?;
            return Some(container(parent, source).map_or_else(|| name.into(), |owner| format!("{owner}.{name}")));
        }
    }
    None
}

fn identifier(node: Node<'_>, source: &str) -> Identifier {
    Identifier { line: node.start_position().row + 1, column: column(source, node.start_byte()),
        start_byte: node.start_byte(), end_byte: node.end_byte() }
}

pub fn reference_preview(source: &str, identifier: &Identifier) -> (String, usize) {
    const MAX_PREVIEW_CHARS: usize = 300;
    let line_start = source[..identifier.start_byte].rfind('\n').map_or(0, |position| position + 1);
    let line_end = source[identifier.end_byte..].find('\n').map_or(source.len(), |offset| identifier.end_byte + offset);
    let preview = source[line_start..line_end].trim();
    (preview.chars().take(MAX_PREVIEW_CHARS).collect(), preview.chars().count().saturating_sub(MAX_PREVIEW_CHARS))
}

pub fn collect(root: Node<'_>, source: &str, relative: &str) -> ParsedSource {
    let mut parsed = ParsedSource { source: source.into(), identifiers: Some(Vec::new()), ..ParsedSource::default() };
    let mut pending = vec![root];
    while let Some(node) = pending.pop() {
        let kind = node.kind();
        if kind.contains("comment") {
            parsed.comments.push_str(node.utf8_text(source.as_bytes()).unwrap_or(""));
            parsed.comments.push('\n');
            continue;
        }
        if matches!(kind, "identifier" | "type_identifier" | "property_identifier" | "field_identifier" | "shorthand_property_identifier" | "shorthand_property_identifier_pattern") {
            parsed.identifiers.as_mut().unwrap().push(identifier(node, source));
        }
        if matches!(kind, "call_expression" | "call") {
            if let Some(function) = node.child_by_field_name("function") {
                let callee = function.utf8_text(source.as_bytes()).unwrap_or("");
                if callee.chars().count() <= 256 {
                    parsed.calls.push(CallEdge { relative_path: relative.into(), caller: caller(node, source), callee: callee.into(),
                        line: function.start_position().row + 1, column: column(source, function.start_byte()), confidence: "syntactic".into() });
                } else { parsed.warnings.push("调用表达式超过256字符，未加入语法调用图".into()); }
            }
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    parsed.identifiers.as_mut().unwrap().sort_by_key(|identifier| (identifier.line, identifier.column));
    parsed
}
