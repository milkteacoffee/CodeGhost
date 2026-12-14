use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_MANIFEST_BYTES: u64 = 8_000_000;
pub const MAX_RUNTIME_BYTES: u64 = 2_000_000_000;
pub const MAX_RUNTIME_FILES: usize = 20_000;
pub const COMPONENTS: [&str; 2] = ["webview2", "node"];
pub const NODE_FILES: [&str; 4] = ["runtimes/node/node.exe", "runtimes/node/LICENSE",
    "runtimes/node/node_modules/npm/bin/npm-cli.js", "runtimes/node/node_modules/npm/bin/npx-cli.js"];
pub const WEBVIEW_FILES: [&str; 4] = ["runtimes/webview2/msedgewebview2.exe", "runtimes/webview2/msedge.dll",
    "runtimes/webview2/CodeGhost-redistribution-terms.html", "runtimes/webview2/icudtl.dat"];

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeComponent {
    pub id: String,
    pub version: String,
    pub source_url: String,
    pub archive_sha256: String,
    pub license: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeFile {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeManifest {
    pub schema_version: u32,
    pub platform: String,
    pub components: Vec<RuntimeComponent>,
    pub files: Vec<RuntimeFile>,
}

pub fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn valid_path(value: &str) -> bool {
    !value.is_empty() && value.len() <= 240 && value.split('/').all(|part| {
        let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        !part.is_empty() && part != "." && part != ".." && !part.ends_with([' ', '.'])
            && !part.chars().any(|character| character.is_control() || [92, 58, 42, 63, 34, 60, 62, 124].contains(&(character as u32)))
            && !matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
            && !(stem.chars().count() == 4 && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.chars().last().is_some_and(|character| "123456789¹²³".contains(character)))
    })
}

pub fn valid_source(id: &str, value: &str) -> bool {
    let hosts: &[&str] = match id {
        "node" => &["nodejs.org"],
        "webview2" => &["msedge.sf.dl.delivery.mp.microsoft.com"],
        _ => return false,
    };
    hosts.iter().any(|host| value.starts_with(&format!("https://{host}/")))
        && !value.chars().any(|character| character.is_control() || "?#@\\".contains(character))
}

pub fn validate(manifest: &RuntimeManifest) -> Result<(), String> {
    let components: &[&str] = match manifest.schema_version {
        1 => &COMPONENTS,
        2 => &["node"],
        _ => return Err("便携运行时清单版本无效".into()),
    };
    if manifest.platform != "windows-x64" || manifest.components.len() != components.len()
        || manifest.files.is_empty() || manifest.files.len() > MAX_RUNTIME_FILES {
        return Err("便携运行时清单版本、架构或数量无效".into());
    }
    let mut ids = HashSet::new();
    for component in &manifest.components {
        if !components.contains(&component.id.as_str()) || !ids.insert(component.id.as_str())
            || component.version.len() > 64 || !(3..=4).contains(&component.version.split('.').count())
            || component.version.split('.').any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()))
            || !valid_hash(&component.archive_sha256) || !valid_source(&component.id, &component.source_url)
            || component.license.trim().is_empty() || component.license.len() > 512 {
            return Err("便携运行时来源、版本、许可或组件无效".into());
        }
    }
    let mut paths = HashSet::new();
    let mut total = 0u64;
    for file in &manifest.files {
        if !valid_path(&file.path) || !valid_hash(&file.sha256) || file.bytes > 512_000_000
            || !components.iter().any(|id| file.path.starts_with(&format!("runtimes/{id}/")))
            || !paths.insert(file.path.to_lowercase()) {
            return Err("便携运行时文件路径、哈希、大小或大小写身份无效".into());
        }
        total = total.checked_add(file.bytes).ok_or("便携运行时体积溢出")?;
        if total > MAX_RUNTIME_BYTES { return Err("便携运行时总量超过安全上限".into()); }
    }
    let webview_files: &[&str] = if manifest.schema_version == 1 { &WEBVIEW_FILES } else { &[] };
    for required in NODE_FILES.iter().chain(webview_files) {
        if !manifest.files.iter().any(|file| file.path == *required) {
            return Err(format!("便携运行时缺少必要文件：{required}"));
        }
    }
    Ok(())
}
