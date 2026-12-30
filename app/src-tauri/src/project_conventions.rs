//! 只读收集当前项目的开发约定与候选封装。外部传入的版本只用于比较，不参与路径选择。
use crate::{
    encoded_text, refactor_fs,
    source_files::{self, context_policy},
    task_safety,
    workspace::WorkspaceState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::Read,
    path::Path,
    time::{Duration, Instant},
};

const MAX_FILES: usize = 48;
const FILE_BYTES: usize = 16 * 1024;
const TOTAL_BYTES: usize = 256 * 1024;
const MAX_VISITS: usize = 4_096;
const MAX_DIRECTORIES: usize = 192;
const MAX_DEPTH: usize = 12;
const WALK_BUDGET: Duration = Duration::from_millis(250);
const SCAN_BUDGET: Duration = Duration::from_millis(500);

#[derive(Deserialize)]
pub struct Previous {
    path: String,
    stamp: String,
}

#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Guide,
    Config,
    Helper,
}

#[derive(Serialize)]
struct Entry {
    path: String,
    kind: Kind,
    stamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<String>,
}

#[derive(Default, Serialize)]
pub struct Conventions {
    files: Vec<Entry>,
    partial: bool,
}

fn exclude(name: &str, directory: bool) -> bool {
    if name.starts_with(".env")
        || [
            "credential",
            "secret",
            "password",
            "privatekey",
            "private_key",
            "apikey",
            "api_key",
            "access_token",
            "id_ed25519",
            "id_rsa",
        ]
        .iter()
        .any(|word| name.contains(word))
    {
        return true;
    }
    directory
        && ((name.starts_with('.') && !matches!(name, ".cursor" | ".github"))
            || matches!(
                name,
                "build"
                    | "out"
                    | "vendor"
                    | "third_party"
                    | "third-party"
                    | "node_modules"
                    | "dist"
                    | "target"
                    | "venv"
                    | "__pycache__"
                    | "cache"
                    | "generated"
                    | "coverage"
                    | "bin"
                    | "obj"
                    | "tmp"
                    | "temp"
                    | "logs"
                    | "tests"
                    | "test"
                    | "__tests__"
                    | "fixtures"
                    | "mocks"
                    | "snapshots"
                    | "examples"
                    | "data"
                    | "backup"
                    | "backups"
            ))
}

fn candidate(relative: &str) -> Option<Kind> {
    let lower = relative.to_ascii_lowercase();
    let (directory, name) = lower.rsplit_once('/').unwrap_or(("", &lower));
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    if directory == ".cursor/rules" && matches!(ext, "md" | "mdc") || lower == ".cursorrules" {
        return Some(Kind::Guide);
    }
    if directory.is_empty()
        || directory == ".github"
        || directory.starts_with("docs/")
        || directory.starts_with("doc/")
        || matches!(directory, "docs" | "doc")
    {
        let slug = stem.replace(['-', '_', ' '], "");
        if matches!(ext, "md" | "mdx" | "rst" | "txt")
            && (matches!(
                slug.as_str(),
                "codingstandard"
                    | "codingstandards"
                    | "codestandard"
                    | "codestandards"
                    | "codestyle"
                    | "codingstyle"
                    | "styleguide"
                    | "styleguides"
                    | "codingguide"
                    | "codeguide"
                    | "codingguidelines"
                    | "codeguidelines"
                    | "conventions"
                    | "codingconventions"
                    | "contributing"
                    | "development"
                    | "developmentguide"
                    | "developerguide"
            ) || lower == "readme.md"
                || [
                    "代码规范",
                    "编码规范",
                    "开发规范",
                    "编程规范",
                    "命名规范",
                    "贡献指南",
                    "开发约定",
                    "开发指南",
                    "编码约定",
                    "代码风格",
                ]
                .iter()
                .any(|term| stem.contains(term)))
        {
            return Some(Kind::Guide);
        }
    }
    if directory.is_empty()
        && (matches!(
            name,
            ".editorconfig"
                | ".prettierrc"
                | ".eslintrc"
                | "biome.json"
                | "biome.jsonc"
                | ".clang-format"
                | "rustfmt.toml"
                | ".rustfmt.toml"
                | "ruff.toml"
                | ".ruff.toml"
                | "checkstyle.xml"
                | ".flake8"
                | ".pylintrc"
                | ".golangci.yml"
                | ".golangci.yaml"
                | ".stylelintrc"
        ) || matches!(
            stem,
            "eslint.config"
                | "prettier.config"
                | ".eslintrc"
                | ".prettierrc"
                | "stylelint.config"
                | ".stylelintrc"
        ) && matches!(
            ext,
            "js" | "cjs" | "mjs" | "ts" | "cts" | "mts" | "json" | "toml" | "yaml" | "yml"
        ))
    {
        return Some(Kind::Config);
    }
    if !matches!(
        ext,
        "js" | "ts"
            | "jsx"
            | "tsx"
            | "cjs"
            | "mjs"
            | "cts"
            | "mts"
            | "java"
            | "cs"
            | "py"
            | "go"
            | "rs"
            | "kt"
            | "php"
    ) || name.starts_with('.')
        || [".test", ".spec", ".min", ".d", "_test", ".generated", ".g"]
            .iter()
            .any(|part| stem.ends_with(part))
    {
        return None;
    }
    let shared = |part: &str| {
        matches!(
            part,
            "util"
                | "utils"
                | "utility"
                | "utilities"
                | "helper"
                | "helpers"
                | "shared"
                | "common"
                | "lib"
                | "libs"
                | "api"
                | "client"
                | "clients"
                | "http"
                | "request"
                | "network"
                | "hooks"
                | "composables"
        )
    };
    let wrapper = [
        "utils",
        "util",
        "helper",
        "helpers",
        "client",
        "extensions",
        "utility",
        "wrapper",
    ]
    .iter()
    .any(|suffix| stem.ends_with(suffix));
    (shared(stem) || wrapper || directory.split('/').any(shared)).then_some(Kind::Helper)
}

