use super::{Precision, SymbolExtractor};

#[test]
fn parses_multiline_decorated_generic_and_same_line_declarations() {
    let source = "@Injectable()\nexport class Service { constructor() {} run() {} }\nexport async function generic<T extends Base>(\n value: T,\n): Promise<T> { return value; }\n";
    let parsed = SymbolExtractor::default().parse(source, "service.ts");
    assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
    for name in ["Service", "constructor", "run", "generic"] {
        let symbol = parsed.symbols.iter().find(|symbol| symbol.name == name).unwrap();
        assert_eq!(symbol.precision, Precision::Exact);
    }
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "run").unwrap().container.as_deref(), Some("Service"));
    assert!(parsed.symbols.iter().find(|symbol| symbol.name == "generic").unwrap().end_line > 3);
}

#[test]
fn parses_rust_impl_python_decorator_go_method_and_javascript() {
    let mut extractor = SymbolExtractor::default();
    let rust = extractor.parse("struct Target; impl Target { pub fn execute() { helper(); } }", "main.rs");
    assert_eq!(rust.symbols.iter().find(|symbol| symbol.name == "execute").unwrap().container.as_deref(), Some("Target"));
    let python = extractor.parse("@decorator\ndef perform(\n    value\n):\n    return value\n", "app.py");
    assert_eq!(python.symbols[0].name, "perform");
    let go = extractor.parse("package main\ntype Runner struct{}\nfunc (runner Runner) Run() {}\n", "main.go");
    assert!(go.symbols.iter().any(|symbol| symbol.name == "Run"));
    let javascript = extractor.parse("export class App { constructor() {} } const run = () => 1;", "app.jsx");
    assert_eq!(javascript.symbols.len(), 3);
    let tsx = extractor.parse("export function View() { return <main/>; }", "view.tsx");
    assert_eq!(tsx.symbols[0].precision, Precision::Exact);
    for parsed in [&rust, &python, &go, &javascript, &tsx] { assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings); }
}

#[test]
fn unsupported_languages_are_explicit_heuristics() {
    // 注意：Vue 已改为 script 段精确解析（见 parses_vue_sfc_* 测试），不再走启发式。
    for (path, source, name) in [("Main.kt", "class App { fun run() {} }", "run"),
        ("main.swift", "func load() {}", "load"), ("app.lua", "function start() end", "start")] {
        let parsed = SymbolExtractor::default().parse(source, path);
        assert!(parsed.symbols.iter().any(|symbol| symbol.name == name));
        assert!(parsed.symbols.iter().all(|symbol| symbol.precision == Precision::Heuristic));
        assert!(parsed.identifiers.is_none());
        assert!(!parsed.warnings.is_empty());
    }
}

#[test]
fn identifiers_exclude_strings_comments_and_preserve_interpolation() {
    let parsed = SymbolExtractor::default().parse("function config() {}\nconfig();\nconst text = 'config'; // config\nconst rendered = `${config()}`;", "app.ts");
    let references: Vec<_> = parsed.identifiers.as_ref().unwrap().iter()
        .filter(|identifier| identifier.name(&parsed.source) == "config").collect();
    assert_eq!(references.len(), 3);
    assert_eq!(references.iter().map(|reference| reference.line).collect::<Vec<_>>(), vec![1, 2, 4]);
    assert_eq!(parsed.calls.len(), 2);
    assert!(parsed.calls.iter().all(|edge| edge.confidence == "syntactic"));
}

