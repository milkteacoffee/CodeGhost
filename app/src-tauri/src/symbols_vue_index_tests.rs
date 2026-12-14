use crate::{
    code_intelligence::{self, CodeRequest},
    indexer::IndexState,
    refactor_preview::{self, RenameRequest},
};
use std::{fs, path::PathBuf};

const SOURCE: &str = concat!(
    "<template>中文😀</template><script lang=\"ts\" data-label=\"🧪\">",
    "export function calculate() { return validate(); } calculate();</script>"
);

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("组件.vue"), SOURCE).unwrap();
    (directory, root)
}

fn utf16_column(offset: usize) -> usize {
    SOURCE[..offset].chars().map(char::len_utf16).sum::<usize>() + 1
}

#[test]
fn indexed_vue_symbols_references_and_calls_keep_original_positions() {
    let (_directory, root) = fixture();
    let state = IndexState::default();
    let expected_columns = SOURCE
        .match_indices("calculate")
        .map(|(offset, _)| utf16_column(offset))
        .collect::<Vec<_>>();
    for _attempt in 0..2 {
        let symbols = code_intelligence::execute(
            &state,
            &root,
            CodeRequest::SearchSymbols {
                query: "calculate".into(),
                max_results: Some(10),
            },
        )
        .unwrap();
        assert_eq!(symbols["total"], 1);
        assert_eq!(symbols["items"][0]["column"], expected_columns[0]);
        assert_eq!(symbols["items"][0]["precision"], "exact");
        let references = code_intelligence::execute(
            &state,
            &root,
            CodeRequest::FindReferences {
                symbol: "calculate".into(),
                max_results: Some(10),
            },
        )
        .unwrap();
        assert_eq!(references["total"], 2);
        for (position, column) in expected_columns.iter().enumerate() {
            let reference = &references["items"][position];
            assert_eq!(reference["line"], 1);
            assert_eq!(reference["column"], *column);
            assert_eq!(reference["relative_path"], "组件.vue");
            assert_eq!(reference["is_definition"], position == 0);
            assert_eq!(reference["confidence"], "syntactic");
        }
        let calls = state.calls(&root, "calculate", "outgoing", 1, 10).unwrap();
        let call = calls
            .edges
            .iter()
            .find(|call| call.callee == "validate")
            .unwrap();
        assert_eq!(call.line, 1);
        assert_eq!(call.column, utf16_column(SOURCE.find("validate").unwrap()));
        assert_eq!(call.relative_path, "组件.vue");
    }
}

#[test]
fn vue_precise_reference_positions_do_not_bypass_partial_sfc_rename_guard() {
    let (_directory, root) = fixture();
    let state = IndexState::default();
    let references = state.references_page(&root, "calculate", 10).unwrap();
    let expected_columns = SOURCE
        .match_indices("calculate")
        .map(|(offset, _)| utf16_column(offset))
        .collect::<Vec<_>>();
    assert_eq!(references.total, 2);
    assert_eq!(
        references
            .items
            .iter()
            .map(|reference| reference.column)
            .collect::<Vec<_>>(),
        expected_columns
    );
    let request = RenameRequest {
        old_name: "calculate".into(),
        new_name: "renamedTotal".into(),
        include_comments: false,
        semantic_locations: None,
        fallback_reason: Some("fixture未配置LSP".into()),
    };
    let error = refactor_preview::preview(&root, &state, request)
        .err()
        .unwrap();
    assert_eq!(error, "引用文件语法不完整，拒绝重命名");
    assert_eq!(fs::read_to_string(root.join("组件.vue")).unwrap(), SOURCE);
}

#[test]
fn vue_positions_are_reparsed_correctly_after_persistent_index_restart() {
    let (_directory, root) = fixture();
    {
        let state = IndexState::default();
        assert_eq!(state.refresh(&root).unwrap().files, 1);
    }
    let reopened = IndexState::default();
    let symbols = reopened.symbols_page(&root, "calculate", 10).unwrap();
    assert_eq!(symbols.total, 1);
    assert_eq!(
        symbols.items[0].column,
        utf16_column(SOURCE.find("calculate").unwrap())
    );
    let references = reopened.references_page(&root, "calculate", 10).unwrap();
    assert_eq!(references.total, 2);
    assert_eq!(references.items[0].column, symbols.items[0].column);
    assert!(references.items[0].is_definition);
}
