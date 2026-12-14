//! 官方CLI完整stdout的有界结构化计数，不保存原始行、消息、代码、登录信息或财务金额。
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const MAX_SAFE: u64 = 9_007_199_254_740_991;
const MAX_LINE: usize = 512 * 1024;
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_LINES: u64 = 100_000;
const MAX_SAMPLES: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    pub run_id: String, pub kind: String, pub project_digest: String, pub started_at: u64,
    pub samples: u64, pub input_tokens: u64, pub read_tokens: Option<u64>, pub write_tokens: Option<u64>, pub output_tokens: Option<u64>,
    pub invalid_events: u64, pub omitted_lines: u64, pub stream_limited: bool,
    pub stdout_complete: bool, pub exit_observed: bool, pub exit_code: Option<i32>,
}

impl Observation {
    pub fn partial(&self) -> bool { !self.stdout_complete || !self.exit_observed || self.exit_code != Some(0)
        || self.invalid_events > 0 || self.omitted_lines > 0 || self.stream_limited || self.samples == 0 }
    pub fn validate(&self) -> bool {
        let hash = |value: &str| value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase());
        self.run_id.len() == 32 && self.run_id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            && matches!(self.kind.as_str(), "codex" | "claude" | "gemini" | "qwen") && hash(&self.project_digest)
            && self.started_at > 0 && self.started_at <= MAX_SAFE && self.samples <= MAX_SAMPLES as u64
            && [Some(self.input_tokens), self.read_tokens, self.write_tokens, self.output_tokens].iter().all(|n| n.is_none_or(|n| n <= MAX_SAFE))
            && self.read_tokens.unwrap_or(0).checked_add(self.write_tokens.unwrap_or(0)).is_some_and(|sum| sum <= self.input_tokens)
            && self.invalid_events <= MAX_LINES && self.omitted_lines <= MAX_LINES && (self.exit_observed || self.exit_code.is_none())
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Sample { input: u64, read: Option<u64>, write: Option<u64>, output: Option<u64> }
fn number(value: &Value) -> Option<u64> { value.as_u64().filter(|n| *n <= MAX_SAFE) }
fn optional(value: &Value, key: &str) -> Result<Option<u64>, ()> {
    match value.get(key) { None => Ok(None), Some(value) => number(value).map(Some).ok_or(()) }
}
fn sample(kind: &str, event: &Value) -> Result<Option<Sample>, ()> {
    let terminal = if kind == "codex" { event["type"] == "turn.completed" } else { event["type"] == "result" };
    if !terminal { return Ok(None); }
    if kind == "gemini" && !matches!(event["status"].as_str(), Some("success" | "error")) { return Err(()); }
    if matches!(kind, "claude" | "qwen") && (!event["is_error"].is_boolean() || !event["session_id"].is_string()) { return Err(()); }
    let usage = &event[if kind == "gemini" { "stats" } else { "usage" }];
    let mut input = number(&usage["input_tokens"]).ok_or(())?;
    let read = optional(usage, match kind { "codex" => "cached_input_tokens", "gemini" => "cached", _ => "cache_read_input_tokens" })?;
    let write = optional(usage, if kind == "codex" { "cache_write_input_tokens" } else { "cache_creation_input_tokens" })?;
    let output = optional(usage, "output_tokens")?;
    let cache = read.unwrap_or(0).checked_add(write.unwrap_or(0)).filter(|n| *n <= MAX_SAFE).ok_or(())?;
    if kind == "claude" { input = input.checked_add(cache).filter(|n| *n <= MAX_SAFE).ok_or(())?; }
    if cache > input { return Err(()); }
    Ok(Some(Sample { input, read, write, output }))
}

pub struct Stream {
    pub observation: Observation,
    line: Vec<u8>, skipping_line: bool, bytes: u64, lines: u64, seen: HashMap<String, Sample>,
}
impl Stream {
    pub fn new(run_id: String, kind: String, project_digest: String, started_at: u64) -> Result<Self, String> {
        let observation = Observation { run_id, kind, project_digest, started_at, samples: 0, input_tokens: 0,
            read_tokens: None, write_tokens: None, output_tokens: None, invalid_events: 0, omitted_lines: 0, stream_limited: false,
            stdout_complete: false, exit_observed: false, exit_code: None };
        if !observation.validate() { return Err("CLI用量观察身份无效".into()); }
        Ok(Self { observation, line: Vec::new(), skipping_line: false, bytes: 0, lines: 0, seen: HashMap::new() })
    }
    pub fn push(&mut self, chunk: &[u8]) -> bool {
        let previous = self.observation.clone();
        self.bytes = self.bytes.saturating_add(chunk.len() as u64);
        if self.bytes > MAX_BYTES { self.observation.stream_limited = true; self.line.clear(); return self.observation != previous; }
        for &byte in chunk {
            if byte == b'\n' {
                if !self.skipping_line { self.consume(); } else { self.observation.omitted_lines = (self.observation.omitted_lines + 1).min(MAX_LINES); }
                self.line.clear(); self.skipping_line = false;
            } else if !self.skipping_line {
                if self.line.len() < MAX_LINE { self.line.push(byte); }
                else { self.line.clear(); self.skipping_line = true; self.observation.stream_limited = true; }
            }
        }
        self.observation != previous
    }
    pub fn eof(&mut self, clean: bool) {
        if self.skipping_line { self.observation.omitted_lines = (self.observation.omitted_lines + 1).min(MAX_LINES); }
        else if !self.line.is_empty() { self.consume(); }
        self.line.clear(); self.observation.stdout_complete = clean;
    }
    pub fn exited(&mut self, code: Option<i32>) { self.observation.exit_observed = true; self.observation.exit_code = code; }
    fn consume(&mut self) {
        self.lines += 1;
        if self.lines > MAX_LINES || self.observation.samples >= MAX_SAMPLES as u64 { self.observation.stream_limited = true; return; }
        let Ok(text) = std::str::from_utf8(&self.line) else { self.invalid(); return; };
        if !text.trim_start().starts_with('{') { return; }
        let Ok(event) = serde_json::from_str::<Value>(text) else { self.invalid(); return; };
        let sample = match sample(&self.observation.kind, &event) { Ok(Some(value)) => value, Ok(None) => return, Err(()) => { self.invalid(); return; } };
        if let Some(id) = event.get("uuid") {
            let Some(id) = id.as_str().filter(|id| !id.is_empty() && id.len() <= 128 && !id.chars().any(char::is_control)) else { self.invalid(); return; };
            if let Some(previous) = self.seen.get(id) { if previous != &sample { self.invalid(); } return; }
            self.seen.insert(id.into(), sample.clone());
        }
        let first = self.observation.samples == 0;
        let sum = |old: Option<u64>, current: Option<u64>| -> Result<Option<u64>, ()> {
            if first { return Ok(current); }
            match (old, current) { (Some(a), Some(b)) => a.checked_add(b).filter(|n| *n <= MAX_SAFE).map(Some).ok_or(()), _ => Ok(None) }
        };
        let added = (|| Ok::<_, ()>((self.observation.input_tokens.checked_add(sample.input).filter(|n| *n <= MAX_SAFE).ok_or(())?,
            sum(self.observation.read_tokens, sample.read)?, sum(self.observation.write_tokens, sample.write)?, sum(self.observation.output_tokens, sample.output)?)))();
        let Ok((input, read, write, output)) = added else { self.invalid(); return; };
        self.observation.samples += 1; self.observation.input_tokens = input; self.observation.read_tokens = read;
        self.observation.write_tokens = write; self.observation.output_tokens = output;
    }
    fn invalid(&mut self) { self.observation.invalid_events = (self.observation.invalid_events + 1).min(MAX_LINES); }
}

#[cfg(test)]
#[path = "external_usage_tests.rs"]
mod tests;
