use super::{execute_query, LanguageServerRequest, LspState, QueryKind};
use crate::{indexer::IndexState, system_resources::ResourceState, workspace::WorkspaceState};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, time::Instant};

struct AuditTarget {
    name: &'static str,
    root: PathBuf,
    path: &'static str,
    line: usize,
    column: usize,
    symbol: &'static str,
    command: String,
    args: Vec<String>,
    expected: &'static str,
}

fn query(target: &AuditTarget, state: &LspState, resources: &ResourceState, kind: QueryKind) -> Value {
    let workspace = WorkspaceState::new(target.root.clone());
    let request = LanguageServerRequest {
        server_id: target.name.into(), name: target.name.into(),
        command: target.command.clone(), args: target.args.clone(),
        path: target.path.into(), line: target.line, column: Some(target.column),
        workspace_path: Some(target.root.to_string_lossy().into_owned()),
        include_declaration: Some(true), max_results: Some(200),
        require_complete: None,
    };
    let started = Instant::now();
    let result = execute_query(&workspace, state, resources, request, kind);
    match result {
        Ok(locations) => json!({"milliseconds": started.elapsed().as_secs_f64() * 1000.0,
            "status":"implemented", "correctDefinitionPresent": locations.iter().any(|location|
                location.relative_path.replace('\\', "/") == target.expected), "result": locations}),
        Err(error) => json!({"milliseconds": started.elapsed().as_secs_f64() * 1000.0, "status":"partial", "error":error}),
    }
}

#[test]
#[ignore = "显式配置本地三种语言服务器后运行的真实后端验收，不属于隔离单元测试"]
fn audit_real_language_servers_before_index_changes() {
    let evidence = PathBuf::from(std::env::var("CODEGHOST_E0_EVIDENCE").expect("需要本轮证据目录"));
    let app = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
    let repository = app.parent().unwrap().canonicalize().unwrap();
    assert!(evidence.canonicalize().unwrap().starts_with(repository.join(".dgb-local")));
    let node = std::env::var("CODEGHOST_E0_NODE").expect("需要显式Node路径");
    let source = fs::read_to_string(app.join("src/api/agentContextWindow.ts")).unwrap();
    let (line, text) = source.lines().enumerate().find(|(_, text)| text.contains("return prepareContextWindow(")).unwrap();
    let targets = [
        AuditTarget { name: "TypeScript", root: app, path: "src/api/agentContextWindow.ts",
            line: line + 1, column: text.find("prepareContextWindow").unwrap() + 1,
            symbol: "prepareContextWindow", command: node.clone(),
            args: vec![evidence.join("lsp-tools/node_modules/typescript-language-server/lib/cli.mjs").to_string_lossy().into(), "--stdio".into()],
            expected: "src/api/agentContextWindow.ts" },
        AuditTarget { name: "Rust", root: evidence.join("lsp-fixtures/rust"), path: "src/lib.rs",
            line: 2, column: 27, symbol: "target", command: "rust-analyzer".into(), args: vec![], expected: "src/lib.rs" },
        AuditTarget { name: "Python", root: evidence.join("lsp-fixtures/python"), path: "main.py",
            line: 2, column: 9, symbol: "target", command: node,
            args: vec![evidence.join("lsp-tools/node_modules/pyright/dist/pyright-langserver.js").to_string_lossy().into(), "--stdio".into()],
            expected: "helper.py" },
    ];
    let mut checks = Vec::new();
    for target in &targets {
        let resources = ResourceState::default();
        let state = LspState::default();
        let cold = query(target, &state, &resources, QueryKind::Definition);
        let warm = query(target, &state, &resources, QueryKind::Definition);
        let references = query(target, &state, &resources, QueryKind::References);
        let started = Instant::now();
        let textual = IndexState::default().references(&target.root, target.symbol, 200);
        let textual = match textual {
            Ok(result) => json!({"status":"implemented", "milliseconds":started.elapsed().as_secs_f64()*1000.0, "result":result}),
            Err(error) => json!({"status":"partial", "error":error}),
        };
        checks.push(json!({"language":target.name, "cold":cold, "warm":warm, "references":references, "textual":textual}));
        fs::write(evidence.join("lsp-backend-audit.json"), serde_json::to_vec_pretty(&checks).unwrap()).unwrap();
        println!("E0 {} cold={}ms warm={}ms", target.name, cold["milliseconds"], warm["milliseconds"]);
    }
    assert_eq!(checks.len(), 3);
}
