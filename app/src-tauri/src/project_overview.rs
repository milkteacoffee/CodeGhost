use std::{collections::{BTreeMap, BTreeSet}, path::Path};
use crate::{indexer::IndexState, source_files, workspace_index::WorkspaceIndex};

impl IndexState {
    pub fn overview(&self, root: &Path, max_depth: usize) -> Result<String, String> {
        self.with_index(root, true, |index| describe(index, max_depth.clamp(1, 4)))
    }
}

fn describe(index: &WorkspaceIndex, max_depth: usize) -> Result<String, String> {
    let mut languages = BTreeMap::<String, (usize, usize)>::new();
    let mut directories = BTreeMap::<String, (usize, usize)>::new();
    let mut entries = BTreeSet::new();
    let mut manifests = Vec::new();
    for (path, record) in &index.sources {
        let source = Path::new(path);
        let extension = source.extension().and_then(|value| value.to_str()).unwrap_or("text");
        let count = languages.entry(language(extension).into()).or_default();
        count.0 += 1;
        count.1 += record.stamp.lines;
        let parent = source.parent().and_then(Path::to_str).unwrap_or("");
        let directory = if parent.is_empty() { ".".into() } else { parent.split('/').take(max_depth).collect::<Vec<_>>().join("/") };
        let count = directories.entry(directory).or_default();
        count.0 += 1;
        count.1 += record.stamp.lines;
        let filename = source.file_name().and_then(|value| value.to_str()).unwrap_or("");
        if matches!(filename, "main.rs" | "main.ts" | "main.tsx" | "main.js" | "main.py" | "__main__.py" | "main.go" | "index.html" | "lib.rs") {
            entries.insert(format!("{path}（命名推断）"));
        }
        if matches!(filename, "package.json" | "Cargo.toml" | "pyproject.toml") { manifests.push(path.clone()); }
    }
    manifests.sort();
    let status = index.status();
    let mut lines = vec![format!("工作区概览：{}文件，{}行，{}字节；跳过{}项（非文本{}、过大{}、不可读{}、超预算{}、遍历错误{}）。",
        status.files, languages.values().map(|(_, lines)| *lines).sum::<usize>(), status.source_bytes, status.skipped_files,
        status.scan.non_text, status.scan.oversized, status.scan.unreadable, status.scan.over_budget, status.scan.walk_errors),
        "范围：遵循.gitignore；依赖、构建、内部缓存、链接不扫描。目录职责与命名入口均为推断；依赖来自清单声明，不代表已安装。".into(),
        format!("语言：{}", languages.iter().map(|(name, (files, count))| format!("{name} {files}文件/{count}行")).collect::<Vec<_>>().join("；"))];
    for (path, (files, count)) in &directories {
        lines.push(format!("目录{path}：{files}文件/{count}行，职责推断：{}", responsibility(path)));
    }
    let mut dependencies = BTreeSet::new();
    for path in &manifests {
        match manifest(index, path, &mut dependencies, &mut entries) {
            Ok(()) => {}
            Err(error) => lines.push(format!("清单{path}读取/解析失败：{error}")),
        }
    }
    let summary = lines.drain(..3).collect::<Vec<_>>();
    let directories = section("目录职责（推断）", &lines.join("\n"), 900);
    lines = vec![summary[0].clone(), summary[1].clone(), section("语言统计", &summary[2], 350),
        section("依赖/技术栈", &dependencies.into_iter().collect::<Vec<_>>().join("；"), 650),
        section("入口", &entries.into_iter().collect::<Vec<_>>().join("；"), 450), directories];
    if status.heuristic_files > 0 { lines.push(format!("{}文件使用启发式符号，不等于精确类型分析。", status.heuristic_files)); }
    lines.push(section("索引边界", &status.warnings.join("；"), 280));
    let text = lines.join("\n");
    Ok(bound_text(&text))
}

