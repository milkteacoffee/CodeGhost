//! monorepo / 工作区结构识别。
//!
//! `discover_checks` 只做单包层面的清单识别。本模块补上"大仓"视角：
//! 先判定根目录是不是某个工作区（pnpm/npm/yarn/Lerna workspaces、Cargo workspace、
//! Maven 多模块、.NET solution），再列出其中真实存在的子包，最后把改动文件
//! 映射到它所属的子包。
//!
//! 设计约束（来自任务 O2 与团队约定）：
//! - 只读取清单，任何命令都不执行，更不自动安装工具链。
//! - 子包清单必须是"真实存在"的：目录在、对应 manifest 在、且落在工作区边界内。
//! - 工作区边界与符号链接必须校验，禁止借 `..` 或软链逃逸出根目录。

use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// 工作区里一个真实存在的子包/子模块。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceMember {
    /// 包名：`package.json` 的 `name` / Maven `artifactId` / Cargo 包名 / `.sln` 工程名。
    pub name: String,
    /// 相对工作区根的子包根目录（已在边界内且真实存在）。
    pub relative: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkspaceKind {
    None,
    /// Node 系 monorepo：pnpm / npm / yarn / Lerna workspaces。
    Node { manager: &'static str, members: Vec<WorkspaceMember> },
    /// Cargo workspace。
    Cargo { members: Vec<WorkspaceMember> },
    /// Maven 多模块。
    Maven { modules: Vec<WorkspaceMember> },
    /// .NET solution。
    DotNet { projects: Vec<WorkspaceMember> },
}

#[cfg(test)]
pub fn detect_workspace(root: &Path) -> WorkspaceKind {
    scan_workspaces(root).kinds.into_iter().next().unwrap_or(WorkspaceKind::None)
}

/// 发现和依赖分析共用一份清单快照。缺失与无法读取分开处理。
#[derive(Default)]
pub(super) struct WorkspaceScan {
    pub kinds: Vec<WorkspaceKind>,
    pub manifests: std::collections::HashMap<PathBuf, String>,
    pub incomplete: usize,
    bytes: usize,
    entries: usize,
}

pub(super) fn scan_workspaces(root: &Path) -> WorkspaceScan {
    let mut scan = WorkspaceScan::default();
    if let Some(cargo) = scan.read(root, &root.join("Cargo.toml")) {
        match cargo.parse::<toml::Value>() {
            Ok(value) => {
                if let Some(workspace) = value.get("workspace") {
                    if workspace.get("exclude").is_some() { scan.incomplete += 1; }
                    if let Some(list) = workspace.get("members") {
                        let patterns = list.as_array().and_then(|a| a.iter().map(toml::Value::as_str).collect::<Option<Vec<_>>>());
                        if let Some(patterns) = patterns {
                            let members = scan.resolve(root, &patterns, "Cargo.toml");
                            if !members.is_empty() { scan.kinds.push(WorkspaceKind::Cargo { members }); }
                        } else { scan.incomplete += 1; }
                    }
                }
            }
            Err(_) => scan.incomplete += 1,
        }
    }
    let mut patterns = Vec::new();
    for file in ["package.json", "lerna.json"] {
        let Some(text) = scan.read(root, &root.join(file)) else { continue };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { scan.incomplete += 1; continue };
        if !value.is_object() { scan.incomplete += 1; continue; }
        let list = if file == "lerna.json" { value.get("packages") } else { value.get("workspaces") };
        if let Some(list) = list {
            let list = list.get("packages").unwrap_or(list);
            match serde_json::from_value::<Vec<String>>(list.clone()) {
                Ok(items) => patterns.extend(items),
                Err(_) => scan.incomplete += 1,
            }
        }
    }
    if let Some(text) = scan.read(root, &root.join("pnpm-workspace.yaml")) {
        if pnpm_patterns(&text, &mut patterns).is_none() { scan.incomplete += 1; }
    }
    let patterns: Vec<_> = patterns.iter().map(String::as_str).collect();
    let members = scan.resolve(root, &patterns, "package.json");
    if !members.is_empty() {
        scan.kinds.push(WorkspaceKind::Node { manager: node_manager(root), members });
    }
    scan.kinds.extend(detect_maven(root));
    scan.kinds.extend(detect_dotnet(root));
    scan
}

pub(super) fn node_manager(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").is_file() || root.join("pnpm-workspace.yaml").is_file() { "pnpm" }
    else if root.join("yarn.lock").is_file() { "yarn" }
    else if root.join("bun.lock").is_file() || root.join("bun.lockb").is_file() { "bun" }
    else { "npm" }
}

/// 把改动文件映射到它所属的子包（取相对路径最长前缀的那个成员）。
///
/// 文件不在任何子包内（或根本不是 monorepo）时返回 `None`。
pub fn locate_member<'a>(kind: &'a WorkspaceKind, changed_file: &str) -> Option<&'a WorkspaceMember> {
    let members: &[WorkspaceMember] = match kind {
        WorkspaceKind::None => return None,
        WorkspaceKind::Node { members, .. } => members,
        WorkspaceKind::Cargo { members } => members,
        WorkspaceKind::Maven { modules } => modules,
        WorkspaceKind::DotNet { projects } => projects,
    };
    let mut best: Option<&'a WorkspaceMember> = None;
    let mut best_len = 0usize;
    for member in members {
        let prefix = format!("{}/", member.relative);
        if changed_file.starts_with(&prefix) && member.relative.len() > best_len {
            best = Some(member);
            best_len = member.relative.len();
        }
    }
    best
}

