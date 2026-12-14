use super::{assets, catalog::Catalog, metrics, types::*};
use super::super::{contract::*, csv, engine, files, session::{self, Operation}};
use std::collections::HashSet;
use std::path::Path;
use std::time::Instant;

fn inputs(selection: &Selection) -> Result<Vec<files::Loaded>, String> {
    if selection.inputs.is_empty() || selection.inputs.len() > MAX_FILES { return Err("先选择 1～8 份新输入 CSV".into()); }
    let loaded = selection.inputs.iter().map(files::reload).collect::<Result<Vec<_>, _>>()?;
    let mut identities = HashSet::new();
    if loaded.iter().any(|item| !identities.insert(&item.source.identity)) { return Err("重复选择了同一个输入文件".into()); }
    if loaded.iter().map(|item| item.bytes.len()).sum::<usize>() > MAX_SOURCE_BYTES { return Err("本批输入合计超过 12 MiB".into()); }
    Ok(loaded)
}
fn destination(selection: &Selection) -> Result<files::OutputRoot, String> {
    let destination = selection.destination.as_ref().ok_or("先选择本批新的空成果目录")?;
    let root = files::output_root(destination)?;
    if files::select_output(Path::new(&destination.path))? != *destination { return Err("输出目录身份变化".into()); }
    Ok(root)
}
fn inspect_input(contract: &Contract, loaded: &files::Loaded) -> InputCheck {
    let expected: Vec<_> = contract.fields.iter().map(|field| field.name.clone()).collect();
    let parsed = csv::parse(&loaded.bytes, contract.delimiter);
    let (headers, error) = match parsed { Ok(rows) => (rows[0].clone(), None), Err(error) => (vec![], Some(error)) };
    let missing = expected.iter().filter(|name| !headers.contains(name)).cloned().collect();
    let unexpected = headers.iter().filter(|name| !expected.contains(name)).map(|name| name.chars().take(120).collect()).collect();
    InputCheck { name: loaded.source.name.clone(), order_matches: headers == expected, missing, unexpected, error,
        headers: headers.iter().map(|name| name.chars().take(120).collect()).collect() }
}
pub fn preflight(catalog: &Catalog<'_>, selection: &Selection, operation: &mut Operation) -> Result<Preflight, String> {
    let started = Instant::now();
    let id = selection.registration_id.as_deref().ok_or("先选择已登记工具")?;
    let entry = catalog.registration(id)?;
    let _asset_pins = assets::registered(&entry, &|| operation.check())?;
    let loaded = inputs(selection)?;
    let _root = destination(selection)?;
    let checks: Vec<_> = loaded.iter().map(|item| inspect_input(&entry.contract, item)).collect();
    let mut result = Preflight { id: String::new(), registration_id: id.into(), passed: false, checks,
        counts: None, error: None, output_sha256: None, output_bytes: 0, duration_ms: 0 };
    if result.checks.iter().any(|check| check.error.is_some() || !check.order_matches) {
        result.error = Some("输入格式、列名或顺序与固定合同不符；请修正输入或显式进入规则维护，未运行/未调用模型".into());
    } else {
        let bytes: Vec<_> = loaded.iter().map(|item| item.bytes.clone()).collect();
        match engine::execute(&entry.contract, &bytes, &|| operation.check()) {
            Ok(execution) => {
                result.counts = Some(execution.counts);
                if let Some(output) = execution.output {
                    result.output_bytes = output.len();
                    result.output_sha256 = Some(hash(&output));
                    result.passed = true;
                } else { result.error = Some("输入违反固定规则，整批停止；有效记录也未发布为成果".into()); }
            }
            Err(error) => result.error = Some(error),
        }
    }
    operation.finish()?;
    result.duration_ms = started.elapsed().as_millis() as u64;
    result.id = hash(&json_bytes(&(&entry.id, &selection.inputs, &selection.destination, &result))?);
    Ok(result)
}