fn discover(
    root: &Path,
    policy: &context_policy::ContextPolicy,
    started: Instant,
    partial: &mut bool,
) -> Result<Vec<(Kind, usize, String)>, String> {
    let rules = context_policy::matcher(root, policy)?;
    let mut walk = ignore::WalkBuilder::new(root);
    let boundary = root.to_owned();
    walk.hidden(false)
        .follow_links(false)
        .parents(false)
        .git_global(false)
        .require_git(false)
        .filter_entry(move |entry| {
            let Some(kind) = entry.file_type() else {
                return false;
            };
            if kind.is_symlink()
                || source_files::ignored_path(entry.path(), &boundary)
                || exclude(
                    &entry.file_name().to_string_lossy().to_ascii_lowercase(),
                    kind.is_dir(),
                )
                || rules
                    .matched_path_or_any_parents(entry.path(), kind.is_dir())
                    .is_ignore()
            {
                return false;
            }
            !kind.is_dir() || entry.metadata().is_ok_and(|m| !source_files::is_link(&m))
        });
    let mut files = Vec::new();
    let mut directories = 0;
    // 深度优先遍历可能在第一个大型子目录耗尽预算，优先枚举根级文件。
    let top = walk.max_depth(Some(1)).build().map(|item| (true, item));
    let nested = walk
        .max_depth(Some(MAX_DEPTH))
        .build()
        .map(|item| (false, item));
    for (index, (shallow, item)) in top.chain(nested).enumerate() {
        if index >= MAX_VISITS || started.elapsed() > WALK_BUDGET {
            *partial = true;
            break;
        }
        let Ok(item) = item else {
            *partial = true;
            continue;
        };
        if item.error().is_some() {
            return Err("无法核对项目忽略规则".into());
        }
        if item.file_type().is_some_and(|kind| kind.is_dir()) {
            if shallow {
                continue;
            }
            directories += 1;
            if directories > MAX_DIRECTORIES {
                *partial = true;
                break;
            }
            if item.depth() == MAX_DEPTH {
                *partial = true;
            }
            continue;
        }
        if !item.file_type().is_some_and(|kind| kind.is_file()) || !shallow && item.depth() == 1 {
            continue;
        }
        let Some(path) = item.path().strip_prefix(root).ok().and_then(Path::to_str) else {
            *partial = true;
            continue;
        };
        #[cfg(windows)]
        let path = &path.replace('\\', "/");
        if let Some(kind) = candidate(path) {
            if refactor_fs::validate_relative(path).is_err() {
                *partial = true;
                continue;
            }
            files.push((kind, item.depth(), path.to_string()));
        }
    }
    // 先读取规范，再读取封装。顺序与目录枚举顺序无关。
    files.sort_unstable();
    Ok(files)
}

