use super::super::{contract::*, engine, execution::{Activation, Trial}, files};
use super::types::{now, Registration};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

const JSON_BYTES: usize = 512 * 1024;
pub struct Validated {
    pub frozen: Frozen, pub manifest: files::Loaded, pub root: files::OutputRoot,
    version: Activation, _assets: BTreeMap<String, files::Loaded>,
}
fn parse<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, String> {
    serde_json::from_slice(bytes).map_err(|error| format!("首版本资产结构无效：{error}"))
}
pub fn same_path(left: &Path, right: &Path) -> bool {
    left.to_string_lossy().replace('/', "\\").eq_ignore_ascii_case(&right.to_string_lossy().replace('/', "\\"))
}
fn child(path: &str, parent: &Path) -> Result<String, String> {
    let path = Path::new(path);
    files::validate_path(path)?;
    if !path.parent().is_some_and(|directory| same_path(directory, parent)) {
        return Err("资产必须是所选清单目录内的直接文件，拒绝清单越界".into());
    }
    path.file_name().and_then(|name| name.to_str()).map(str::to_string).ok_or("资产文件名无效".into())
}
fn data<'a>(assets: &'a BTreeMap<String, files::Loaded>, key: &str) -> Result<&'a [u8], String> {
    assets.get(key).map(|item| item.bytes.as_slice()).ok_or_else(|| format!("首版本缺少 {key}"))
}
fn expected_suffixes(frozen: &Frozen) -> Result<HashSet<String>, String> {
    frozen.contract.validate()?;
    if frozen.engine != ENGINE || frozen.limits != Limits::default()
        || frozen.allowed_operations != OPERATIONS.iter().map(|item| item.to_string()).collect::<Vec<_>>()
        || frozen.output_encoding != "UTF-8 BOM + CRLF; delimiter follows contract; cells unchanged"
        || frozen.inputs.is_empty() || frozen.inputs.len() > MAX_FILES
        || frozen.holdout.is_empty() || frozen.holdout.len() > MAX_FILES {
        return Err("引擎、限制、算子或样本角色不受支持；不能隐式升级旧工具".into());
    }
    let sources: Vec<_> = frozen.inputs.iter().chain(&frozen.holdout).chain([&frozen.expected, &frozen.holdout_expected]).collect();
    let mut identities = HashSet::new();
    let mut total = 0_usize;
    for source in sources {
        if source.bytes > MAX_FILE_BYTES || !identities.insert(&source.identity) { return Err("样本过大或角色身份重复".into()); }
        total = total.checked_add(source.bytes).ok_or("样本字节数溢出")?;
    }
    if total > MAX_SOURCE_BYTES || frozen.holdout.iter().any(|item|
        frozen.inputs.iter().any(|input| input.sha256 == item.sha256)) { return Err("样本超限或保留输入不独立".into()); }
    let mut names: HashSet<_> = ["contract.json", "verification.json", "training.csv", "holdout.csv",
        "expected.csv", "holdout-expected.csv"].into_iter().map(str::to_string).collect();
    for (role, count) in [("input", frozen.inputs.len()), ("holdout", frozen.holdout.len())] {
        for index in 1..=count { names.insert(format!("{role}-{index}.csv")); }
    }
    Ok(names)
}
pub fn load(path: &Path, check: &dyn Fn() -> Result<(), String>) -> Result<Validated, String> {
    check()?;
    let manifest = files::load(path, JSON_BYTES)?;
    let version: Activation = parse(&manifest.bytes)?;
    if version.version != 1 || !same_path(Path::new(&version.manifest_path), path) {
        return Err("只接受当前本机 U 首版本清单；不能猜测迁移或新版本语义".into());
    }
    let prefix = manifest.source.name.strip_suffix(".version.json").ok_or("请选择 U 生成的 .version.json")?;
    if !prefix.starts_with(&format!("tool-{}-v1-", version.tool_id)) { return Err("清单文件名与工具身份不一致".into()); }
    let parent = path.parent().ok_or("首版本清单缺少目录")?;
    if version.artifacts.len() < 8 || version.artifacts.len() > MAX_FILES * 2 + 6 { return Err("清单资产数量无效".into()); }
    let mut names = HashSet::new();
    for artifact in &version.artifacts {
        let name = child(&artifact.path, parent)?;
        if !name.starts_with(&format!("{prefix}.")) || !names.insert(name) { return Err("资产前缀不符或重复".into()); }
        let suffix = child(&artifact.path, parent)?.strip_prefix(&format!("{prefix}.")).ok_or("资产名称无效")?.to_string();
        let fixed = ["contract.json", "verification.json", "training.csv", "holdout.csv", "expected.csv", "holdout-expected.csv"];
        let numbered = (1..=MAX_FILES).any(|index| suffix == format!("input-{index}.csv") || suffix == format!("holdout-{index}.csv"));
        if !fixed.contains(&suffix.as_str()) && !numbered { return Err("清单包含不支持的资产，读取前拒绝".into()); }
    }
    let mut assets = BTreeMap::new();
    let mut total = 0_usize;
    for artifact in &version.artifacts {
        check()?;
        let name = child(&artifact.path, parent)?;
        let suffix = name.strip_prefix(&format!("{prefix}.")).ok_or("资产名称无效")?.to_string();
        let limit = if suffix.ends_with(".json") { JSON_BYTES } else { MAX_OUTPUT_BYTES };
        let loaded = files::load(Path::new(&artifact.path), limit)?;
        total += loaded.bytes.len();
        if total > 24 * 1024 * 1024 || artifact.bytes != loaded.source.bytes || artifact.sha256 != loaded.source.sha256 {
            return Err("资产超限、缺失或散列变化，首版本不可用".into());
        }
        assets.insert(suffix, loaded);
    }
    let frozen: Frozen = parse(data(&assets, "contract.json")?)?;
    if expected_suffixes(&frozen)? != assets.keys().cloned().collect() || frozen.contract.tool_id != version.tool_id
        || hash(&json_bytes(&frozen)?) != version.candidate_id || !same_path(Path::new(&frozen.destination.path), parent) {
        return Err("合同、工具或资产清单身份不一致".into());
    }
    let root = files::output_root(&frozen.destination)?;
    verify(&version, &frozen, &assets, check)?;
    check()?;
    Ok(Validated { frozen, manifest, root, version, _assets: assets })
}