pub struct RunRequest<'a> { pub preflight_id: &'a str, pub owner: &'a str }
pub fn execute(catalog: &Catalog<'_>, selection: &mut Selection, request: RunRequest<'_>,
    operation: &mut Operation) -> Result<RunView, String> {
    let started = Instant::now();
    let prepared = selection.preflight.take().ok_or("请先预检并确认当前批次")?;
    if !prepared.passed || prepared.id != request.preflight_id || selection.registration_id.as_deref() != Some(&prepared.registration_id) {
        return Err("当前预检未通过或确认身份已变化；不能运行".into());
    }
    let entry = catalog.registration(&prepared.registration_id)?;
    let mut record = RunRecord { schema_version: 1, id: session::new_id(), registration_id: entry.id.clone(),
        tool_id: entry.tool_id.clone(), tool_name: entry.contract.name.clone(), version: entry.version,
        engine: ENGINE.into(), candidate_id: entry.candidate_id.clone(), verification_id: entry.verification_id.clone(),
        manifest: entry.manifest.clone(), inputs: selection.inputs.clone(), destination: selection.destination.clone().ok_or("输出未授权")?,
        owner: request.owner.into(), status: RunStatus::Running, started_at: now(), ended_at: None, duration_ms: 0,
        counts: None, error: None, artifacts: vec![], output_sha256: None, cost: Cost::default(),
        resources_before: metrics::sample(), resources_after: None };
    catalog.append(&record)?;
    let outcome = publish(catalog, &entry, selection, &prepared, &mut record, operation, started);
    if let Err(error) = outcome {
        record.status = if operation.cancelled() { RunStatus::Cancelled } else { RunStatus::Failed };
        record.error = Some(error);
        record.ended_at = Some(now());
        record.duration_ms = started.elapsed().as_millis() as u64;
        record.resources_after = Some(metrics::sample());
        record.artifacts.clear();
        record.output_sha256 = None;
        if let Err(persist_error) = catalog.finish(&record) {
            return Err(format!("运行未确认成功，历史结算写入也失败：{persist_error}；请刷新，未完成记录与目录残留需要核对"));
        }
    }
    Ok(RunView { integrity: if record.status == RunStatus::Succeeded { "verified" } else { "notApplicable" }.into(), error: None, record })
}
fn publish(catalog: &Catalog<'_>, entry: &Registration, selection: &Selection, prepared: &Preflight,
    record: &mut RunRecord, operation: &mut Operation, started: Instant) -> Result<(), String> {
    operation.check()?;
    let _assets = assets::registered(entry, &|| operation.check())?;
    let loaded = inputs(selection)?;
    let root = destination(selection)?;
    let bytes: Vec<_> = loaded.iter().map(|item| item.bytes.clone()).collect();
    let execution = engine::execute(&entry.contract, &bytes, &|| operation.check())?;
    record.counts = Some(execution.counts.clone());
    let output = execution.output.ok_or("本批规则校验失败，未发布部分成果")?;
    if Some(hash(&output)) != prepared.output_sha256 || record.counts != prepared.counts {
        return Err("实际执行与已确认预检不一致，未发布成果".into());
    }
    let prefix = format!("run-{}", record.id);
    let mut writer = files::Writer::new(&root);
    writer.write(&format!("{prefix}.result.csv"), &output)?;
    writer.verify()?;
    operation.check()?;
    record.status = RunStatus::Succeeded;
    record.ended_at = Some(now());
    record.duration_ms = started.elapsed().as_millis() as u64;
    record.output_sha256 = Some(hash(&output));
    record.resources_after = Some(metrics::sample());
    record.artifacts = writer.artifacts.clone();
    let receipt = json_bytes(record)?;
    operation.commit(|| {
        writer.write(&format!("{prefix}.run.json"), &receipt)?;
        writer.verify()?;
        record.artifacts = writer.artifacts.clone();
        catalog.finish(record)?;
        writer.commit();
        Ok(())
    })
}

pub fn inspect(catalog: &Catalog<'_>, id: &str) -> Result<RunView, String> {
    let record = catalog.run(id)?;
    if record.status != RunStatus::Succeeded {
        return Ok(RunView { record, integrity: "notApplicable".into(), error: None });
    }
    let error = verify_result(&record).err();
    Ok(RunView { record, integrity: if error.is_some() { "invalid" } else { "verified" }.into(), error })
}
fn verify_result(record: &RunRecord) -> Result<(), String> {
    record.validate()?;
    let root = files::output_root(&record.destination)?;
    let mut pins = Vec::new();
    for (index, suffix) in ["result.csv", "run.json"].iter().enumerate() {
        let artifact = &record.artifacts[index];
        let expected = Path::new(&root.destination.path).join(format!("run-{}.{suffix}", record.id));
        if !assets::same_path(Path::new(&artifact.path), &expected) { return Err("运行成果路径与记录不符".into()); }
        let loaded = files::load(&expected, if index == 0 { MAX_OUTPUT_BYTES } else { 512 * 1024 })?;
        if artifact.sha256 != loaded.source.sha256 || artifact.bytes != loaded.source.bytes { return Err("历史成果缺失或散列变化，不能显示可用成功".into()); }
        pins.push(loaded);
    }
    let mut receipt = record.clone();
    receipt.artifacts.truncate(1);
    if pins[1].bytes != json_bytes(&receipt)? || record.output_sha256.as_ref() != Some(&pins[0].source.sha256) {
        return Err("运行回执或输出身份不匹配".into());
    }
    Ok(())
}
