use super::{candidate, types::*};
use crate::local_tools::{contract::*, csv, engine, files};
use std::collections::BTreeMap;

pub struct LoadedCases { pub files: BTreeMap<String, files::Loaded> }
impl LoadedCases {
    pub fn load(cases: &[Case], check: &dyn Fn() -> Result<(), String>) -> Result<Self, String> {
        candidate::validate_cases(cases)?;
        let mut loaded = Self { files: BTreeMap::new() };
        for case in cases { for source in candidate::sources(case) {
            check()?;
            let file = files::reload(source)?;
            if let Some(previous) = loaded.files.get(&source.path) {
                if previous.source != *source { return Err("同路径出现冲突的来源身份".into()); }
            }
            loaded.files.insert(source.path.clone(), file);
        } }
        Ok(loaded)
    }
    pub fn bytes(&self, source: &Source) -> Result<&[u8], String> {
        self.files.get(&source.path).filter(|loaded| loaded.source == *source).map(|loaded| loaded.bytes.as_slice())
            .ok_or("样本与独立期望身份不符".into())
    }
}
fn diagnostic(contract: &Contract, inputs: &[Vec<u8>]) -> Category {
    let headers: Vec<_> = contract.fields.iter().map(|field| field.name.clone()).collect();
    for input in inputs {
        match csv::parse(input, contract.delimiter) {
            Err(_) => return Category::FormatError,
            Ok(rows) if rows[0] != headers => return Category::InputStructure,
            _ => {}
        }
    }
    Category::BusinessRule
}
fn assess(contract: &Contract, case: &Case, loaded: &LoadedCases, check: &dyn Fn() -> Result<(), String>)
    -> Result<(bool, Option<String>, Option<engine::Verification>, Option<Vec<u8>>, Category), String> {
    let inputs = case.inputs.iter().map(|source| loaded.bytes(source).map(Vec::from)).collect::<Result<Vec<_>, _>>()?;
    let category = diagnostic(contract, &inputs);
    let result = engine::execute(contract, &inputs, check);
    check()?;
    match result {
        Err(error) => Ok((case.expected == Expectation::Reject, Some(error), None, None, category)),
        Ok(execution) if execution.output.is_none() => {
            let issues = serde_json::to_string(&execution.counts.issues).map_err(|_| "异常证据序列化失败")?;
            Ok((case.expected == Expectation::Reject, Some(format!("整批拒绝：{issues}")), None, None, category))
        }
        Ok(execution) => {
            let output = execution.output.clone();
            match &case.expected {
                Expectation::Reject => Ok((false, Some("用户预期整批拒绝，但候选接受了输入".into()), None, output, Category::BusinessRule)),
                Expectation::Output { source } => {
                    match engine::verify(contract, &execution, loaded.bytes(source)?) {
                        Ok(verification) => Ok((verification.passed, None, Some(verification), output, Category::BusinessRule)),
                        Err(error) => Ok((false, Some(format!("独立期望无效：{error}")), None, output, Category::FormatError)),
                    }
                }
            }
        }
    }
}
pub fn run(candidate: &Candidate, cases: &[Case], loaded: &LoadedCases, check: &dyn Fn() -> Result<(), String>)
    -> Result<(Regression, Vec<Option<Vec<u8>>>), String> {
    check()?; candidate::validate_cases(cases)?;
    let mut reports = Vec::new(); let mut outputs = Vec::new();
    for case in cases {
        check()?;
        let (passed, error, verification, output, diagnostic) = assess(&candidate.contract, case, loaded, check)?;
        let (baseline_passed, _, _, _, _) = assess(&candidate.baseline_contract, case, loaded, check)?;
        reports.push(CaseReport { id: case.id.clone(), label: case.label.clone(), role: case.role, passed, diagnostic,
            error, verification, baseline_passed, output_sha256: output.as_ref().map(|bytes| hash(bytes)) });
        outputs.push(output);
    }
    let uncovered = vec!["仅覆盖所列 CSV 样本和已声明的规则；未证明任意新业务输入正确。".into(),
        "未验证外部系统写入、真实 Provider、跨机或长期维护效率；回退不会删除已导出的文件。".into()];
    let mut regression = Regression { candidate_id: candidate.id.clone(), verification_id: String::new(),
        passed: reports.iter().all(|case| case.passed), cases: reports, uncovered };
    regression.verification_id = identity(&regression)?;
    check()?; Ok((regression, outputs))
}
pub fn identity(regression: &Regression) -> Result<String, String> {
    let mut copy = regression.clone(); copy.verification_id.clear(); Ok(hash(&json_bytes(&copy)?))
}
pub fn diagnose(data: &Data, check: &dyn Fn() -> Result<(), String>) -> Result<Vec<Diagnosis>, String> {
    let mut diagnoses = Vec::new();
    for case in &data.cases {
        check()?;
        let result = LoadedCases::load(std::slice::from_ref(case), check).and_then(|loaded| assess(&data.baseline.contract, case, &loaded, check));
        check()?;
        diagnoses.push(match result {
            Ok((matches_expected, error, verification, _, category)) => Diagnosis { case_id: case.id.clone(), category, matches_expected,
                evidence: error.unwrap_or_else(|| verification.map_or("旧规则未提供输出证据".into(), |report| format!("旧规则与独立预期差异 {} 个单元格；处理 {} 条；异常 {} 条", report.difference_count, report.counts.processed, report.counts.rejected))) },
            Err(error) => Diagnosis { case_id: case.id.clone(), category: Category::ExecutionFault, evidence: error, matches_expected: false },
        });
    }
    Ok(diagnoses)
}
