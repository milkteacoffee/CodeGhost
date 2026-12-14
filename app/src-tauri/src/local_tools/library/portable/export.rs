use super::{format, types::*};
use super::super::{assets, catalog::Catalog, maintenance::types as maintained, types::Registration};
use crate::local_tools::{contract::{json_bytes, Source}, files};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

fn expected(value: &maintained::Expectation) -> Expected {
    match value { maintained::Expectation::Reject => Expected::Reject,
        maintained::Expectation::Output { source } => Expected::Output { blob: format::reference(source) } }
}
fn portable_case(case: &maintained::Case) -> Case {
    Case { id: case.id.clone(), label: case.label.clone(), role: case.role, origin_version: case.origin_version.clone(),
        inputs: case.inputs.iter().map(format::reference).collect(), expected: expected(&case.expected),
        revisions: case.revisions.iter().map(|item| Revision { previous: expected(&item.previous), reason: item.reason.clone(), at: item.at }).collect() }
}
fn sources(case: &maintained::Case) -> Vec<&Source> {
    let mut result: Vec<_> = case.inputs.iter().collect();
    for item in std::iter::once(&case.expected).chain(case.revisions.iter().map(|revision| &revision.previous)) {
        if let maintained::Expectation::Output { source } = item { result.push(source); }
    }
    result
}
fn lineage(catalog: &Catalog<'_>, entry: &Registration, check: &dyn Fn() -> Result<(), String>) -> Result<Vec<Lineage>, String> {
    let mut lineage = BTreeMap::new();
    for version in catalog.versions(&entry.tool_id)? {
        check()?;
        let loaded = files::load(Path::new(&version.manifest.path), MAX_MANIFEST)?;
        if loaded.source != version.manifest { return Err("版本清单身份变化，未导出".into()); }
        let value: serde_json::Value = serde_json::from_slice(&loaded.bytes).map_err(|_| "版本来源清单损坏")?;
        if value.get("kind").and_then(|item| item.as_str()) == Some("imported-csv-v1") {
            let imported: Manifest = serde_json::from_value(value.clone()).map_err(|_| "导入来源记录损坏")?;
            for mut origin in imported.package.lineage { origin.payload_included = false; lineage.insert(origin.source_id.clone(), origin); }
        }
        let parent_id = value.get("baselineId").and_then(|item| item.as_str()).map(str::to_string)
            .or_else(|| value.get("package").and_then(|item| item.get("sourceId")).and_then(|item| item.as_str()).map(str::to_string));
        lineage.insert(version.id.clone(), Lineage { source_id: version.id.clone(), parent_id, version: version.version, payload_included: version.id == entry.id });
    }
    Ok(lineage.into_values().collect())
}
pub fn prepare(catalog: &Catalog<'_>, entry: &Registration, license: &str, included: &[String], check: &dyn Fn() -> Result<(), String>) -> Result<Package, String> {
    let loaded = assets::registered(entry, check)?; let cases = loaded.cases()?;
    let requested: HashSet<_> = included.iter().collect();
    if requested.len() != included.len() || requested.iter().any(|id| !cases.iter().any(|case| &case.id == *id)) {
        return Err("导出样本选择不存在或重复".into());
    }
    let mut blobs: BTreeMap<String, Blob> = BTreeMap::new();
    for case in &cases {
        for source in sources(case) {
            check()?;
            let blob = blobs.entry(source.sha256.clone()).or_insert_with(|| Blob { name: format!("{}.csv", source.sha256),
                sha256: source.sha256.clone(), bytes: source.bytes, content: None });
            if requested.contains(&case.id) && blob.content.is_none() {
                let file = files::reload(source)?;
                blob.content = Some(String::from_utf8(file.bytes.clone()).map_err(|_| "获准样本不是 UTF-8")?);
            }
        }
    }
    let package = Package { schema_version: 1, format: "codeghost-open-tool-v1".into(), engine: "csv-rules-v1".into(),
        runtime: "node-22-or-24-builtins-v1".into(), license: license.into(), source_id: entry.id.clone(), version: entry.version,
        high_watermark: catalog.next_version(&entry.tool_id)?.saturating_sub(1), contract: entry.contract.clone(),
        lineage: lineage(catalog, entry, check)?, cases: cases.iter().map(portable_case).collect(), blobs: blobs.into_values().collect() };
    format::validate(&package)?;
    if json_bytes(&package)?.len() > MAX_PACKAGE { return Err("编码后的开放包超过 32 MiB；减少获准样本或分开传递，不自动截断".into()); }
    check()?; Ok(package)
}
pub fn runtime_files() -> Vec<(&'static str, &'static [u8])> {
    vec![("format-spec.json", include_bytes!("runtime/format-spec.json")), ("schema.mjs", include_bytes!("runtime/schema.mjs")),
        ("csv.mjs", include_bytes!("runtime/csv.mjs")), ("engine.mjs", include_bytes!("runtime/engine.mjs")),
        ("files.mjs", include_bytes!("runtime/files.mjs")), ("runner.mjs", include_bytes!("runtime/runner.mjs"))]
}
pub fn write(root: &files::OutputRoot, package: &Package, operation: &mut crate::local_tools::session::Operation) -> Result<Vec<files::Artifact>, String> {
    let mut writer = files::Writer::new(root); writer.write("tool.cgtool.json", &json_bytes(package)?)?;
    let mut hashes = BTreeMap::new();
    for (name, bytes) in runtime_files() { operation.check()?; writer.write(name, bytes)?; hashes.insert(name, crate::local_tools::contract::hash(bytes)); }
    writer.write("runtime-lock.json", &json_bytes(&serde_json::json!({"nodeMajors":[22,24],"dependencies":[],"sourceLicense":"UNLICENSED","sha256":hashes}))?)?;
    writer.write("README.md", include_bytes!("runtime/README.md"))?;
    writer.write("rules.md", format!("# {}\n\n公开合同与案例：tool.cgtool.json；工具许可：{}。来源散列不是可信签名。\n\n{}\n", package.contract.name, package.license,
        String::from_utf8(json_bytes(&package.contract)?).map_err(|_| "规则编码失败")?).as_bytes())?;
    writer.verify()?; operation.commit(|| Ok(writer.commit()))
}