#[test]
fn reports_signature_truncation_and_recovers_invalid_syntax() {
    let source = format!("function longer({}: string) {{}}", "argument".repeat(40));
    let parsed = SymbolExtractor::default().parse(&source, "long.ts");
    assert_eq!(parsed.symbols[0].signature.chars().count(), 240);
    assert!(parsed.symbols[0].signature_omitted_chars > 0);
    let invalid = SymbolExtractor::default().parse("export interface Account {}\npub struct Session {}", "mixed.ts");
    assert!(invalid.symbols.iter().any(|symbol| symbol.name == "Session" && symbol.precision == Precision::Heuristic));
    assert!(!invalid.warnings.is_empty());
}
#[test]
#[ignore = "解析阶段诊断，不能代替完整生产链性能验收"]
fn profile_parser_stages() {
    use std::time::Instant;
    let (language, query) = super::grammar("ts").unwrap();
    let mut grammar = super::create_grammar(language, query).unwrap();
    let mut stages = [0.0; 3];
    for module in 0..1000 {
        let source = crate::code_index_benchmark::source(module);
        let start = Instant::now();
        let tree = grammar.parser.parse(&source, None).unwrap();
        stages[0] += start.elapsed().as_secs_f64();
        let start = Instant::now();
        let parsed = crate::symbol_tree::collect(tree.root_node(), &source, "login.ts");
        stages[1] += start.elapsed().as_secs_f64();
        assert!(!parsed.calls.is_empty());
        let start = Instant::now();
        let symbols = super::capture_symbols(&grammar.query, tree.root_node(), &source, "login.ts");
        stages[2] += start.elapsed().as_secs_f64();
        assert!(!symbols.0.is_empty());
    }
    println!("PARSER_STAGES_SECONDS parse={} collect={} query={}", stages[0], stages[1], stages[2]);
}

#[test]
fn parses_java_classes_methods_constructors_generics_and_nested() {
    let source = "\npackage demo;\npublic class Outer {\n    private int field;\n    public Outer(int value) { this.field = value; }\n    @Deprecated\n    public <T extends Number> java.util.List<T> compute(\n        T input,\n        int limit) throws Exception {\n        return null;\n    }\n    public class Inner {\n        void helper() {}\n    }\n}\n";
    let parsed = SymbolExtractor::default().parse(source, "Demo.java");
    assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "Outer" && symbol.kind == "class").unwrap().container, None);
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "field").unwrap().kind, "field");
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "field").unwrap().container.as_deref(), Some("Outer"));
    let ctor = parsed.symbols.iter().find(|symbol| symbol.name == "Outer" && symbol.kind == "method").unwrap();
    assert_eq!(ctor.container.as_deref(), Some("Outer"));
    let compute = parsed.symbols.iter().find(|symbol| symbol.name == "compute").unwrap();
    assert_eq!(compute.kind, "method");
    assert_eq!(compute.container.as_deref(), Some("Outer"));
    assert!(compute.signature.contains("extends Number"), "泛型应出现在签名中：{}", compute.signature);
    assert!(compute.signature.contains("@Deprecated"), "注解应出现在签名中：{}", compute.signature);
    assert!(compute.end_line > compute.line + 3, "多行签名应使 end_line 明显大于起始行");
    let inner = parsed.symbols.iter().find(|symbol| symbol.name == "Inner").unwrap();
    assert_eq!(inner.kind, "class");
    assert_eq!(inner.container.as_deref(), Some("Outer"), "嵌套类容器应为外层类");
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "helper").unwrap().container.as_deref(), Some("Inner"));
}

#[test]
fn parses_csharp_classes_methods_constructors_namespaces_and_nested_interface() {
    let source = "namespace App.Services {\n    public class Calculator {\n        private int _seed;\n        public Calculator(int seed) { _seed = seed; }\n        public int Add(int a, int b) => a + b;\n        public interface ILogger { void Log(string m); }\n    }\n}\n";
    let parsed = SymbolExtractor::default().parse(source, "Calculator.cs");
    assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "App.Services").unwrap().kind, "namespace");
    let calc = parsed.symbols.iter().find(|symbol| symbol.name == "Calculator").unwrap();
    assert_eq!(calc.kind, "class");
    assert_eq!(calc.container.as_deref(), Some("App.Services"));
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "_seed").unwrap().container.as_deref(), Some("Calculator"));
    let ctor = parsed.symbols.iter().find(|symbol| symbol.name == "Calculator" && symbol.kind == "method").unwrap();
    assert_eq!(ctor.container.as_deref(), Some("Calculator"));
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "Add").unwrap().container.as_deref(), Some("Calculator"));
    let logger = parsed.symbols.iter().find(|symbol| symbol.name == "ILogger").unwrap();
    assert_eq!(logger.kind, "interface");
    assert_eq!(logger.container.as_deref(), Some("Calculator"), "嵌套接口容器应为外层类");
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "Log").unwrap().container.as_deref(), Some("ILogger"));
}

