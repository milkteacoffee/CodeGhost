use serde::{Deserialize, Serialize};

pub const MAX_BATCH: usize = 100;
pub const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_FILES: usize = 20;
pub const RETENTION_DAYS: u64 = 14;
pub const FILE_HEADER: &str = "{\"format\":\"codeghost.execution.v1\"}\n";

#[cfg(test)]
mod context_budget_tests {
    use super::*;

    #[test]
    fn context_counts_round_trip_without_content_fields() {
        let mut event = LogEvent::new(Category::Model, Phase::Failure, "request");
        event.estimated_input_tokens = Some(810_312);
        event.calibrated_input_tokens = Some(810_312);
        event.context_window_tokens = Some(1_000_000);
        event.recovery_input_tokens = Some(648_249);
        event.input_tokens = Some(0);
        let wire = serde_json::to_value(event.sanitized()).unwrap();
        assert_eq!(wire["estimatedInputTokens"], 810_312);
        assert_eq!(wire["calibratedInputTokens"], 810_312);
        assert_eq!(wire["contextWindowTokens"], 1_000_000);
        assert_eq!(wire["recoveryInputTokens"], 648_249);
        assert_eq!(wire["inputTokens"], 0);
        let restored: LogEvent = serde_json::from_value(wire).unwrap();
        assert_eq!(restored.estimated_input_tokens, Some(810_312));
    }

