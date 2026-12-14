//! Select fresh checks from declared package edges. Never promote an old receipt.
use super::project_ecosystems::{locate_member, within_root, WorkspaceKind, WorkspaceMember, WorkspaceScan};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::Read;
use std::path::Path;

const MANIFEST_BYTES: u64 = 1024 * 1024;

pub(super) struct Impact {
    pub targets: Vec<(String, String)>,
    pub confined: bool,
    pub incomplete: usize,
}

pub(super) fn read_manifest(root: &Path, path: &Path) -> Option<String> {
    if !within_root(root, path) { return None; }
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MANIFEST_BYTES || crate::refactor_fs::is_link(&metadata) { return None; }
    let mut text = String::new();
    crate::refactor_fs::open_checked(path, false).ok()?.take(MANIFEST_BYTES + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 == metadata.len()).then_some(text)
}

fn global(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or("").to_ascii_lowercase();
    matches!(name.as_str(), "package.json" | "cargo.toml" | "cargo.lock" | "package-lock.json"
        | "npm-shrinkwrap.json" | "pnpm-lock.yaml" | "pnpm-workspace.yaml" | "bun.lockb" | "bun.lock"
        | "yarn.lock" | ".npmrc" | ".yarnrc.yml" | "lerna.json" | "agents.md" | "build.rs")
        || name.ends_with(".lock") || name.starts_with("tsconfig") || name.contains(".config.")
        || path.split('/').any(|p| matches!(p, ".cargo" | ".codeghost" | "node_modules"))
}

type Edges = BTreeMap<String, BTreeSet<String>>;

fn node_edges(package: &Value, member: &WorkspaceMember, names: &BTreeMap<String, String>, edges: &mut Edges) -> Option<bool> {
    if package.get("name")?.as_str()? != member.name { return None; }
    let mut broad = package.get("workspaces").is_some();
    for key in ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] {
        let Some(group) = package.get(key) else { continue };
        for (name, spec) in group.as_object()? {
            let spec = spec.as_str()?.trim();
            if let Some(target) = names.get(name) {
                edges.entry(target.clone()).or_default().insert(member.relative.clone());
            }
            // Aliases and path protocols need a package-manager resolver.
            if let Some(value) = spec.strip_prefix("workspace:") {
                broad |= !names.contains_key(name) || value.contains(['/', '@', ':']);
            } else {
                broad |= spec.contains(':') || spec.starts_with(['.', '/', '\\']);
            }
        }
    }
    Some(broad)
}

fn cargo_edges(root: &Path, manifest: &toml::Value, member: &WorkspaceMember,
    names: &BTreeMap<String, String>, edges: &mut Edges, shared: Option<&toml::Value>) -> Option<bool> {
    if manifest.get("package")?.get("name")?.as_str()? != member.name { return None; }
    let mut groups = vec![manifest];
    if let Some(targets) = manifest.get("target") {
        groups.extend(targets.as_table()?.values());
    }
    let mut broad = false;
    for table in groups {
        for field in ["dependencies", "dev-dependencies", "build-dependencies", "dev_dependencies", "build_dependencies"] {
            let Some(deps) = table.get(field) else { continue };
            for (alias, raw) in deps.as_table()? {
                let inherited = raw.get("workspace").and_then(toml::Value::as_bool) == Some(true);
                let spec = if inherited { shared?.get(alias)? } else { raw };
                if !spec.is_table() && !spec.is_str() { return None; }
                let name = match spec.get("package") { Some(v) => v.as_str()?, None => alias.as_str() };
                let target = names.get(name);
                if let Some(path) = spec.get("path") {
                    let base = if inherited { root.to_path_buf() } else { root.join(&member.relative) };
                    let Some(expected) = target else { broad = true; continue };
                    // Only resolve paths within this grant. Never read a dependency outside it.
                    let path = path.as_str()?;
                    if Path::new(path).is_absolute() || path.contains(':') { broad = true; continue; }
                    let actual = base.join(path);
                    if !within_root(root, &actual) || actual.canonicalize().ok()? != root.join(expected).canonicalize().ok()? {
                        broad = true;
                    }
                }
                if let Some(target) = target {
                    edges.entry(target.clone()).or_default().insert(member.relative.clone());
                }
            }
        }
    }
    Some(broad)
}