/// 符号链接安全的边界校验：候选路径解析后必须位于根目录之内。
///
/// 已存在路径解析真实目标；缺失路径验证最近的已存在祖先，不能沿外部联接回退为词法允许。
pub fn within_root(root: &Path, candidate: &Path) -> bool {
    let Ok(canon_root) = root.canonicalize() else { return false; };
    if let Ok(canon) = candidate.canonicalize() { return canon.starts_with(&canon_root); }
    if !candidate.starts_with(root) || candidate.components().any(|part| matches!(part, Component::ParentDir)) { return false; }
    for ancestor in candidate.ancestors() {
        match ancestor.canonicalize() {
            Ok(canon) => return canon.starts_with(&canon_root),
            Err(_) if ancestor.symlink_metadata().is_ok() => return false,
            Err(_) => {}
        }
    }
    false
}

// ---- 各工作区类型的探测实现 ----

// 只接受 packages 下的简单块列表。其他 YAML 形式需要完整解析器，不能据此缩小检查范围。
fn pnpm_patterns(text: &str, out: &mut Vec<String>) -> Option<()> {
    let mut packages = false;
    let mut found = false;
    let mut count = 0;
    for line in text.lines() {
        let item = line.trim();
        if item.is_empty() || item.starts_with('#') { continue; }
        if !line.starts_with(char::is_whitespace) && !item.starts_with('-') {
            packages = item.starts_with("packages:");
            if packages {
                if found || item.split('#').next()?.trim() != "packages:" { return None; }
                found = true;
            } else if !item.contains(':') || item.starts_with(['"', '\'', '{', '<']) { return None; }
            continue;
        }
        if !packages { continue; }
        let value = item.strip_prefix("- ")?.split('#').next()?.trim();
        let value = match value.chars().next()? {
            quote @ ('\'' | '"') => value.strip_prefix(quote)?.strip_suffix(quote)?,
            _ => value,
        };
        if value.contains(['"', '\'', '\\']) { return None; }
        out.push(value.to_string());
        count += 1;
    }
    (!found || count > 0).then_some(())
}

fn directory_inside(root: &Path, candidate: &Path) -> bool {
    let Ok(relative) = candidate.strip_prefix(root) else { return false; };
    let mut current = root.to_path_buf();
    for part in relative.components() {
        let Component::Normal(part) = part else { return false };
        current.push(part);
        let Ok(meta) = current.symlink_metadata() else { return false };
        if !meta.is_dir() || crate::refactor_fs::is_link(&meta) { return false; }
    }
    within_root(root, candidate)
}

