use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use crate::{workspace_index::WorkspaceIndex, code_index_types::IndexPage};
pub use crate::{code_index_types::{IndexStatus, ReferenceInfo}, symbols::SymbolInfo,
    file_listing::{FileInfo, search_files, list_directory_files, glob_search}};

#[derive(Default, Clone)]
pub struct IndexState { indexes: Arc<Mutex<HashMap<PathBuf, WorkspaceIndex>>> }


impl IndexState {
    pub(crate) fn with_index<ResultValue>(&self, workspace: &Path, force: bool,
        action: impl FnOnce(&mut WorkspaceIndex) -> Result<ResultValue, String>) -> Result<ResultValue, String> {
        let root = workspace.canonicalize().map_err(|error| format!("无法解析工作区：{error}"))?;
        if !root.is_dir() { return Err("工作区不是目录".into()); }
        crate::source_files::context_policy::load(&root)?;
        let mut indexes = self.indexes.lock().map_err(|_| "代码索引锁不可用")?;
        if !indexes.contains_key(&root) { indexes.insert(root.clone(), WorkspaceIndex::open(root.clone())?); }
        let index = indexes.get_mut(&root).unwrap();
        if let Err(error) = index.sync(force) { indexes.remove(&root); return Err(error); }
        action(index)
    }

    pub fn refresh(&self, workspace: &Path) -> Result<IndexStatus, String> {
        self.with_index(workspace, true, |index| {
            let mut status = index.status();
            status.languages = crate::workspace_index::language_index::summarize(&index.sources);
            Ok(status)
        })
    }

    /// 设置页读取已保存的统计，绝不因为打开页面而扫描整个项目。
    pub fn cached_status(&self, workspace: &Path, clear: bool) -> Result<IndexStatus, String> {
        let root = workspace.canonicalize().map_err(|_| "无法解析项目目录")?;
        if !root.is_dir() { return Err("工作区不是目录".into()); }
        let mut indexes = self.indexes.lock().map_err(|_| "代码索引锁不可用")?;
        if !indexes.contains_key(&root) { indexes.insert(root.clone(), WorkspaceIndex::open(root.clone())?); }
        if indexes.get(&root).is_some_and(|index|index.engine.disk_revision().ok()!=Some(index.status().snapshot_revision)) {
            indexes.insert(root.clone(),WorkspaceIndex::open(root.clone())?);
        }
        let index = indexes.get_mut(&root).ok_or("代码索引不可用")?;
        if clear { index.clear()?; }
        let mut status = index.status();
        status.languages = crate::workspace_index::language_index::summarize(&index.sources);
        Ok(status)
    }

    pub fn search(&self, workspace: &Path, query: &str, max_results: usize) -> Result<Vec<SymbolInfo>, String> {
        Ok(self.symbols_page(workspace, query, max_results)?.items)
    }

    pub fn symbols_page(&self, workspace: &Path, query: &str, limit: usize) -> Result<IndexPage<SymbolInfo>, String> {
        let query = query.trim().to_lowercase();
        if query.chars().count() > 512 { return Err("符号查询不能超过512字符".into()); }
        self.with_index(workspace, true, |index| index.symbols_page(&query, limit))
    }

    pub fn references(&self, workspace: &Path, symbol: &str, max_results: usize) -> Result<Vec<ReferenceInfo>, String> {
        Ok(self.references_page(workspace, symbol, max_results)?.items)
    }

    #[cfg(test)]
    pub(crate) fn call_cache_stats_for_test(&self, workspace: &Path) -> Option<(usize, usize, usize)> {
        let root = workspace.canonicalize().ok()?;
        let indexes = self.indexes.lock().ok()?;
        indexes.get(&root).map(WorkspaceIndex::call_cache_stats_for_test)
    }

    #[cfg(test)]
    pub(crate) fn fail_refresh_for_test(&self, workspace: &Path, fail: bool) {
        let Ok(root) = workspace.canonicalize() else { return; };
        if let Ok(mut indexes) = self.indexes.lock() {
            if let Some(index) = indexes.get_mut(&root) { index.fail_refresh_for_test(fail); }
        }
    }

    #[cfg(test)]
    pub(crate) fn signal_change_for_test(&self, workspace: &Path) {
        let Ok(root) = workspace.canonicalize() else { return; };
        if let Ok(indexes) = self.indexes.lock() {
            if let Some(index) = indexes.get(&root) { index.signal_change_for_test(); }
        }
    }

    #[cfg(test)]
    pub(crate) fn fail_watcher_for_test(&self, workspace: &Path) {
        let Ok(root) = workspace.canonicalize() else { return; };
        if let Ok(indexes) = self.indexes.lock() {
            if let Some(index) = indexes.get(&root) { index.fail_watcher_for_test(); }
        }
    }

    #[cfg(test)]
    pub(crate) fn add_note_for_test(&self, workspace: &Path, note: String) {
        let Ok(root) = workspace.canonicalize() else { return; };
        if let Ok(mut indexes) = self.indexes.lock() {
            if let Some(index) = indexes.get_mut(&root) { index.add_note_for_test(note); }
        }
    }