#[test]
fn parses_cpp_classes_methods_namespaces_templates_and_out_of_line() {
    let source = "namespace geom {\n    template <typename T>\n    class Point {\n    public:\n        Point(T x, T y) : x_(x), y_(y) {}\n        T distance(const Point& other) const;\n        T x_;\n        T y_;\n    };\n    template <typename T>\n    T Point<T>::distance(const Point<T>& other) const { return 0; }\n}\n";
    let parsed = SymbolExtractor::default().parse(source, "point.cpp");
    assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "geom").unwrap().kind, "namespace");
    let point = parsed.symbols.iter().find(|symbol| symbol.name == "Point" && symbol.kind == "class").unwrap();
    assert_eq!(point.container.as_deref(), Some("geom"), "模板类容器应为命名空间");
    assert!(parsed.symbols.iter().any(|symbol| symbol.name == "distance" && symbol.kind == "method"));
    // 类内方法声明的容器应为类
    let inner = parsed.symbols.iter().find(|symbol| symbol.name == "distance" && symbol.container.as_deref() == Some("Point"));
    assert!(inner.is_some(), "类内方法 distance 的容器应为 Point");
    // 成员变量不应被误判（这里不强制捕获，但绝不能当作函数）
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "x_" && symbol.kind == "function"));
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "y_" && symbol.kind == "function"));
}

#[test]
fn parses_c_functions_without_treating_variables_as_functions() {
    let source = "\n#include <stdio.h>\nint global_func(int a, int b) {\n    return a + b;\n}\nint (*get_handler)(int);\ntypedef int (*callback_t)(int, int);\nstruct Point { int x; int y; };\nint x = 5;\nstatic int helper() { return 0; }\n";
    let parsed = SymbolExtractor::default().parse(source, "demo.c");
    assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
    assert!(parsed.symbols.iter().any(|symbol| symbol.name == "global_func" && symbol.kind == "function"));
    assert!(parsed.symbols.iter().any(|symbol| symbol.name == "helper" && symbol.kind == "function"), "static 函数应被解析");
    assert_eq!(parsed.symbols.iter().find(|symbol| symbol.name == "Point").unwrap().kind, "struct");
    // 安全边界：函数指针变量、typedef 别名、普通变量都不能被当成函数
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "get_handler"), "函数指针变量不应被当作函数");
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "callback_t"), "typedef 函数指针别名不应被当作函数");
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "x"), "普通变量不应被当作函数");
}

#[test]
fn parses_vue_sfc_script_block_precisely_with_line_offset_and_guards() {
    // script 段在原文件第 6 行；符号行号必须映射回原始 source。
    let source = "<template>\n  <div>{{ msg }}</div>\n</template>\n\n<script lang=\"ts\">\nfunction load() {\n  return 1;\n}\n</script>\n<style>div { color: red; }</style>";
    let parsed = SymbolExtractor::default().parse(source, "view.vue");
    let load = parsed.symbols.iter().find(|symbol| symbol.name == "load").expect("script 中的 load 应被精确解析");
    assert_eq!(load.precision, Precision::Exact);
    assert_eq!(load.line, 6, "script 段符号行号必须映射回原始 source 的真实行号");
    assert!(!parsed.warnings.is_empty(), "应标注 template/style 未做精确覆盖");
    let id = parsed.identifiers.as_ref().unwrap().iter().find(|id| id.name(&parsed.source) == "load").expect("load 标识符应存在");
    assert_eq!(id.line, 6, "标识符行号应映射回原始 source");
    assert_eq!(id.start_byte, source.find("load").unwrap(), "标识符字节偏移必须映射回原始 source");
}