    #[test]
    fn context_counts_reject_invalid_bounds_and_keep_old_events_compatible() {
        let mut event = LogEvent::new(Category::Model, Phase::Start, "request");
        event.estimated_input_tokens = Some(1_000_000_001);
        event.calibrated_input_tokens = Some(1_000_000_001);
        event.context_window_tokens = Some(0);
        event.recovery_input_tokens = Some(0);
        event.input_tokens = Some(1_000_000_001);
        let event = event.sanitized();
        assert!(event.estimated_input_tokens.is_none());
        assert!(event.calibrated_input_tokens.is_none());
        assert!(event.context_window_tokens.is_none());
        assert!(event.recovery_input_tokens.is_none());
        assert!(event.input_tokens.is_none());
        let old: LogEvent = serde_json::from_str(r#"{"category":"model","phase":"start","operation":"request"}"#).unwrap();
        assert!(old.estimated_input_tokens.is_none());
        assert!(serde_json::from_str::<LogEvent>(r#"{"category":"model","phase":"start","operation":"request","requestBody":"private"}"#).is_err());
    }
}
pub const OPERATIONS: &[&str] = &[
    "startup", "ready", "shutdown", "configure", "export", "panic", "uncaught",
    "unhandled_rejection", "error_boundary", "boot_failure", "request", "model_call", "history_replay", "task", "generate", "dropped", "other",
    "storage_sessions", "storage_budget", "storage_ledger", "storage_reservations", "storage_providers", "storage_other",
    "batch_replace", "call_hierarchy", "command_exists", "create_dir", "delete_file", "detect_toolchains",
    "discover_project_checks", "dispatch_subagents", "exec_command", "find_references", "generate_asset_batch",
    "generate_audio", "generate_image", "generate_video", "get_cwd", "get_runtime_environment", "git_commit",
    "git_diff", "git_discard_file", "git_init", "git_list_branches", "git_list_commits", "git_list_files", "git_push", "git_clone", "git_pull",
    "git_stage_file", "git_status", "language_definition", "language_references", "list_dir", "list_project_files", "list_generation_endpoints",
    "list_skills", "mcp_call_tool", "mcp_get_prompt", "mcp_list_prompts", "mcp_list_resources", "mcp_list_tools", "mcp_search_tools",
    "mcp_read_resource", "process_status", "process_write_stdin", "project_overview", "read_file", "read_files", "read_knowledge",
    "read_skill", "read_skill_resource", "read_tool_output", "rename_symbol", "replace_text", "resize_process",
    "review_changes", "search_code", "search_content", "search_files", "search_knowledge", "search_symbols",
    "start_process", "stop_process", "web_fetch", "web_search", "write_binary_file", "write_file", "write_knowledge",
];
const PROTOCOLS: &[&str] = &[
    "openai", "anthropic", "responses", "openai-images", "openai-speech", "openai-transcription", "gemini-image",
    "gemini-content-image", "openrouter-image", "qwen-wanx", "qwen-speech", "qwen-video", "volc-visual", "custom", "other",
];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Category { App, Task, Tool, Model, Generation, Runtime }

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Phase { Start, Success, Failure, Cancelled, Info }

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Authentication, Quota, RateLimit, ModelMissing, Network, Tls, Timeout, Request, Stream,
    RequestContext, RequestOutput, RequestReasoning, RequestTools, RequestParameter, RequestContent,
    Configuration, Permission, NotFound, NotFile, Conflict, Cancelled, Runtime, Storage, Budget, Unknown,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogEvent {
    pub category: Category,
    pub phase: Phase,
    pub operation: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_trace_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_ref: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_ref: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_ref: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<ErrorCode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_hit: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_budget_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_items: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calibrated_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
}

impl LogEvent {
    pub fn new(category: Category, phase: Phase, operation: &str) -> Self {
        Self { category, phase, operation: operation.into(), client_id: None, trace_id: None, parent_trace_id: None, provider_ref: None, model_ref: None,
            session_ref: None, protocol: None, duration_ms: None, http_status: None, error_code: None, cache_hit: None,
            count: None, max_output_tokens: None, thinking_budget_tokens: None, reasoning_effort: None,
            reasoning_enabled: None, replay_items: None, estimated_input_tokens: None, calibrated_input_tokens: None,
            context_window_tokens: None, recovery_input_tokens: None, input_tokens: None }
    }

    pub fn sanitized(mut self) -> Self {
        if !OPERATIONS.contains(&self.operation.as_str()) { self.operation = "other".into(); }
        if self.protocol.as_deref().is_some_and(|value| !PROTOCOLS.contains(&value)) { self.protocol = Some("other".into()); }
        self.trace_id = self.trace_id.filter(|value| *value <= 9_007_199_254_740_991);
        self.client_id = self.client_id.filter(|value| *value <= 9_007_199_254_740_991);
        self.parent_trace_id = self.parent_trace_id.filter(|value| *value <= 9_007_199_254_740_991);
        self.duration_ms = self.duration_ms.map(|value| value.min(86_400_000));
        self.http_status = self.http_status.filter(|value| (100..=599).contains(value));
        self.provider_ref = self.provider_ref.filter(|value| (1..=100_000).contains(value));
        self.model_ref = self.model_ref.filter(|value| (1..=100_000).contains(value));
        self.session_ref = self.session_ref.filter(|value| (1..=100_000).contains(value));
        self.max_output_tokens = self.max_output_tokens.filter(|value| (1..=1_000_000).contains(value));
        self.thinking_budget_tokens = self.thinking_budget_tokens.filter(|value| (1..=1_000_000).contains(value));
        self.reasoning_effort = self.reasoning_effort.filter(|value|
            ["none", "low", "medium", "high", "xhigh", "max"].contains(&value.as_str()));
        self.replay_items = self.replay_items.filter(|value| *value <= 100_000);
        self.estimated_input_tokens = self.estimated_input_tokens.filter(|value| *value <= 1_000_000_000);
        self.calibrated_input_tokens = self.calibrated_input_tokens.filter(|value| *value <= 1_000_000_000);
        self.context_window_tokens = self.context_window_tokens.filter(|value| (1..=1_000_000_000).contains(value));
        self.recovery_input_tokens = self.recovery_input_tokens.filter(|value| (1..=1_000_000_000).contains(value));
        self.input_tokens = self.input_tokens.filter(|value| *value <= 1_000_000_000);
        self
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Record {
    pub schema_version: u8,
    pub timestamp: u64,
    pub run_id: String,
    pub sequence: u64,
    pub event: LogEvent,
}

impl Record {
    pub fn sanitized(self) -> Option<Self> {
        if self.schema_version != 1 || self.run_id.len() > 64 || self.run_id.is_empty()
            || !self.run_id.bytes().all(|value| value.is_ascii_hexdigit() || value == b'-') { return None; }
        Some(Self { event: self.event.sanitized(), ..self })
    }
}
