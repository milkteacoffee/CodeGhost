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

/// 判定根目录属于哪种工作区，并列出其中真实存在的子包。
///
/// 没有识别到任何工作区时返回 `WorkspaceKind::None`。任何读取/解析失败都降级为
/// `None`，绝不抛错——识别失败不应阻断验证命令发现。
pub fn detect_workspace(root: &Path) -> WorkspaceKind {
    if let Some(kind) = detect_cargo(root) {
        return kind;
    }
    if let Some(kind) = detect_maven(root) {
        return kind;
    }
    if let Some(kind) = detect_dotnet(root) {
        return kind;
    }
    if let Some(kind) = detect_node(root) {
        return kind;
    }
    WorkspaceKind::None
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

fn detect_node(root: &Path) -> Option<WorkspaceKind> {
    let package_path = root.join("package.json");
    let text = fs::read_to_string(&package_path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;

    let mut globs: Vec<String> = Vec::new();
    if let Some(workspaces) = value.get("workspaces") {
        match workspaces {
            serde_json::Value::Array(items) => {
                for item in items {
                    if let Some(pattern) = item.as_str() {
                        globs.push(pattern.to_string());
                    }
                }
            }
            serde_json::Value::Object(object) => {
                if let Some(packages) = object.get("packages").and_then(|value| value.as_array()) {
                    for item in packages {
                        if let Some(pattern) = item.as_str() {
                            globs.push(pattern.to_string());
                        }
                    }
                }
            }
            _ => {}
        }
    }

    // pnpm 用独立文件，Lerna 用 lerna.json 声明工作区。
    if globs.is_empty() {
        if let Ok(pnpm) = fs::read_to_string(root.join("pnpm-workspace.yaml")) {
            for line in pnpm.lines() {
                let trimmed = line.trim();
                if let Some(pattern) = trimmed.strip_prefix('-') {
                    let pattern = pattern.trim().trim_matches('"').to_string();
                    if !pattern.is_empty() {
                        globs.push(pattern);
                    }
                }
            }
        }
    }
    if globs.is_empty() {
        if let Ok(lerna) = fs::read_to_string(root.join("lerna.json")) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&lerna) {
                if let Some(packages) = value.get("packages").and_then(|value| value.as_array()) {
                    globs.extend(
                        packages
                            .iter()
                            .filter_map(serde_json::Value::as_str)
                            .map(str::to_string),
                    );
                }
            }
        }
    }

    if globs.is_empty() {
        return None;
    }

    let manager = if root.join("pnpm-lock.yaml").is_file() {
        "pnpm"
    } else if root.join("yarn.lock").is_file() {
        "yarn"
    } else {
        "npm"
    };

    let members = resolve_node_globs(root, &globs);
    if members.is_empty() {
        return None;
    }
    Some(WorkspaceKind::Node { manager, members })
}

/// 解析真实存在的Node子包目录；支持精确路径和单层尾通配 `packages/*`。
///
/// 更复杂的 `apps/*/packages` 之类不在本轮范围，如实标注。
fn resolve_node_globs(root: &Path, globs: &[String]) -> Vec<WorkspaceMember> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for glob in globs {
        let pattern = glob.trim();
        if let Some(base) = pattern
            .strip_suffix("/*")
            .or_else(|| (pattern == "*").then_some(""))
        {
            let directory = if base.is_empty() {
                root.to_path_buf()
            } else {
                root.join(base)
            };
            let Ok(entries) = fs::read_dir(directory) else {
                continue;
            };
            for entry in entries.flatten() {
                add_node_member(root, &entry.path(), &mut out, &mut seen);
            }
        } else if !pattern.is_empty() && !pattern.contains('*') && !pattern.contains('?') {
            add_node_member(root, &root.join(pattern), &mut out, &mut seen);
        }
    }
    out
}

fn add_node_member(
    root: &Path,
    path: &Path,
    out: &mut Vec<WorkspaceMember>,
    seen: &mut HashSet<String>,
) {
    let manifest = path.join("package.json");
    if !path.is_dir()
        || !within_root(root, path)
        || !manifest.is_file()
        || !within_root(root, &manifest)
    {
        return;
    }
    let Ok(relative) = path.strip_prefix(root) else {
        return;
    };
    let relative = relative.to_string_lossy().replace('\\', "/");
    if relative.is_empty() || relative == "." {
        return;
    }
    let name = read_package_name(path).unwrap_or_else(|| relative.clone());
    if seen.insert(name.clone()) {
        out.push(WorkspaceMember { name, relative });
    }
}

fn read_package_name(directory: &Path) -> Option<String> {
    let text = fs::read_to_string(directory.join("package.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value
        .get("name")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
}

fn detect_cargo(root: &Path) -> Option<WorkspaceKind> {
    let text = fs::read_to_string(root.join("Cargo.toml")).ok()?;
    let value: toml::Value = toml::from_str(&text).ok()?;
    let members = value
        .get("workspace")
        .and_then(|workspace| workspace.get("members"))
        .and_then(toml::Value::as_array)?;

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for member in members {
        let Some(pattern) = member.as_str() else {
            continue;
        };
        for relative in resolve_cargo_glob(root, pattern) {
            if seen.insert(relative.clone()) {
                let name = read_cargo_name(&root.join(&relative)).unwrap_or_else(|| relative.clone());
                out.push(WorkspaceMember { name, relative });
            }
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(WorkspaceKind::Cargo { members: out })
    }
}

fn resolve_cargo_glob(root: &Path, pattern: &str) -> Vec<String> {
    if let Some(prefix) = pattern.strip_suffix("/*") {
        let directory = root.join(prefix);
        let Ok(entries) = fs::read_dir(&directory) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for entry in entries.flatten() {
            if !entry.path().is_dir() {
                continue;
            }
            if !entry.path().join("Cargo.toml").is_file() {
                continue;
            }
            if !within_root(root, &entry.path()) {
                continue;
            }
            if let Ok(relative) = entry.path().strip_prefix(root) {
                out.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
        out
    } else {
        let directory = root.join(pattern);
        if directory.join("Cargo.toml").is_file() && within_root(root, &directory) {
            vec![pattern.to_string()]
        } else {
            Vec::new()
        }
    }
}

fn read_cargo_name(directory: &Path) -> Option<String> {
    let text = fs::read_to_string(directory.join("Cargo.toml")).ok()?;
    let value: toml::Value = toml::from_str(&text).ok()?;
    value
        .get("package")
        .and_then(|package| package.get("name"))
        .and_then(toml::Value::as_str)
        .map(str::to_string)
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