#[test]
fn vue_sfc_ignores_nested_script_in_template_and_external_src() {
    // template 内嵌套的 <script> 不应被解析；带 src 的外部脚本也不应被解析。
    let nested = "<template>\n  <script>function fake() {}</script>\n</template>\n<script>\nfunction real() {}\n</script>";
    let parsed = SymbolExtractor::default().parse(nested, "nested.vue");
    assert!(parsed.symbols.iter().any(|symbol| symbol.name == "real"));
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "fake"), "template 内嵌套 script 不应被当作符号源");

    let external = "<script src=\"./other.ts\"></script>\n<script>\nfunction inline() {}\n</script>";
    let parsed = SymbolExtractor::default().parse(external, "external.vue");
    assert!(parsed.symbols.iter().any(|symbol| symbol.name == "inline"));
    assert!(!parsed.symbols.iter().any(|symbol| symbol.name == "other"));
}

#[test]
fn vue_sfc_typescript_attributes_and_multiline_columns_are_exact() {
    for attrs in ["lang = \"ts\"", "lang\t=\t'ts'"] {
        let content = "interface User { name: string }\r\nfunction next(user: User) { return user.name; }\r\nnext({ name: 'ok' });";
        let source = format!("<script {attrs}>{content}</script>");
        let parsed = SymbolExtractor::default().parse(&source, "view.vue");
        let expected = SymbolExtractor::default().parse(content, "view.ts");
        assert!(parsed.symbols.iter().any(|s| s.name == "User" && s.kind == "interface"), "TS grammar must recognize interface: {:?}", parsed.symbols);
        for symbol in expected.symbols.iter().filter(|s| s.line > 1) {
            let actual = parsed.symbols.iter().find(|s| s.name == symbol.name && s.line == symbol.line).unwrap();
            assert_eq!(actual.column, symbol.column, "later-line symbol column must not shift");
        }
        for id in parsed.identifiers.as_ref().unwrap() {
            let line_start = source[..id.start_byte].rfind('\n').map_or(0, |i| i + 1);
            assert_eq!(id.column, id.start_byte - line_start + 1, "identifier {}", id.name(&source));
        }
        for (actual, expected) in parsed.calls.iter().zip(expected.calls.iter()) {
            assert_eq!((actual.line, actual.column), (expected.line, expected.column));
        }
    }
    let source = "<script src = './external.ts'>function forbidden() {}</script><script>function allowed() {}</script>";
    let parsed = SymbolExtractor::default().parse(source, "external.vue");
    assert!(!parsed.symbols.iter().any(|s| s.name == "forbidden"));
    assert!(parsed.symbols.iter().any(|s| s.name == "allowed"));
}

#[test]
fn vue_sfc_same_line_script_tag_offsets_column_and_spaces_lang_ts() {
    // 1) `lang = "ts"` 带空格（空白格式）必须被识别为 TypeScript（签名含类型注解）。
    // 2) <script> 开标签与内容同一行时，符号列偏移必须补回开标签宽度。
    let source = "<template><div/></template><script lang = \"ts\">function load(x: number): number { return x; }</script>";
    let parsed = SymbolExtractor::default().parse(source, "view.vue");
    let load = parsed.symbols.iter().find(|symbol| symbol.name == "load").expect("load 应被精确解析");
    assert_eq!(load.precision, Precision::Exact);
    // TS 语法（类型注解）应出现在签名中，证明 `lang = "ts"`（带空格）被识别。
    assert!(load.signature.contains(": number"), "lang = \"ts\" 空白格式应被解析为 TypeScript，实际签名：{}", load.signature);
    // 列偏移：load 位于同行的 `function ` 之后，列号必须补回 `<script lang = \"ts\">` 的宽度。
    let load_byte = source.find("load").unwrap();
    let expected_column = source[..load_byte].chars().count() + 1;
    assert_eq!(load.column, expected_column, "同行列偏移必须补偿开标签宽度");
}