    #[cfg(test)]
    pub(crate) fn clear_call_cache_for_test(&self, workspace: &Path) {
        let Ok(root) = workspace.canonicalize() else { return; };
        if let Ok(mut indexes) = self.indexes.lock() {
            if let Some(index) = indexes.get_mut(&root) { index.clear_call_query_cache_for_test(); }
        }
    }

    #[cfg(test)]
    pub(crate) fn seed_call_cache_for_test(&self, workspace: &Path, count: usize, edges: Vec<crate::symbols::CallEdge>) {
        let Ok(root) = workspace.canonicalize() else { return; };
        if let Ok(mut indexes) = self.indexes.lock() {
            if let Some(index) = indexes.get_mut(&root) {
                for number in 0..count {
                    index.cache_call_query(format!("large-{number}"), edges.clone(), edges.len());
                }
            }
        }
    }

    pub fn references_page(&self, workspace: &Path, symbol: &str, limit: usize) -> Result<IndexPage<ReferenceInfo>, String> {
        let symbol = symbol.trim();
        if symbol.is_empty() || symbol.chars().count() > 128 { return Err("符号名称不能为空且不能超过128字符".into()); }
        self.with_index(workspace, true, |index| index.references_page(symbol, limit))
    }
}

#[cfg(test)]
fn extract_symbols(source: &str, relative_path: &str) -> Vec<SymbolInfo> {
    crate::symbols::SymbolExtractor::default().parse(source, relative_path).symbols
}

#[cfg(test)]
mod tests {
    use super::{extract_symbols, search_files, IndexState};
    use std::fs;

    #[test]
    fn extracts_symbols_from_common_languages() {
        let source = "export interface Account {}\nexport async function login() {}\nconst refresh = async () => {}\npub struct Session {}\n";
        let symbols = extract_symbols(source, "src/account.ts");
        let names: Vec<_> = symbols.iter().map(|symbol| symbol.name.as_str()).collect();
        assert_eq!(names, vec!["Account", "login", "refresh", "Session"]);
        assert_eq!(symbols[1].line, 2);
    }

    #[test]
    fn searches_respect_project_gitignore() {
        let root =
            std::env::temp_dir().join(format!("codeghost-index-ignore-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("generated")).unwrap();
        fs::write(root.join(".gitignore"), "generated/\n").unwrap();
        fs::write(
            root.join("visible.ts"),
            "export function visibleSymbol() {}\n",
        )
        .unwrap();
        fs::write(
            root.join("generated/hidden.ts"),
            "export function hiddenSymbol() {}\n",
        )
        .unwrap();

        let symbols = IndexState::default().search(&root, "Symbol", 20).unwrap();
        assert_eq!(symbols.len(), 1);
        assert_eq!(symbols[0].name, "visibleSymbol");
        let files = search_files(root.to_str().unwrap(), ".ts", 20).unwrap();
        assert!(files.iter().any(|file| file.file_name == "visible.ts"));
        assert!(!files.iter().any(|file| file.file_name == "hidden.ts"));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn incremental_index_only_reparses_changed_sources() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::write(root.join("one.ts"), "export function one() {}\n").unwrap();
        fs::write(root.join("two.rs"), "pub fn two() {}\n").unwrap();
        let index = IndexState::default();
        let first = index.refresh(root).unwrap();
        assert_eq!(first.files, 2);
        assert_eq!(first.changed_files, 2);
        let unchanged = index.refresh(root).unwrap();
        assert_eq!(unchanged.changed_files, 0);
        fs::write(
            root.join("one.ts"),
            "export function renamedOne() { return 1; }\n",
        )
        .unwrap();
        let changed = index.refresh(root).unwrap();
        assert_eq!(changed.changed_files, 1);
        let found = index.search(root, "renamed", 10).unwrap();
        assert_eq!(found[0].name, "renamedOne");
        fs::write(
            root.join("use.ts"),
            "const value = renamedOne();\nconst renamedOneExtra = 2;\n",
        )
        .unwrap();
        let references = index.references(root, "renamedOne", 10).unwrap();
        assert_eq!(references.len(), 2);
        assert!(references[0].is_definition);
        assert!(!references[1].is_definition);
        fs::remove_file(root.join("two.rs")).unwrap();
        let deleted = index.refresh(root).unwrap();
        assert_eq!(deleted.files, 2);
        assert_eq!(deleted.changed_files, 1);
    }

    #[test]
    fn keeps_independent_indexes_for_parallel_task_workspaces() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        fs::write(
            first.path().join("first.ts"),
            "export function firstTask() {}\n",
        )
        .unwrap();
        fs::write(
            second.path().join("second.ts"),
            "export function secondTask() {}\n",
        )
        .unwrap();
        let index = IndexState::default();

        assert_eq!(
            index.search(first.path(), "firstTask", 10).unwrap().len(),
            1
        );
        assert_eq!(
            index.search(second.path(), "secondTask", 10).unwrap().len(),
            1
        );
        assert_eq!(
            index.search(first.path(), "firstTask", 10).unwrap().len(),
            1
        );
        assert!(index
            .search(first.path(), "secondTask", 10)
            .unwrap()
            .is_empty());
    }
}
