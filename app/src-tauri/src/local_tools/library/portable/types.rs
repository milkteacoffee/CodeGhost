use super::super::maintenance::types::CaseRole;
use crate::local_tools::{contract::{Contract, Destination, Source}, files::Artifact};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const MAX_PACKAGE: usize = 32 * 1024 * 1024;
pub const MAX_MANIFEST: usize = 1024 * 1024;
fn required_nullable<'de, Value: Deserialize<'de>, Input: serde::Deserializer<'de>>(input: Input) -> Result<Option<Value>, Input::Error> {
    Option::<Value>::deserialize(input)
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlobRef { pub sha256: String, pub bytes: usize }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Blob { pub name: String, pub sha256: String, pub bytes: usize, #[serde(deserialize_with = "required_nullable")] pub content: Option<String> }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Expected { Output { blob: BlobRef }, Reject }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Revision { pub previous: Expected, pub reason: String, pub at: u64 }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Case {
    pub id: String, pub label: String, pub role: CaseRole, pub origin_version: String,
    pub inputs: Vec<BlobRef>, pub expected: Expected, pub revisions: Vec<Revision>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lineage { pub source_id: String, #[serde(deserialize_with = "required_nullable")] pub parent_id: Option<String>, pub version: u32, pub payload_included: bool }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Package {
    pub schema_version: u32, pub format: String, pub engine: String, pub runtime: String, pub license: String,
    pub source_id: String, pub version: u32, pub high_watermark: u32, pub contract: Contract,
    pub lineage: Vec<Lineage>, pub cases: Vec<Case>, pub blobs: Vec<Blob>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Proof { pub case_id: String, pub passed: bool, pub rejected: bool, pub output_sha256: Option<String>, pub difference_count: usize }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32, pub kind: String, pub package_sha256: String, pub package: Package,
    pub local_contract: Contract, pub sources: BTreeMap<String, Source>, pub proofs: Vec<Proof>,
    pub candidate_id: String, pub verification_id: String, pub destination: Destination,
    pub manifest_path: String, pub artifacts: Vec<Artifact>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub id: String, pub package: Package, pub canonical_json: String, pub missing: Vec<BlobRef>,
    pub conflicts: Vec<String>, pub warning: String,
}
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub mode: String, pub review: Option<Review>, pub destination: Option<Destination>,
    pub local_contract: Option<Contract>,
    pub proofs: Vec<Proof>, pub verification_id: Option<String>, pub artifacts: Vec<Artifact>,
    pub notice: Option<String>, pub completed: bool,
}
