use super::super::contract::{Contract, Destination, Source, ENGINE, MAX_FILES, MAX_ISSUES, MAX_ROWS};
use super::super::engine::Counts;
use super::super::files::Artifact;
use super::metrics::TreeSample;
use serde::{Deserialize, Serialize};

pub const MAX_TOOLS: usize = 50;
pub const MAX_RUNS: usize = 200;
pub const CATALOG_KEY: &str = "codeghost.local-tools.library.v1";
pub const MAX_CATALOG_BYTES: usize = 4 * 1024 * 1024;

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_millis() as u64
}
pub fn digest(value: &str) -> bool { value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Registration {
    pub id: String, pub manifest: Source, pub root: Destination, pub tool_id: String, pub version: u32,
    pub candidate_id: String, pub verification_id: String, pub contract: Contract, pub registered_at: u64,
}
impl Registration {
    pub fn validate(&self) -> Result<(), String> {
        self.contract.validate()?;
        if self.id != self.manifest.sha256 || !digest(&self.id) || !digest(&self.candidate_id)
            || !digest(&self.verification_id) || !(1..=99).contains(&self.version) || self.tool_id != self.contract.tool_id
            || self.manifest.path.len() > 4096 || self.root.path.len() > 4096 {
            return Err("登记身份、版本或合同无效".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus { Running, Succeeded, Failed, Cancelled, Interrupted }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cost {
    pub model_requests: u32, pub input_tokens: u32, pub output_tokens: u32, pub billing_basis: String,
}
impl Default for Cost {
    fn default() -> Self {
        Self { model_requests: 0, input_tokens: 0, output_tokens: 0,
            billing_basis: "pure-rules-no-provider-request".into() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunRecord {
    pub schema_version: u32, pub id: String, pub registration_id: String, pub tool_id: String,
    pub tool_name: String, pub version: u32, pub engine: String, pub candidate_id: String,
    pub verification_id: String, pub manifest: Source, pub inputs: Vec<Source>, pub destination: Destination,
    pub owner: String, pub status: RunStatus, pub started_at: u64, pub ended_at: Option<u64>,
    pub duration_ms: u64, pub counts: Option<Counts>, pub error: Option<String>, pub artifacts: Vec<Artifact>,
    pub output_sha256: Option<String>, pub cost: Cost, pub resources_before: TreeSample,
    pub resources_after: Option<TreeSample>,
}
impl RunRecord {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1 || !(1..=99).contains(&self.version) || self.engine != ENGINE || self.id.is_empty()
            || self.id.len() > 128 || self.inputs.is_empty() || self.inputs.len() > MAX_FILES
            || !digest(&self.registration_id) || self.registration_id != self.manifest.sha256
            || !digest(&self.candidate_id) || !digest(&self.verification_id) || self.artifacts.len() > 2
            || self.cost.model_requests != 0 || self.cost.input_tokens != 0 || self.cost.output_tokens != 0
            || self.cost.billing_basis != "pure-rules-no-provider-request" {
            return Err("运行记录版本、身份或费用口径无效".into());
        }
        if let Some(counts) = &self.counts {
            let accounted = counts.accepted.checked_add(counts.rejected).and_then(|count| count.checked_add(counts.skipped));
            if counts.processed > MAX_ROWS || Some(counts.processed) != accounted
                || counts.issues.len() > MAX_ISSUES || counts.issues_total < counts.issues.len() {
                return Err("运行条数或异常摘要无效".into());
            }
        }
        if self.status == RunStatus::Succeeded && (self.artifacts.len() != 2 || self.ended_at.is_none()
            || self.output_sha256.as_deref().is_none_or(|value| !digest(value))
            || self.counts.as_ref().is_none_or(|counts| counts.rejected != 0)) {
            return Err("成功记录缺少条数、时间或成果身份".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputCheck {
    pub name: String, pub headers: Vec<String>, pub missing: Vec<String>, pub unexpected: Vec<String>,
    pub order_matches: bool, pub error: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preflight {
    pub id: String, pub registration_id: String, pub passed: bool, pub checks: Vec<InputCheck>,
    pub counts: Option<Counts>, pub error: Option<String>, pub output_sha256: Option<String>,
    pub output_bytes: usize, pub duration_ms: u64,
}
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub registration_id: Option<String>, pub inputs: Vec<Source>, pub destination: Option<Destination>,
    pub preflight: Option<Preflight>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCard { pub registration: Registration, pub error: Option<String>, pub active: bool }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView { pub record: RunRecord, pub integrity: String, pub error: Option<String> }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quarantined { pub scope: String, pub key: String, pub error: String, pub count: usize }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryView {
    pub revision: String, pub tools: Vec<ToolCard>, pub runs: Vec<RunView>, pub quarantined: Vec<Quarantined>,
    pub error: Option<String>, pub max_tools: usize, pub max_runs: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cleanup { pub scope: String, pub key: String, pub revision: String, pub confirmed: bool }
