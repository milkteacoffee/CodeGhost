use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};
use tree_sitter::{Language, Node, Parser, Query, QueryCursor, StreamingIterator};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Precision { Exact, Heuristic }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolInfo {
    pub name: String,
    pub kind: String,
    pub relative_path: String,
    pub line: usize,
    pub column: usize,
    pub end_line: usize,
    pub container: Option<String>,
    pub signature: String,
    pub signature_omitted_chars: usize,
    pub precision: Precision,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Identifier {
    pub line: usize,
    pub column: usize,
    pub start_byte: usize,
    pub end_byte: usize,
}

impl Identifier {
    pub fn name<'source>(&self, source: &'source str) -> &'source str {
        &source[self.start_byte..self.end_byte]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CallEdge {
    pub relative_path: String,
    pub caller: Option<String>,
    pub callee: String,
    pub line: usize,
    pub column: usize,
    pub confidence: String,
}

#[derive(Default, Clone)]
pub struct ParsedSource {
    pub source: String,
    pub symbols: Vec<SymbolInfo>,
    pub identifiers: Option<Vec<Identifier>>,
    pub calls: Vec<CallEdge>,
    pub comments: String,
    pub warnings: Vec<String>,
}

struct Grammar { parser: Parser, query: Query }

#[derive(Default)]
pub struct SymbolExtractor { grammars: HashMap<String, Grammar> }

impl SymbolExtractor {
    pub fn parse(&mut self, source: &str, relative: &str) -> ParsedSource {
        let extension = Path::new(relative).extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
        if extension == "vue" {
            return vue_sfc::parse_vue_sfc(self, source, relative);
        }
        let Some((language, query)) = grammar(&extension) else {
            return crate::symbol_fallback::parse(source, relative, "该格式使用启发式符号及纯文本引用");
        };
        if !self.grammars.contains_key(&extension) {
            match create_grammar(language, query) {
                Ok(parser) => { self.grammars.insert(extension.clone(), parser); }
                Err(error) => return crate::symbol_fallback::parse(source, relative, &error),
            }
        }
        let grammar = self.grammars.get_mut(&extension).unwrap();
        let Some(tree) = grammar.parser.parse(source, None) else {
            grammar.parser.reset();
            return crate::symbol_fallback::parse(source, relative, "语法解析未完成，使用启发式降级");
        };
        let mut parsed = crate::symbol_tree::collect(tree.root_node(), source, relative);
        let (symbols, exceeded) = capture_symbols(&grammar.query, tree.root_node(), source, relative);
        parsed.symbols = symbols;
        if exceeded { parsed.warnings.push("符号查询超过匹配预算，结果可能不完整".into()); }
        if tree.root_node().has_error() {
            parsed.warnings.push("语法树含错误，无法解析的声明补充启发式结果；不保证完整".into());
            parsed.symbols.extend(crate::symbol_fallback::parse(source, relative, "").symbols);
        }
        parsed.symbols.sort_by_key(|symbol| (symbol.line, symbol.column, symbol.precision == Precision::Heuristic));
        parsed.symbols.dedup_by(|right, left| right.line == left.line && right.column == left.column && right.name == left.name);
        parsed
    }
}

fn create_grammar(language: Language, query: &'static str) -> Result<Grammar, String> {
    let mut parser = Parser::new();
    parser.set_language(&language).map_err(|error| format!("解析器初始化失败：{error}"))?;
    let query = Query::new(&language, query).map_err(|error| format!("符号查询初始化失败：{error}"))?;
    Ok(Grammar { parser, query })
}

fn grammar(extension: &str) -> Option<(Language, &'static str)> {
    Some(match extension {
        "ts" => (tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(), include_str!("queries/typescript.scm")),
        "tsx" => (tree_sitter_typescript::LANGUAGE_TSX.into(), include_str!("queries/typescript.scm")),
        "js" | "jsx" => (tree_sitter_javascript::LANGUAGE.into(), include_str!("queries/javascript.scm")),
        "rs" => (tree_sitter_rust::LANGUAGE.into(), include_str!("queries/rust.scm")),
        "py" => (tree_sitter_python::LANGUAGE.into(), include_str!("queries/python.scm")),
        "go" => (tree_sitter_go::LANGUAGE.into(), include_str!("queries/go.scm")),
        "java" => (tree_sitter_java::LANGUAGE.into(), include_str!("queries/java.scm")),
        "cs" => (tree_sitter_c_sharp::LANGUAGE.into(), include_str!("queries/csharp.scm")),
        "c" | "h" => (tree_sitter_c::LANGUAGE.into(), include_str!("queries/c.scm")),
        "cpp" | "cc" | "cxx" | "hpp" | "hxx" => (tree_sitter_cpp::LANGUAGE.into(), include_str!("queries/cpp.scm")),
        _ => return None,
    })
}

fn capture_symbols(query: &Query, root: Node<'_>, source: &str, relative: &str) -> (Vec<SymbolInfo>, bool) {
    let mut cursor = QueryCursor::new();
    let mut matches = cursor.matches(query, root, source.as_bytes());
    let mut symbols = Vec::new();
    while let Some(found) = matches.next() {
        let name = found.captures.iter().find(|capture| query.capture_names()[capture.index as usize] == "name");
        let definition = found.captures.iter().find(|capture| query.capture_names()[capture.index as usize].starts_with("definition."));
        if let (Some(name), Some(definition)) = (name, definition) {
            let kind = &query.capture_names()[definition.index as usize][11..];
            symbols.push(describe_symbol((name.node, definition.node, kind), source, relative));
        }
    }
    drop(matches);
    (symbols, cursor.did_exceed_match_limit())
}

fn describe_symbol(capture: (Node<'_>, Node<'_>, &str), source: &str, relative: &str) -> SymbolInfo {
    let (name, definition, kind) = capture;
    let mut kind = kind.to_string();
    if definition.child_by_field_name("value").is_some_and(|value| matches!(value.kind(), "arrow_function" | "function_expression")) {
        kind = "function".into();
    }
    let container = crate::symbol_tree::container(definition, source);
    if kind == "function" && definition.parent().and_then(|parent| parent.parent())
        .is_some_and(|parent| matches!(parent.kind(), "impl_item" | "class_definition" | "class_declaration" | "trait_item")) {
        kind = "method".into();
    }
    let end = definition.child_by_field_name("body").map_or(definition.end_byte(), |body| body.start_byte());
    let signature = source[definition.start_byte()..end].trim();
    SymbolInfo { name: name.utf8_text(source.as_bytes()).unwrap_or("").into(), kind,
        relative_path: relative.into(), line: name.start_position().row + 1,
        column: crate::symbol_tree::column(source, name.start_byte()), end_line: definition.end_position().row + 1,
        container, signature: signature.chars().take(240).collect(),
        signature_omitted_chars: signature.chars().count().saturating_sub(240), precision: Precision::Exact }
}

#[cfg(test)]
#[path = "symbols_tests.rs"]
mod tests;

#[path = "symbols_vue.rs"]
mod vue_sfc;
