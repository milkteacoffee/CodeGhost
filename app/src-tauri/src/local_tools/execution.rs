use super::contract::*;
use super::engine::{self, Verification};
use super::files::{self, Artifact, Writer};
use super::session::{self, Data, Operation, Sources};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const MAX_TRIALS: usize = 5;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trial {
    pub candidate_id: String, pub verification_id: String, pub training: Verification,
    pub holdout: Verification, pub passed: bool, pub artifacts: Vec<Artifact>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Activation {
    pub tool_id: String, pub version: u32, pub candidate_id: String, pub verification_id: String,
    pub manifest_path: String, pub artifacts: Vec<Artifact>,
}

struct Evaluation { trial: Trial, training_output: Option<Vec<u8>>, holdout_output: Option<Vec<u8>> }

fn evaluate(frozen: &Frozen, sources: &Sources, operation: &Operation) -> Result<Evaluation, String> {
    operation.check()?;
    let inputs: Vec<_> = sources.inputs.iter().map(|item| item.bytes.clone()).collect();
    let training = engine::execute(&frozen.contract, &inputs, &|| operation.check())?;
    let holdout_inputs: Vec<_> = sources.holdout.iter().map(|item| item.bytes.clone()).collect();
    let holdout = engine::execute(&frozen.contract, &holdout_inputs, &|| operation.check())?;
    let training_report = engine::verify(&frozen.contract, &training, &sources.expected.bytes)?;
    let holdout_report = engine::verify(&frozen.contract, &holdout, &sources.holdout_expected.bytes)?;
    let candidate_id = hash(&json_bytes(frozen)?);
    let verification_id = hash(&json_bytes(&(&candidate_id, &training_report, &holdout_report))?);
    operation.check()?;
    Ok(Evaluation { trial: Trial { candidate_id, verification_id,
        passed: training_report.passed && holdout_report.passed, training: training_report,
        holdout: holdout_report, artifacts: Vec::new() },
        training_output: training.output, holdout_output: holdout.output })
}

fn current(data: &Data, candidate_id: &str) -> Result<Frozen, String> {
    let frozen = data.frozen.clone().ok_or("请先确认冻结当前合同；草稿不能执行")?;
    if hash(&json_bytes(&frozen)?) != candidate_id { return Err("候选已变化，不能沿用旧验证".into()); }
    let rechecked = session::freeze(data, frozen.contract.clone())?;
    if frozen != rechecked { return Err("合同、样本或目录身份已变化；请重新冻结验证".into()); }
    Ok(frozen)
}

pub fn trial(data: &mut Data, candidate_id: &str, operation: &mut Operation) -> Result<Trial, String> {
    data.trial = None;
    if data.trials >= MAX_TRIALS { return Err("本轮已试运行 5 次；请关闭后选择新的空目录，避免无限产生成果".into()); }
    data.trials += 1;
    let frozen = current(data, candidate_id)?;
    let sources = session::load_selection(&data.selection)?;
    let evaluation = evaluate(&frozen, &sources, operation)?;
    let root = files::output_root(&frozen.destination)?;
    let prefix = format!("trial-{}", session::new_id());
    let mut writer = Writer::new(&root);
    write_evaluation(&mut writer, &prefix, &evaluation, operation)?;
    writer.write(&format!("{prefix}.contract.json"), &json_bytes(&frozen)?)?;
    writer.write(&format!("{prefix}.verification.json"), &json_bytes(&evaluation.trial)?)?;
    operation.finish()?;
    let mut trial = evaluation.trial;
    trial.artifacts = writer.commit();
    data.trial = Some(trial.clone());
    Ok(trial)
}

fn write_evaluation(writer: &mut Writer<'_>, prefix: &str, result: &Evaluation, operation: &Operation) -> Result<(), String> {
    for (suffix, output) in [("training.csv", &result.training_output), ("holdout.csv", &result.holdout_output)] {
        operation.check()?;
        if let Some(bytes) = output { writer.write(&format!("{prefix}.{suffix}"), bytes)?; }
    }
    Ok(())
}

pub fn activate(data: &mut Data, request: (&str, &str), operation: &mut Operation) -> Result<Activation, String> {
    let sealed = data.trial.take().ok_or("请先试运行并完成独立样本验证")?;
    if !sealed.passed || sealed.candidate_id != request.0 || sealed.verification_id != request.1 {
        return Err("当前候选未通过验证，不能激活".into());
    }
    let frozen = current(data, request.0)?;
    let sources = session::load_selection(&data.selection)?;
    let root = files::output_root(&frozen.destination)?;
    let _artifact_pins = verify_artifacts(&sealed.artifacts)?;
    let evaluation = evaluate(&frozen, &sources, operation)?;
    if evaluation.trial.verification_id != sealed.verification_id || !evaluation.trial.passed {
        return Err("独立重验与已确认结果不一致，未激活".into());
    }
    let prefix = format!("tool-{}-v1-{}", frozen.contract.tool_id, session::new_id());
    let mut writer = Writer::new(&root);
    writer.write(&format!("{prefix}.contract.json"), &json_bytes(&frozen)?)?;
    write_evaluation(&mut writer, &prefix, &evaluation, operation)?;
    write_samples(&mut writer, &prefix, &sources, operation)?;
    writer.write(&format!("{prefix}.verification.json"), &json_bytes(&sealed)?)?;
    let manifest_name = format!("{prefix}.version.json");
    let mut activation = Activation { tool_id: frozen.contract.tool_id.clone(), version: 1,
        candidate_id: sealed.candidate_id, verification_id: sealed.verification_id,
        manifest_path: Path::new(&root.destination.path).join(&manifest_name).to_string_lossy().into(),
        artifacts: writer.artifacts.clone() };
    let manifest = json_bytes(&activation)?;
    activation.artifacts = operation.commit(|| {
        writer.write(&manifest_name, &manifest)?;
        Ok(writer.commit())
    })?;
    data.activated = Some(activation.clone());
    Ok(activation)
}

fn write_samples(writer: &mut Writer<'_>, prefix: &str, sources: &Sources, operation: &Operation) -> Result<(), String> {
    for (role, files) in [("input", &sources.inputs), ("holdout", &sources.holdout)] {
        for (index, loaded) in files.iter().enumerate() {
            operation.check()?;
            writer.write(&format!("{prefix}.{role}-{}.csv", index + 1), &loaded.bytes)?;
        }
    }
    operation.check()?;
    writer.write(&format!("{prefix}.expected.csv"), &sources.expected.bytes)?;
    writer.write(&format!("{prefix}.holdout-expected.csv"), &sources.holdout_expected.bytes)?;
    Ok(())
}

fn verify_artifacts(artifacts: &[Artifact]) -> Result<Vec<files::Loaded>, String> {
    artifacts.iter().map(|artifact| {
        let loaded = files::load(Path::new(&artifact.path), MAX_OUTPUT_BYTES)?;
        if loaded.source.sha256 != artifact.sha256 || loaded.source.bytes != artifact.bytes {
            return Err("试运行成果已被修改，请重新试运行；不能激活被篡改候选".into());
        }
        Ok(loaded)
    }).collect()
}