impl WorkspaceScan {
    fn read(&mut self, root: &Path, path: &Path) -> Option<String> {
        if path.symlink_metadata().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) { return None; }
        if self.bytes < 16 * 1024 * 1024 {
            if let Some(text) = super::verification_impact::read_manifest(root, path) {
                self.bytes += text.len();
                if self.bytes <= 16 * 1024 * 1024 {
                    self.manifests.insert(path.to_owned(), text.clone());
                    return Some(text);
                }
            }
        }
        self.incomplete += 1;
        None
    }

    fn resolve(&mut self, root: &Path, patterns: &[&str], file: &str) -> Vec<WorkspaceMember> {
        let mut members = Vec::new();
        let mut seen = HashSet::new();
        let mut globs = std::collections::BTreeSet::new();
        if patterns.len() > 512 { self.incomplete += 1; return members; }
        for &pattern in patterns {
            let pattern = pattern.strip_prefix("./").unwrap_or(pattern).trim_end_matches('/');
            let wildcard = pattern == "*" || pattern.ends_with("/*");
            let base = if pattern == "*" { "" } else { pattern.strip_suffix("/*").unwrap_or(pattern) };
            if pattern.is_empty() || pattern.len() > 512 || pattern.starts_with(['/', '-', '!'])
                || base.contains(['*', '?', '[', ']', '{', '}', ':', '\\', '(', ')', '|'])
                || base.chars().any(char::is_control)
                || (!base.is_empty() && base.split('/').any(|s| s.is_empty() || s.trim() != s || s == "." || s == "..")) {
                self.incomplete += 1;
                continue;
            }
            if !globs.insert(pattern) { continue; }
            let dir = root.join(base);
            if !directory_inside(root, &dir) { self.incomplete += 1; continue; }
            if !wildcard {
                self.add_member(root, &dir, file, true, &mut seen, &mut members);
                continue;
            }
            let Ok(entries) = fs::read_dir(&dir) else { self.incomplete += 1; continue };
            for entry in entries {
                self.entries += 1;
                if self.entries > 4096 { self.incomplete += 1; return members; }
                let Ok(entry) = entry else { self.incomplete += 1; continue };
                let Ok(meta) = entry.path().symlink_metadata() else { self.incomplete += 1; continue };
                if crate::refactor_fs::is_link(&meta) { self.incomplete += 1; continue; }
                if !meta.is_dir() || entry.file_name() == "node_modules" || entry.file_name() == ".git" { continue; }
                if !directory_inside(root, &entry.path()) { self.incomplete += 1; continue; }
                self.add_member(root, &entry.path(), file, false, &mut seen, &mut members);
            }
        }
        members.sort_by(|a, b| a.relative.cmp(&b.relative));
        members
    }

    fn add_member(&mut self, root: &Path, dir: &Path, file: &str, exact: bool,
        seen: &mut HashSet<String>, members: &mut Vec<WorkspaceMember>) {
        let Some(relative) = dir.strip_prefix(root).ok().and_then(Path::to_str) else { self.incomplete += 1; return };
        let relative = relative.replace('\\', "/");
        if relative.is_empty() || relative.starts_with('-') || relative.len() > 512 || relative.chars().any(char::is_control) {
            self.incomplete += 1;
            return;
        }
        if seen.contains(&relative) { return; }
        if members.len() >= 512 { self.incomplete += 1; return; }
        let path = dir.join(file);
        let Some(text) = self.read(root, &path) else {
            if exact { self.incomplete += 1; }
            return;
        };
        let name = if file == "package.json" {
            serde_json::from_str::<serde_json::Value>(&text).ok()
                .and_then(|v| Some(v.get("name")?.as_str()?.to_owned()))
        } else {
            text.parse::<toml::Value>().ok()
                .and_then(|v| Some(v.get("package")?.get("name")?.as_str()?.to_owned()))
        };
        let name = name.filter(|s| s.len() <= 256 && !s.chars().any(char::is_control)).unwrap_or_default();
        seen.insert(relative.clone());
        members.push(WorkspaceMember { name, relative });
    }
}

fn detect_maven(root: &Path) -> Option<WorkspaceKind> {
    let text = fs::read_to_string(root.join("pom.xml")).ok()?;
    let modules = parse_maven_modules(&text)?;
    let mut out = Vec::new();
    for module in modules {
        let directory = root.join(&module);
        if !within_root(root, &directory) {
            continue;
        }
        if !directory.join("pom.xml").is_file() {
            continue;
        }
        let name = read_maven_artifact_id(&directory).unwrap_or_else(|| module.clone());
        out.push(WorkspaceMember { name, relative: module });
    }
    if out.is_empty() {
        None
    } else {
        Some(WorkspaceKind::Maven { modules: out })
    }
}