pub(super) fn plan(root: &Path, scan: &WorkspaceScan, workspace: &WorkspaceKind, changed: &[String], input_complete: bool) -> Impact {
    let (members, node) = match workspace {
        WorkspaceKind::Node { members, .. } => (members, true),
        WorkspaceKind::Cargo { members } => (members, false),
        _ => return Impact { targets: vec![], confined: false, incomplete: 0 },
    };
    let mut incomplete = 0;
    let mut broad = !input_complete || changed.is_empty() || scan.incomplete > 0;
    let mut names = BTreeMap::new();
    let mut paths = BTreeSet::new();
    for member in members {
        paths.insert(member.relative.clone());
        if member.name.trim().is_empty() || names.insert(member.name.clone(), member.relative.clone()).is_some() {
            incomplete += 1;
        }
    }
    let cargo = if node {
        if let Some(package) = scan.manifests.get(&root.join("package.json")).and_then(|s| serde_json::from_str::<Value>(s).ok()) {
            // 根包也可能直接使用子包，或通过 overrides 改写解析结果。
            broad |= ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].iter()
                .filter_map(|key| package.get(*key)).any(|deps| deps.as_object().is_none_or(|map|
                    map.iter().any(|(name, spec)| names.contains_key(name) || spec.as_str().is_none_or(|s| s.contains(':') || s.starts_with('.')))));
            broad |= package.get("overrides").is_some() || package.get("resolutions").is_some();
        }
        None
    } else {
        let value = scan.manifests.get(&root.join("Cargo.toml")).and_then(|s| s.parse::<toml::Value>().ok());
        if value.is_none() { incomplete += 1; }
        // A root package can consume any member. Keep its checks in the contract.
        broad |= value.as_ref().is_some_and(|v| v.get("package").is_some() || v.get("patch").is_some());
        value
    };
    let shared = cargo.as_ref().and_then(|v| v.get("workspace")?.get("dependencies"));
    let mut edges = Edges::new();
    let mut untested = BTreeSet::new();
    for member in members {
        let path = root.join(&member.relative).join(if node { "package.json" } else { "Cargo.toml" });
        let report = scan.manifests.get(&path).and_then(|s| {
            if node {
                let package = serde_json::from_str::<Value>(s).ok()?;
                if !super::verification_ecosystems::has_member_test(&package) {
                    untested.insert(member.relative.clone());
                }
                node_edges(&package, member, &names, &mut edges)
            } else {
                cargo_edges(root, &s.parse::<toml::Value>().ok()?, member, &names, &mut edges, shared)
            }
        });
        match report {
            Some(wider) => broad |= wider,
            None => incomplete += 1,
        }
    }
    let mut seeds = BTreeSet::new();
    for path in changed {
        if global(path) { broad = true; }
        if let Some(member) = locate_member(workspace, path) {
            seeds.insert(member.relative.clone());
        } else { broad = true; }
    }
    if broad || incomplete > 0 || seeds.is_empty() {
        return Impact { confined: false, incomplete, targets: paths.into_iter()
            .map(|path| (path, "项目级改动或依赖范围不确定，扩大复验".into())).collect() };
    }
    let mut visited = seeds.clone();
    let mut queue: VecDeque<_> = seeds.into_iter().map(|path| (path.clone(), path)).collect();
    let mut targets = Vec::new();
    while let Some((path, chain)) = queue.pop_front() {
        if let Some(consumers) = edges.get(&path) {
            for consumer in consumers {
                if visited.insert(consumer.clone()) {
                    let route = if chain.len() < 640 { format!("{chain} → {consumer}") } else { format!("… → {path} → {consumer}") };
                    queue.push_back((consumer.clone(), route));
                }
            }
        }
        targets.push((path, format!("改动与依赖路径：{chain}")));
    }
    Impact { targets, confined: visited.is_disjoint(&untested), incomplete }
}