fn read_candidate(
    root: &Path,
    path: &str,
    encoding: Option<&str>,
    remaining: &mut usize,
) -> Result<(String, bool), String> {
    let file_path = root.join(path);
    if file_path.canonicalize().as_ref().ok() != Some(&file_path) {
        return Err("规范路径已变化".into());
    }
    let mut file = refactor_fs::open_checked(&file_path, false)?;
    let limit = FILE_BYTES.min(*remaining);
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut bytes = Vec::new();
    (&mut file)
        .take(limit as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let read = bytes.len();
    *remaining -= read;
    if file_path.canonicalize().as_ref().ok() != Some(&file_path)
        || refactor_fs::identity(&file)?
            != refactor_fs::identity(&refactor_fs::open_checked(&file_path, false)?)?
    {
        return Err("规范文件身份已变化".into());
    }
    let mut truncated = size > read as u64;
    if truncated {
        // 截断到完整行，避免把半个标识符误存成可调用接口。
        let newline = match encoding_rs::Encoding::for_bom(&bytes)
            .map(|(enc, _)| enc.name())
            .or(encoding.filter(|_| bytes.contains(&0)))
        {
            Some("UTF-16LE") => bytes
                .chunks_exact(2)
                .rposition(|pair| pair == [10, 0])
                .map(|p| 2 * (p + 1)),
            Some("UTF-16BE") => bytes
                .chunks_exact(2)
                .rposition(|pair| pair == [0, 10])
                .map(|p| 2 * (p + 1)),
            _ => bytes.iter().rposition(|b| *b == b'\n').map(|p| p + 1),
        };
        bytes.truncate(newline.ok_or("首行过长")?);
    }
    let hint = if encoding_rs::Encoding::for_bom(&bytes).is_some()
        || !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok()
    {
        None
    } else {
        encoding
    };
    let mut text = encoded_text::decode(&bytes, hint)?.text;
    if text.len() > limit {
        truncated = true;
        text.truncate(
            text.as_bytes()[..limit]
                .iter()
                .rposition(|b| *b == b'\n')
                .ok_or("首行过长")?
                + 1,
        );
    }
    *remaining -= text.len().saturating_sub(read);
    Ok((text, truncated))
}

pub(crate) fn scan(
    workspace: &WorkspaceState,
    input: &str,
    previous: Option<Vec<Previous>>,
) -> Result<Conventions, String> {
    let previous = previous.unwrap_or_default();
    if previous.len() > 128
        || previous
            .iter()
            .any(|item| item.path.len() > 512 || item.stamp.len() > 128)
    {
        return Err("项目规范索引版本参数超限".into());
    }
    let stamps: HashMap<_, _> = previous.into_iter().map(|f| (f.path, f.stamp)).collect();
    let root = task_safety::authorized(workspace, input)?;
    let started = Instant::now();
    let policy = context_policy::load(&root)?;
    let mut result = Conventions::default();
    let candidates = discover(&root, &policy, started, &mut result.partial)?;
    let mut remaining = TOTAL_BYTES;
    for (index, (kind, _, path)) in candidates.into_iter().enumerate() {
        if index >= MAX_FILES || remaining == 0 || started.elapsed() > SCAN_BUDGET {
            result.partial = true;
            break;
        }
        let Ok((text, truncated)) = read_candidate(
            &root,
            &path,
            policy.source_encoding.as_deref(),
            &mut remaining,
        ) else {
            result.partial = true;
            continue;
        };
        result.partial |= truncated;
        if path.eq_ignore_ascii_case("readme.md") {
            let body = text.to_ascii_lowercase();
            if ![
                "代码规范",
                "编码规范",
                "开发规范",
                "代码风格",
                "编程规范",
                "开发约定",
                "code style",
                "coding style",
                "coding standard",
                "style guide",
                "coding convention",
            ]
            .iter()
            .any(|marker| body.contains(marker))
            {
                continue;
            }
        }
        let stamp = encoded_text::digest(text.as_bytes());
        let unchanged = stamps.get(&path) == Some(&stamp);
        result.files.push(Entry {
            path,
            kind,
            stamp,
            content: (!unchanged).then_some(text),
        });
    }
    if task_safety::authorized(workspace, input)? != root {
        return Err("扫描期间项目授权已变化".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn read_project_conventions(
    workspace: tauri::State<'_, WorkspaceState>,
    workspace_path: String,
    previous: Option<Vec<Previous>>,
) -> Result<Conventions, String> {
    let workspace = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || scan(&workspace, &workspace_path, previous))
        .await
        .map_err(|_| "项目规范扫描中断".to_string())?
}

#[cfg(test)]
#[path = "project_conventions_tests.rs"]
mod tests;