/// 朴素提取 `<modules>` 段内的每个 `<module>` 文本。
///
/// 不解析命名空间/继承；够用于"列出子模块目录"这一目的，复杂 POM 不在范围。
fn parse_maven_modules(text: &str) -> Option<Vec<String>> {
    let open = text.find("<modules>")?;
    let close = text.find("</modules>")?;
    if close < open {
        return None;
    }
    let body = &text[open + "<modules>".len()..close];
    let mut out = Vec::new();
    for rest in body.split("<module>").skip(1) {
        if let Some(end) = rest.find("</module>" ) {
            let value = rest[..end].trim().to_string();
            if !value.is_empty() { out.push(value); }
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn read_maven_artifact_id(directory: &Path) -> Option<String> {
    let text = fs::read_to_string(directory.join("pom.xml")).ok()?;
    let open = text.find("<artifactId>")?;
    let close = text.find("</artifactId>")?;
    if close < open {
        return None;
    }
    let value = text[open + "<artifactId>".len()..close].trim().to_string();
    if value.is_empty() { None } else { Some(value) }
}

fn detect_dotnet(root: &Path) -> Option<WorkspaceKind> {
    let mut solution: Option<PathBuf> = None;
    let Ok(entries) = fs::read_dir(root) else {
        return None;
    };
    for entry in entries.flatten() {
        if entry
            .path()
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.eq_ignore_ascii_case("sln"))
            .unwrap_or(false)
        {
            solution = Some(entry.path());
            break;
        }
    }
    let solution = solution?;
    let text = fs::read_to_string(&solution).ok()?;
    let projects = parse_dotnet_projects(&text);
    if projects.is_empty() {
        return None;
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (name, csproj_relative) in projects {
        let csproj_path = root.join(&csproj_relative);
        if !within_root(root, &csproj_path) || !csproj_path.is_file() {
            continue;
        }
        // 成员应以 .csproj 的父目录表达，而不是把 .csproj 文件当目录：
        // 这样 locate_member 才能用 `父目录/` 前缀去匹配源码文件（如 src/Proj/Class1.cs）。
        let dir_relative = Path::new(&csproj_relative)
            .parent()
            .map(|parent| parent.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if dir_relative.is_empty() {
            continue;
        }
        if seen.insert(dir_relative.clone()) {
            out.push(WorkspaceMember { name, relative: dir_relative });
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(WorkspaceKind::DotNet { projects: out })
    }
}

/// 解析 `.sln` 的 `Project(...)` 行，取 `(名称, 相对路径)`。
///
/// 形如 `Project("{guid}") = "Name", "path\proj.csproj", "{guid}"`。
fn parse_dotnet_projects(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with("Project(") {
            continue;
        }
        let Some(separator) = line.find(" = ") else {
            continue;
        };
        let after = &line[separator + 3..];
        let parts: Vec<&str> = after.split("\", \"").collect();
        if parts.len() >= 2 {
            let name = parts[0].trim().trim_matches('"').to_string();
            let path = parts[1].trim().trim_matches('"').replace('\\', "/");
            out.push((name, path));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_pnpm_workspace_members_by_glob() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join("package.json"),
            r#"{"name":"mono","workspaces":["packages/*"]}"#,
        )
        .unwrap();
        fs::write(root.path().join("pnpm-lock.yaml"), "lockfileVersion: 9").unwrap();
        for name in ["app", "core"] {
            let dir = root.path().join("packages").join(name);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("package.json"), format!(r#"{{"name":"@{name}"}}"#)).unwrap();
        }
        // 不存在的包目录不应被算作成员。
        fs::create_dir_all(root.path().join("packages/orphan")).unwrap();

        let kind = detect_workspace(root.path());
        match kind {
            WorkspaceKind::Node { manager, members } => {
                assert_eq!(manager, "pnpm");
                let names: Vec<&str> = members.iter().map(|member| member.name.as_str()).collect();
                assert!(names.contains(&"@app"));
                assert!(names.contains(&"@core"));
                assert_eq!(members.len(), 2, "orphan 无 package.json，不应算成员");
            }
            other => panic!("期望 Node 工作区，实际 {other:?}"),
        }
    }

    #[test]
    fn locates_deepest_member_for_changed_file() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join("package.json"),
            r#"{"workspaces":["packages/*","packages/nested/*"]}"#,
        )
        .unwrap();
        for prefix in ["packages/a", "packages/nested/b"] {
            let dir = root.path().join(prefix);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("package.json"), format!(r#"{{"name":"{prefix}"}}"#)).unwrap();
        }
        let kind = detect_workspace(root.path());
        let located = locate_member(&kind, "packages/nested/b/src/index.ts");
        assert_eq!(located.map(|member| member.relative.as_str()), Some("packages/nested/b"));
    }

    #[test]
    fn within_root_rejects_parent_dir_escape() {
        let root = tempfile::tempdir().unwrap();
        let inside = root.path().join("sub");
        let escape = root.path().join("sub").join("..").join("..").join("outside");
        assert!(within_root(root.path(), &inside));
        assert!(!within_root(root.path(), &escape));
    }

    #[cfg(windows)]
    #[test]
    fn external_junction_and_missing_descendants_are_rejected() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("root");
        let outside = fixture.path().join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("package.json"), r#"{"name":"outside"}"#).unwrap();
        fs::write(root.join("package.json"), r#"{"workspaces":["linked"]}"#).unwrap();
        let link = root.join("linked");
        let status = crate::process_command::background_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path $env:CG_TEST_LINK -Target $env:CG_TEST_TARGET -ErrorAction Stop | Out-Null"])
            .env("CG_TEST_LINK", &link).env("CG_TEST_TARGET", &outside).status().unwrap();
        assert!(status.success());
        assert!(!within_root(&root, &link));
        assert!(!within_root(&root, &link.join("missing/package.json")));
        assert_eq!(detect_workspace(&root), WorkspaceKind::None);
        fs::remove_dir(&link).unwrap();
        assert!(outside.join("package.json").is_file());
    }

    #[test]
    fn detects_maven_multi_module() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join("pom.xml"),
            "<project><modules><module>service-a</module><module>service-b</module></modules></project>",
        )
        .unwrap();
        for name in ["service-a", "service-b"] {
            let dir = root.path().join(name);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("pom.xml"), format!(r#"<project><artifactId>{name}</artifactId></project>"#)).unwrap();
        }
        match detect_workspace(root.path()) {
            WorkspaceKind::Maven { modules } => {
                assert_eq!(modules.len(), 2);
                assert!(modules.iter().any(|member| member.relative == "service-a"));
            }
            other => panic!("期望 Maven 工作区，实际 {other:?}"),
        }
    }

    #[test]
    fn detects_cargo_workspace_members() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join("Cargo.toml"),
            "[workspace]\nmembers = [\"crates/*\"]\n",
        )
        .unwrap();
        for name in ["alpha", "beta"] {
            let dir = root.path().join("crates").join(name);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("Cargo.toml"), format!("[package]\nname='{name}'\nversion='0.1.0'")).unwrap();
        }
        match detect_workspace(root.path()) {
            WorkspaceKind::Cargo { members } => {
                assert_eq!(members.len(), 2);
                assert!(members.iter().any(|member| member.name == "alpha"));
            }
            other => panic!("期望 Cargo 工作区，实际 {other:?}"),
        }
    }

    #[test]
    fn non_workspace_root_is_none() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("README.md"), "hi").unwrap();
        assert_eq!(detect_workspace(root.path()), WorkspaceKind::None);
    }

    #[test]
    fn dotnet_solution_members_located_by_parent_directory() {
        // .sln 里项目指向 `src/MyProj/MyProj.csproj`；成员定位必须以其父目录
        // `src/MyProj` 表达，才能用前缀匹配源码（src/MyProj/Class1.cs）。
        let root = tempfile::tempdir().unwrap();
        let sln = "Project(\"{guid}\") = \"MyProj\", \"src/MyProj/MyProj.csproj\", \"{guid}\"\nEndProject\n";
        fs::write(root.path().join("App.sln"), sln).unwrap();
        fs::create_dir_all(root.path().join("src/MyProj")).unwrap();
        fs::write(root.path().join("src/MyProj/MyProj.csproj"), "<Project></Project>").unwrap();
        fs::write(root.path().join("src/MyProj/Class1.cs"), "class Class1 {}").unwrap();

        let kind = detect_workspace(root.path());
        let WorkspaceKind::DotNet { ref projects } = kind else {
            panic!("期望 .NET solution 工作区，实际 {kind:?}");
        };
        assert_eq!(projects.len(), 1, "应识别一个 solution 成员");
        assert_eq!(projects[0].relative, "src/MyProj", "成员应以 .csproj 父目录表达，而非把 .csproj 当目录");
        // locate_member 必须能按父目录前缀匹配到源码文件。
        let located = locate_member(&kind, "src/MyProj/Class1.cs");
        assert_eq!(located.map(|member| member.relative.as_str()), Some("src/MyProj"));
    }
}
