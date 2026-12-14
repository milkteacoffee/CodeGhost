use serde::Deserialize;
use serde_json::Value;

pub const MAX_EXPORT: usize = 4 * 1024 * 1024;
pub const NOTICE: &str = "仅本机 Y 接入后的记录，不补造旧运行；不含路径、文件内容、提示词或工具名称。标识与人工来源代号均为本次导出别名，不是不可重识别匿名化。自动成功不等于人工正确；无遥测，不自动上传。";
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Export {
    pub format: String, pub schema_version: u32, pub exported_at: u64, pub period: Period,
    pub scope: String, pub research_status: String, pub notice: String,
    pub journal: Journal, pub summary: Summary,
}
#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Period { pub from: u64, pub to: u64 }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Journal { pub schema_version: u32, pub events: Vec<Value> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Summary { pub period: Period, pub phases: Phases, pub total: Totals, pub per_correct_reuse: UnitCost }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Phases { pub creation: Totals, pub reuse: Totals, pub maintenance: Totals }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Totals {
    pub activities: u64, pub succeeded: u64, pub failed: u64, pub cancelled: u64, pub stopped: u64, pub running: u64,
    pub failures: u64, pub stop_requests: u64, pub rule_edits: u64, pub version_switches: u64,
    pub observed_ms: u64, pub unknown_durations: u64, pub human_minutes: f64, pub help_minutes: f64,
    pub unknown_human: u64, pub unknown_help: u64, pub correct: u64, pub incorrect: u64, pub unreviewed: u64,
    pub independent_correct_reuses: u64, pub model_requests: u64, pub unknown_attempts: u64,
    pub actual_cny: f64, pub estimated_cny: f64, pub unknown_components: u64, pub estimated_components: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnitCost { pub status: String, pub known_cny: Option<f64> }
impl Totals {
    fn validate(&self) -> bool {
        let values = [self.human_minutes, self.help_minutes, self.actual_cny, self.estimated_cny];
        let counters = [self.activities, self.succeeded, self.failed, self.cancelled, self.stopped, self.running,
            self.failures, self.stop_requests, self.rule_edits, self.version_switches, self.observed_ms,
            self.unknown_durations, self.unknown_human, self.unknown_help, self.correct, self.incorrect,
            self.unreviewed, self.independent_correct_reuses, self.model_requests, self.unknown_attempts,
            self.unknown_components, self.estimated_components];
        values.iter().all(|value| value.is_finite() && *value >= 0.0)
            && counters.iter().all(|value| *value <= 9_007_199_254_740_991)
            && self.succeeded + self.failed + self.cancelled + self.stopped + self.running == self.activities
            && self.correct + self.incorrect + self.unreviewed == self.activities
            && self.independent_correct_reuses <= self.succeeded.min(self.correct)
    }
}
const COMMON: &[&str] = &["id", "activityId", "at", "kind"];
fn fields(kind: &str) -> Option<&'static [&'static str]> {
    match kind {
        "start" => Some(&["toolId", "registrationId", "version", "phase", "sessionId"]),
        "finish" => Some(&["toolId", "registrationId", "version", "status", "durationMs", "sourceId"]),
        "close" => Some(&["durationMs"]),
        "action" => Some(&["action", "sourceId", "fromId", "toId"]),
        "modelAttempt" => Some(&[]),
        "request" => Some(&["attemptId", "requestId", "outcome", "durationMs", "inputTokens", "outputTokens", "estimatedCny", "usageSource"]),
        "annotation" => Some(&["supersedes", "correctness", "independence", "humanMinutes", "helpMinutes", "source", "actorCode", "referenceCode",
            "modelCny", "modelBasis", "otherCny", "otherBasis"]),
        _ => None,
    }
}
fn alias(value: &Value, prefix: &str) -> bool {
    value.is_null() || value.as_str().and_then(|text| text.strip_prefix(&format!("{prefix}-")))
        .is_some_and(|suffix| !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit()) && suffix.parse::<u32>().is_ok_and(|number| number > 0))
}
fn valid_field(key: &str, value: &Value) -> bool {
    let identity = match key {
        "id" | "supersedes" | "attemptId" => Some("event"), "activityId" => Some("activity"),
        "toolId" => Some("tool"), "registrationId" | "fromId" | "toId" => Some("registration"),
        "sessionId" => Some("session"), "sourceId" => Some("source"), "requestId" => Some("request"),
        "actorCode" => Some("actor"), "referenceCode" => Some("reference"), _ => None,
    };
    if let Some(prefix) = identity { return alias(value, prefix); }
    let choices: Option<&[&str]> = match key {
        "phase" => Some(&["creation", "reuse", "maintenance"]), "status" => Some(&["succeeded", "failed", "cancelled"]),
        "outcome" => Some(&["success", "failure", "cancelled"]), "usageSource" => Some(&["providerReported", "tokenEstimate", "unknown"]),
        "action" => Some(&["failure", "stopRequested", "ruleEdit", "versionSwitch"]), "correctness" => Some(&["unknown", "correct", "incorrect"]),
        "independence" => Some(&["unknown", "independent", "assisted", "takeover"]), "source" => Some(&["selfReport", "observerRecord"]),
        "modelBasis" | "otherBasis" => Some(&["unknown", "invoice", "estimate"]), _ => None,
    };
    if let Some(allowed) = choices { return value.as_str().is_some_and(|text| allowed.contains(&text)); }
    value.is_null() || value.as_f64().is_some_and(|number| number.is_finite() && number >= 0.0)
}
fn validate_event(event: &Value) -> Result<(), String> {
    let record = event.as_object().ok_or("度量事件不是对象")?;
    let kind = record.get("kind").and_then(Value::as_str).ok_or("度量事件类型缺失")?;
    let extra = fields(kind).ok_or("未知度量事件")?;
    if record.len() != COMMON.len() + extra.len() || COMMON.iter().chain(extra).any(|key| !record.contains_key(*key))
        || record.iter().any(|(key, value)| key != "kind" && !valid_field(key, value)) {
        return Err("导出事件含未脱敏标识、额外内容或无效字段".into());
    }
    Ok(())
}
pub fn validate(content: &str) -> Result<(), String> {
    if content.len() > MAX_EXPORT { return Err("度量导出超过 4 MiB".into()); }
    let data: Export = serde_json::from_str(content).map_err(|_| "度量导出结构或白名单字段无效")?;
    if data.format != "codeghost-local-tool-measurements" || data.schema_version != 1 || data.journal.schema_version != 1
        || data.scope != "local-instrumented-only" || data.research_status != "not_run" || data.period.to <= data.period.from
        || data.summary.period != data.period || data.exported_at == 0 || data.notice != NOTICE
        || data.notice.contains(['/', '\\', ':']) || data.journal.events.len() > 4000
        || !["noSuccess", "incomplete", "actual", "estimate"].contains(&data.summary.per_correct_reuse.status.as_str()) {
        return Err("度量版本、期间、研究状态或导出范围无效".into());
    }
    for event in &data.journal.events { validate_event(event)?; }
    if [&data.summary.phases.creation, &data.summary.phases.reuse, &data.summary.phases.maintenance, &data.summary.total]
        .iter().any(|total| !total.validate()) || data.summary.per_correct_reuse.known_cny.is_some_and(|cost| !cost.is_finite() || cost < 0.0)
        || (data.summary.per_correct_reuse.status == "noSuccess") != data.summary.per_correct_reuse.known_cny.is_none() {
        return Err("度量汇总数值或无成功结果口径无效".into());
    }
    Ok(())
}