fn manifest(index: &WorkspaceIndex, path: &str, dependencies: &mut BTreeSet<String>, entries: &mut BTreeSet<String>) -> Result<(), String> {
    let content = source_files::read_source(&index.root, path)?;
    if path.ends_with("package.json") {
        let value: serde_json::Value = serde_json::from_str(&content).map_err(|error| error.to_string())?;
        for key in ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] {
            if let Some(items) = value.get(key).and_then(serde_json::Value::as_object) {
                for (name, version) in items { dependencies.insert(format!("{name}@{} [{path}:{key}]", version.as_str().unwrap_or("复杂声明"))); }
            }
        }
        for key in ["main", "module", "bin"] {
            if let Some(entry) = value.get(key) {
                if let Some(entry) = entry.as_str() { entries.insert(format!("{path}:{key}={entry}（清单）")); }
                else if let Some(items) = entry.as_object() {
                    for (name, entry) in items { if let Some(entry) = entry.as_str() { entries.insert(format!("{path}:{key}.{name}={entry}（清单）")); } }
                }
            }
        }
    } else {
        let value: toml::Value = toml::from_str(&content).map_err(|error| error.to_string())?;
        if path.ends_with("Cargo.toml") {
            cargo_dependencies(&value, path, "", dependencies);
            if let Some(entry) = value.get("lib").and_then(|entry| entry.get("path")).and_then(toml::Value::as_str) { entries.insert(format!("{path}:lib={entry}（清单）")); }
            if let Some(binaries) = value.get("bin").and_then(toml::Value::as_array) {
                for binary in binaries {
                    if let Some(entry) = binary.get("path").and_then(toml::Value::as_str) { entries.insert(format!("{path}:bin={entry}（清单）")); }
                }
            }
        } else {
            if let Some(project) = value.get("project") {
                if let Some(items) = project.get("dependencies").and_then(toml::Value::as_array) {
                    for item in items { if let Some(name) = item.as_str() { dependencies.insert(format!("{name} [{path}]")); } }
                }
                if let Some(scripts) = project.get("scripts").and_then(toml::Value::as_table) {
                    for (name, entry) in scripts { entries.insert(format!("{path}:{name}={entry}（清单）")); }
                }
            }
            if let Some(poetry) = value.get("tool").and_then(|tool| tool.get("poetry")).and_then(|poetry| poetry.get("dependencies")).and_then(toml::Value::as_table) {
                for (name, version) in poetry { dependencies.insert(format!("{name}={version} [{path}]")); }
            }
        }
    }
    Ok(())
}

fn cargo_dependencies(value: &toml::Value, path: &str, scope: &str, output: &mut BTreeSet<String>) {
    let Some(table) = value.as_table() else { return; };
    for (key, value) in table {
        if matches!(key.as_str(), "dependencies" | "dev-dependencies" | "build-dependencies") {
            if let Some(items) = value.as_table() {
                for (name, details) in items {
                    let version = details.as_str().or_else(|| details.get("version").and_then(toml::Value::as_str)).unwrap_or("路径/工作区/git声明");
                    output.insert(format!("{name}@{version} [{path}:{scope}{key}]"));
                }
            }
        } else if matches!(key.as_str(), "workspace" | "target") || scope.starts_with("target.") {
            cargo_dependencies(value, path, &format!("{scope}{key}."), output);
        }
    }
}

fn language(extension: &str) -> &str {
    match extension { "ts" | "tsx" => "TypeScript", "js" | "jsx" => "JavaScript", "rs" => "Rust", "py" => "Python", "go" => "Go", other => other }
}

fn responsibility(path: &str) -> &'static str {
    match path.rsplit('/').next().unwrap_or(path) {
        "api" | "routes" | "controllers" => "接口与请求处理", "components" | "views" | "pages" => "界面组件",
        "tests" | "__tests__" => "验证测试", "docs" | "doc" => "文档", "scripts" => "构建/运维脚本",
        "models" | "data" => "数据定义", "lib" | "utils" => "共享逻辑", "src" => "产品源码", _ => "按名称无法确定，需读取源码",
    }
}

fn bound_text(text: &str) -> String {
    let total = text.chars().count();
    if total <= 3000 { return text.into(); }
    let prefix: String = text.chars().take(2900).collect();
    format!("{prefix}\n[概览达到3000字符预算，省略{}字符；请限定目录检索或读取清单。]", total - 2900)
}

fn section(label: &str, text: &str, budget: usize) -> String {
    let length = text.chars().count();
    if length <= budget { return format!("{label}：{text}"); }
    let kept = budget.saturating_sub(70);
    format!("{label}：{}[本节省略{}字符，读取清单或限定目录继续]", text.chars().take(kept).collect::<String>(), length - kept)
}