fn verify(version: &Activation, frozen: &Frozen, assets: &BTreeMap<String, files::Loaded>,
    check: &dyn Fn() -> Result<(), String>) -> Result<(), String> {
    let receipt: Trial = parse(data(assets, "verification.json")?)?;
    let mut results = Vec::new();
    for (role, sources, expected, output) in [
        ("input", &frozen.inputs, &frozen.expected, "training.csv"),
        ("holdout", &frozen.holdout, &frozen.holdout_expected, "holdout.csv"),
    ] {
        let mut inputs = Vec::new();
        for (index, source) in sources.iter().enumerate() {
            let bytes = data(assets, &format!("{role}-{}.csv", index + 1))?;
            if hash(bytes) != source.sha256 || bytes.len() != source.bytes { return Err("保存样本与冻结来源不一致".into()); }
            inputs.push(bytes.to_vec());
        }
        let expected_key = if role == "input" { "expected.csv" } else { "holdout-expected.csv" };
        let desired = data(assets, expected_key)?;
        if hash(desired) != expected.sha256 || desired.len() != expected.bytes { return Err("保存预期与冻结来源不一致".into()); }
        let execution = engine::execute(&frozen.contract, &inputs, check)?;
        let report = engine::verify(&frozen.contract, &execution, desired)?;
        if !report.passed || execution.output.as_deref() != Some(data(assets, output)?) {
            return Err("首版本样本独立重验失败；不会修改预期或自动请求模型修复".into());
        }
        results.push(report);
    }
    let verification_id = hash(&json_bytes(&(&version.candidate_id, &results[0], &results[1]))?);
    if !receipt.passed || receipt.candidate_id != version.candidate_id || receipt.verification_id != verification_id
        || version.verification_id != verification_id || receipt.training != results[0] || receipt.holdout != results[1] {
        return Err("首版本验证回执与独立重验身份不符".into());
    }
    Ok(())
}

impl Validated {
    pub fn registration(&self) -> Registration {
        Registration { id: self.manifest.source.sha256.clone(), manifest: self.manifest.source.clone(),
            root: self.root.destination.clone(), tool_id: self.frozen.contract.tool_id.clone(), version: 1,
            candidate_id: self.version.candidate_id.clone(), verification_id: self.version.verification_id.clone(),
            contract: self.frozen.contract.clone(), registered_at: now() }
    }
}
pub enum Registered { Initial(Validated), Maintained(super::maintenance::bundle::Validated), Imported(super::portable::native::Validated) }
impl Registered {
    pub fn cases(&self) -> Result<Vec<super::maintenance::types::Case>, String> {
        match self { Self::Initial(loaded) => loaded.cases(), Self::Maintained(loaded) => Ok(loaded.inherited_cases()), Self::Imported(loaded) => loaded.cases() }
    }
}
impl Validated {
    fn cases(&self) -> Result<Vec<super::maintenance::types::Case>, String> {
        use super::maintenance::types::*;
        let mut cases = Vec::new();
        for (id, label, role, key, count, expected) in [
            ("initial-training", "首版制作样本", CaseRole::Protected, "input", self.frozen.inputs.len(), "expected.csv"),
            ("initial-holdout", "首版独立保留样本", CaseRole::Holdout, "holdout", self.frozen.holdout.len(), "holdout-expected.csv"),
        ] {
            let inputs = (1..=count).map(|index| self._assets.get(&format!("{key}-{index}.csv")).map(|loaded| loaded.source.clone())
                .ok_or_else(|| "缺少已验证的首版样本副本".to_string())).collect::<Result<Vec<_>, _>>()?;
            let source = self._assets.get(expected).ok_or("缺少已验证的独立期望副本")?.source.clone();
            cases.push(Case { id: id.into(), label: label.into(), role, inherited: true, origin_version: self.manifest.source.sha256.clone(),
                inputs, expected: Expectation::Output { source }, revisions: vec![], privacy: Privacy::ApprovedLocal });
        }
        Ok(cases)
    }
}
pub fn registered(entry: &Registration, check: &dyn Fn() -> Result<(), String>) -> Result<Registered, String> {
    entry.validate()?;
    if entry.manifest.name.ends_with(".imported.json") { return super::portable::native::registered(entry, check).map(Registered::Imported); }
    if entry.version > 1 { return super::maintenance::bundle::registered(entry, check).map(Registered::Maintained); }
    let loaded = load(Path::new(&entry.manifest.path), check)?;
    let current = loaded.registration();
    if current.manifest != entry.manifest || current.root != entry.root || current.candidate_id != entry.candidate_id
        || current.verification_id != entry.verification_id || current.contract != entry.contract {
        return Err("已登记首版本身份变化；不能沿用旧确认".into());
    }
    Ok(Registered::Initial(loaded))
}
