use super::super::super::{contract::{Contract, Destination, Source}, engine::Verification, files::Artifact};
use super::super::types::Registration;
use serde::{Deserialize, Serialize};

pub const MAX_CASES: usize = 16;
pub const MAX_REVISIONS: usize = 5;
pub const MAX_VERSIONS: u32 = 99;
pub const MAX_ASSET_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_MANIFEST_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CaseRole { Protected, NewRule, HistoryError, Holdout }
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Privacy { ApprovedLocal, SanitizedByUser }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Expectation { Output { source: Source }, Reject }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExpectedRevision { pub previous: Expectation, pub reason: String, pub at: u64 }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Case {
    pub id: String, pub label: String, pub role: CaseRole, pub inherited: bool,
    pub origin_version: String, pub inputs: Vec<Source>, pub expected: Expectation,
    pub revisions: Vec<ExpectedRevision>, pub privacy: Privacy,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ChangeScope { Name, Delimiter, Fields, Output, Filters, UniqueKey, Expectations }
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Category { FormatError, InputStructure, BusinessRule, ExecutionFault }
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Compatibility { Preserve, ExplicitBreaking }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Intent {
    pub category: Category, pub notes: String, pub allowed: Vec<ChangeScope>, pub compatibility: Compatibility,
}
impl Default for Intent {
    fn default() -> Self { Self { category: Category::BusinessRule, notes: String::new(), allowed: vec![], compatibility: Compatibility::Preserve } }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleDiff { pub scope: ChangeScope, pub before: serde_json::Value, pub after: serde_json::Value }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Candidate {
    pub id: String, pub baseline_id: String, pub baseline_version: u32, pub catalog_revision: String,
    pub version: u32, pub contract: Contract, pub baseline_contract: Contract, pub intent: Intent, pub cases: Vec<Case>,
    pub destination: Destination, pub differences: Vec<RuleDiff>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaseReport {
    pub id: String, pub label: String, pub role: CaseRole, pub passed: bool, pub diagnostic: Category,
    pub error: Option<String>, pub verification: Option<Verification>, pub baseline_passed: bool,
    pub output_sha256: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnosis { pub case_id: String, pub category: Category, pub evidence: String, pub matches_expected: bool }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Regression {
    pub candidate_id: String, pub verification_id: String, pub passed: bool, pub cases: Vec<CaseReport>,
    pub uncovered: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32, pub kind: String, pub engine: String, pub tool_id: String, pub version: u32,
    pub baseline_id: String, pub candidate_id: String, pub verification_id: String,
    pub candidate: Candidate, pub cases: Vec<Case>, pub regression: Regression,
    pub manifest_path: String, pub destination: Destination, pub artifacts: Vec<Artifact>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionReview {
    pub id: String, pub baseline_id: String, pub target: Registration, pub catalog_revision: String,
    pub case_count: usize, pub warning: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeReview { pub id: String, pub target_id: String, pub catalog_revision: String, pub sources: Vec<Source>, pub warning: String }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub baseline: Registration, pub catalog_revision: String, pub versions: Vec<Registration>,
    pub contract: Contract, pub intent: Intent, pub cases: Vec<Case>, pub destination: Option<Destination>,
    pub candidate: Option<Candidate>, pub regression: Option<Regression>, pub review: Option<VersionReview>,
    pub activated: Option<Registration>, pub trials: usize,
    pub changes: Vec<super::super::catalog::VersionChange>, pub preview: Option<serde_json::Value>,
    pub purge_review: Option<PurgeReview>, pub notice: Option<String>,
    pub artifacts: Vec<Artifact>,
    pub diagnoses: Vec<Diagnosis>,
}
#[derive(Clone)]
pub struct Data {
    pub baseline: Registration, pub catalog_revision: String, pub contract: Contract, pub intent: Intent,
    pub cases: Vec<Case>, pub destination: Option<Destination>, pub candidate: Option<Candidate>,
    pub regression: Option<Regression>, pub review: Option<VersionReview>, pub activated: Option<Registration>,
    pub trials: usize,
    pub preview: Option<serde_json::Value>, pub purge_review: Option<PurgeReview>, pub notice: Option<String>,
    pub artifacts: Vec<Artifact>,
    pub baseline_cases: Vec<Case>,
    pub diagnoses: Vec<Diagnosis>,
}
impl Data {
    pub fn invalidate(&mut self) { self.candidate = None; self.regression = None; self.review = None; self.preview = None; self.purge_review = None; self.notice = None; self.diagnoses.clear(); }
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft { pub contract: Contract, pub intent: Intent }
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaseRequest {
    pub role: CaseRole, pub label: String, pub expect_reject: bool, pub privacy: Privacy, pub confirmed: bool,
}
