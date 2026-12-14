use super::*;
use serde_json::json;
use std::io::{BufReader, Cursor};

#[test]
fn voice_frames_are_bounded_separately_from_agent_control_frames() {
    let directory = tempfile::tempdir().unwrap();
    let mut value = json!({"protocolVersion":1,"operation":"workspace","workspace":directory.path(),"payload":{
        "action":"voiceInput","command":"prepare","audio":{"kind":"audio","mime":"audio/wav","size":1_920_044,"content":"A".repeat(2_560_060)}
    }});
    let raw = value.to_string() + "\n";
    assert!(read_frame(&mut Cursor::new(&raw)).is_err());
    assert!(read_inspection_frame(&mut Cursor::new(&raw)).is_ok());
    assert!(IdeInspectionRequest::parse(&raw).is_ok());
    value["payload"]["action"] = json!("arbitrary");
    assert!(IdeInspectionRequest::parse(&value.to_string()).is_err());
    value["payload"]["action"] = json!("voiceInput"); value["payload"]["audio"]["size"] = json!(1_920_045);
    assert!(IdeInspectionRequest::parse(&value.to_string()).is_err());
    assert!(read_inspection_frame(&mut Cursor::new("x".repeat(3 * 1024 * 1024) + "\n")).is_err());
}

#[test]
fn sync_request_retains_workspace_and_protocol_boundaries() {
    let directory = tempfile::tempdir().unwrap();
    let mut value = json!({"protocolVersion":1,"operation":"sync","workspace":directory.path(),"payload":{"sessionId":"session-one"}});
    assert!(IdeInspectionRequest::parse(&value.to_string()).is_ok());
    value["sessionId"] = json!("session-one"); assert!(IdeInspectionRequest::parse(&value.to_string()).is_err());
    value.as_object_mut().unwrap().remove("sessionId");
    value["protocolVersion"] = json!(2); assert!(IdeInspectionRequest::parse(&value.to_string()).is_err());
}

#[test]
fn ide_attachments_require_explicit_existing_paths() {
    let directory = tempfile::tempdir().unwrap();
    let image = directory.path().join("image.png");
    std::fs::write(&image, [1u8, 2, 3]).unwrap();
    let mut value = request(directory.path());
    value["attachmentPaths"] = json!([image.to_string_lossy()]);
    assert_eq!(IdeRequest::parse(&value.to_string()).unwrap().attachment_paths.len(), 1);
    value["attachmentPaths"] = json!(vec![image.to_string_lossy(); 20]);
    assert_eq!(IdeRequest::parse(&value.to_string()).unwrap().attachment_paths.len(), 20);
    for paths in [json!(["clipboard://image.png"]), json!([directory.path().to_string_lossy()]),
        json!([directory.path().join("missing.png").to_string_lossy()]), json!(vec![image.to_string_lossy(); 21])] {
        value["attachmentPaths"] = paths;
        assert!(IdeRequest::parse(&value.to_string()).is_err());
    }
}

#[test]
fn reference_roots_are_optional_bounded_and_do_not_grant_write_permission() {
    let directory = tempfile::tempdir().unwrap();
    let mut value = request(directory.path());
    let legacy = IdeRequest::parse(&value.to_string()).unwrap();
    assert!(legacy.reference_roots.is_empty());
    assert!(serde_json::to_value(&legacy).unwrap().get("referenceRoots").is_none());
    let roots: Vec<String> = (0..17).map(|index| {
        let root = directory.path().join(format!("reference-{index}"));
        std::fs::create_dir(&root).unwrap();
        root.to_string_lossy().into_owned()
    }).collect();
    value["referenceRoots"] = json!(&roots[..16]);
    let parsed = IdeRequest::parse(&value.to_string()).unwrap();
    assert_eq!(parsed.reference_roots, roots[..16]);
    assert!(!parsed.allow_write);
    assert_eq!(parsed.workspace, directory.path().to_string_lossy());
    let file = directory.path().join("not-a-directory.txt");
    std::fs::write(&file, "fixture").unwrap();
    for invalid in [json!(&roots), json!(null), json!("relative"), json!([1]), json!([null]),
        json!(["relative/path"]), json!([file]), json!([directory.path().join("missing")]),
        json!(["x".repeat(4097)])] {
        value["referenceRoots"] = invalid.clone();
        assert!(IdeRequest::parse(&value.to_string()).is_err(), "accepted {invalid}");
    }
    value["referenceRoots"] = json!([]);
    assert!(IdeRequest::parse(&value.to_string()).unwrap().reference_roots.is_empty());
}

#[test]
fn configuration_payload_is_scoped_to_configuration_operation() {
    let directory = tempfile::tempdir().unwrap();
    let mut value = json!({"protocolVersion":1,"operation":"configuration","workspace":directory.path().to_string_lossy(),
        "payload":{"action":"read"}});
    assert!(IdeInspectionRequest::parse(&value.to_string()).is_ok());
    value["operation"] = json!("sessions");
    assert!(IdeInspectionRequest::parse(&value.to_string()).is_err());
    value["operation"] = json!("configuration"); value["sessionId"] = json!("session-one");
    assert!(IdeInspectionRequest::parse(&value.to_string()).is_err());
}

fn request(directory: &std::path::Path) -> serde_json::Value {
    json!({"type":"run","protocolVersion":1,"requestId":"fixture-one","prompt":"检查 /src 并解释中文",
        "workspace":directory.to_string_lossy(),"allowWrite":false})
}

#[test]
fn model_route_and_preview_require_explicit_matching_identity() {
    let directory = tempfile::tempdir().unwrap();
    let mut value = request(directory.path());
    value["providerId"] = json!("provider-a"); value["model"] = json!("same-model");
    value["routeRevision"] = json!("fixture-revision");
    let parsed = IdeRequest::parse(&value.to_string()).unwrap();
    assert_eq!(parsed.provider_id.as_deref(), Some("provider-a"));
    assert_eq!(parsed.model.as_deref(), Some("same-model"));
    value["providerId"] = json!("../escape"); assert!(IdeRequest::parse(&value.to_string()).is_err());
    value["providerId"] = serde_json::Value::Null; assert!(IdeRequest::parse(&value.to_string()).is_err());
    value["providerId"] = json!("provider-a");
    value["attachmentPreviews"] = json!({"unattached-path":"data:image/jpeg;base64,AQID"});
    assert!(IdeRequest::parse(&value.to_string()).is_err());
}

#[test]
fn accepts_project_request_without_enlarging_permissions() {
    let directory = tempfile::tempdir().unwrap();
    let parsed = IdeRequest::parse(&request(directory.path()).to_string()).unwrap();
    assert!(!parsed.allow_write);
    assert_eq!(parsed.prompt, "检查 /src 并解释中文");
    assert_eq!(parsed.request_id, "fixture-one");
}

#[test]
fn rejects_incompatible_or_ambiguous_requests() {
    let directory = tempfile::tempdir().unwrap();
    for (key, value) in [("type", json!("eval")), ("protocolVersion", json!(2)), ("requestId", json!("../bad")),
        ("prompt", json!("  ")), ("prompt", json!("文".repeat(50000))), ("workspace", json!("relative")),
        ("sessionId", json!("../session")), ("model", json!("")), ("agentProfileId", json!("../agent")), ("unexpected", json!("not allowed")),
        ("allowWrite", json!("true")), ("reasoning", json!("unsupported")), ("reasoning", json!(true))] {
        let mut value_request = request(directory.path());
        value_request[key] = value;
        assert!(IdeRequest::parse(&value_request.to_string()).is_err(), "{key}");
    }
}

#[test]
fn accepts_explicit_reasoning_without_changing_write_permissions() {
    let directory = tempfile::tempdir().unwrap();
    for choice in ["inherit", "off", "on", "低", "中", "高", "超高", "最高"] {
        let mut value = request(directory.path());
        value["reasoning"] = json!(choice);
        let parsed = IdeRequest::parse(&value.to_string()).unwrap();
        assert_eq!(parsed.reasoning.as_deref(), Some(choice));
        assert!(!parsed.allow_write);
    }
}

#[test]
fn validates_control_identity_and_scoped_approvals() {
    assert!(matches!(IdeControl::parse(r#"{"type":"cancel","requestId":"one"}"#, "one").unwrap(), IdeControl::Cancel { .. }));
    for decision in ["approve", "approve-session", "reject"] {
        let raw = json!({"type":"approval","requestId":"one","approvalId":"approval-one","decision":decision});
        assert!(IdeControl::parse(&raw.to_string(), "one").is_ok());
    }
    for value in [json!({"type":"cancel","requestId":"other"}),
        json!({"type":"approval","requestId":"one","approvalId":"approval-one","decision":"approve-all"}),
        json!({"type":"approval","requestId":"one","approvalId":"../bad","decision":"approve"}),
        json!({"type":"cancel","requestId":"one","extra":true}), json!(null)] {
        assert!(IdeControl::parse(&value.to_string(), "one").is_err());
    }
}

#[test]
fn handles_utf8_crlf_and_multiple_small_chunks() {
    let mut reader = BufReader::with_capacity(2, Cursor::new("你好\r\n第二行\n".as_bytes()));
    assert_eq!(read_frame(&mut reader).unwrap().unwrap(), "你好");
    assert_eq!(read_frame(&mut reader).unwrap().unwrap(), "第二行");
    assert!(read_frame(&mut reader).unwrap().is_none());
}

#[test]
fn rejects_incomplete_invalid_or_oversized_frames() {
    for raw in [b"partial".to_vec(), vec![0xff, b'\n'], vec![b'a'; MAX_FRAME_BYTES + 1]] {
        assert!(read_frame(&mut BufReader::new(Cursor::new(raw))).is_err());
    }
    let mut valid = vec![b'a'; MAX_FRAME_BYTES - 1];
    valid.push(b'\n');
    assert_eq!(read_frame(&mut BufReader::new(Cursor::new(valid))).unwrap().unwrap().len(), MAX_FRAME_BYTES - 1);
}

#[test]
fn validates_host_permission_modes_and_session_grants() {
    let directory = tempfile::tempdir().unwrap();
    for mode in ["read-only", "confirm-changes", "safe", "ask-all", "plan", "fullauto"] {
        let mut value = request(directory.path());
        value["permissionMode"] = json!(mode);
        value["allowWrite"] = json!(mode != "read-only");
        let parsed = IdeRequest::parse(&value.to_string()).unwrap();
        assert!(parsed.command_sandboxed(true));
        assert!(!parsed.command_sandboxed(false));
        value["allowWrite"] = json!(mode == "read-only");
        assert!(IdeRequest::parse(&value.to_string()).is_err());
    }
    let mut value = request(directory.path());
    value["allowWrite"] = json!(true); value["permissionMode"] = json!("confirm-changes");
    value["sessionId"] = json!("session-one"); value["sessionAllowedTools"] = json!(["write_file"]);
    assert!(IdeRequest::parse(&value.to_string()).is_ok());
    for invalid in [json!(["exec_command"]), json!(["delete_file"]), json!(["*"]), json!("write_file"),
        json!(["write_file", "write_file", "write_file", "write_file"])] {
        value["sessionAllowedTools"] = invalid;
        assert!(IdeRequest::parse(&value.to_string()).is_err());
    }
    value["sessionAllowedTools"] = json!(["write_file"]); value["sessionId"] = serde_json::Value::Null;
    assert!(IdeRequest::parse(&value.to_string()).is_err());
}
#[test]
fn local_inspection_rejects_scope_expansion_and_invalid_pages() {
    let directory = tempfile::tempdir().unwrap();
    let request = serde_json::json!({"protocolVersion":1,"operation":"history","workspace":directory.path(),"sessionId":"history-one","before":20});
    assert!(super::IdeInspectionRequest::parse(&request.to_string()).is_ok());
    for (key, value) in [("operation", serde_json::json!("run")), ("sessionId", serde_json::json!("../escape")),
        ("protocolVersion", serde_json::json!(2)), ("before", serde_json::json!(-1)), ("allowWrite", serde_json::json!(true)),
        ("workspace", serde_json::json!("relative"))] {
        let mut invalid = request.clone(); invalid[key] = value;
        assert!(super::IdeInspectionRequest::parse(&invalid.to_string()).is_err());
    }
    let mut models = request.clone(); models["operation"] = serde_json::json!("models");
    assert!(super::IdeInspectionRequest::parse(&models.to_string()).is_err());
    models.as_object_mut().unwrap().remove("sessionId"); models.as_object_mut().unwrap().remove("before");
    assert!(super::IdeInspectionRequest::parse(&models.to_string()).is_ok());
    let mut missing = request; missing.as_object_mut().unwrap().remove("sessionId");
    assert!(super::IdeInspectionRequest::parse(&missing.to_string()).is_err());
}

#[test]
fn runtime_identity_is_independent_from_filename_and_credentials() {
    let data = runtime_info("0.0.5.22");
    assert_eq!(data["version"], "0.0.5.22");
    assert_eq!(data["productId"], "cn.modelghost.codeghost");
    assert_eq!(data["maxRunSeconds"], 86400);
    assert_eq!(data["networkRequests"], 0);
    for capability in ["history", "configuration", "model-route", "plan-review", "steering", "autonomous-execution", "reference-roots",
        "interaction-modes", "run-access", "computer-use"] {
        assert!(data["capabilities"].as_array().unwrap().contains(&json!(capability)));
    }
    assert!(!data.to_string().contains("apiKey"));
    assert_eq!(runtime_info("v0.0.5.22")["version"], "0.0.5.22");
}

#[test]
fn inspection_failure_categories_never_echo_private_details() {
    for (message, expected) in [("原生存储 secret-value", "storage_unavailable"), ("系统凭据 secret-value", "credentials_unavailable"),
        ("read deadline secret-value", "read_timeout"), ("会话丢失 secret-value", "session_unavailable"),
        ("模型配置 secret-value", "configuration_invalid"), ("协议格式 secret-value", "request_invalid"), ("other secret-value", "local_read_failed")] {
        let error = inspection_error(message); assert_eq!(error["code"], expected);
        assert!(!error.to_string().contains("secret-value"));
    }
}

#[test]
fn plan_and_steering_controls_validate_task_identity_and_limits() {
    for value in [json!({"type":"steer","requestId":"one","text":"请使用中文"}),
        json!({"type":"plan","requestId":"one","planId":"plan-one","decision":"approve"}),
        json!({"type":"plan","requestId":"one","planId":"plan-one","decision":"reject","note":"先加测试"})] {
        assert!(IdeControl::parse(&value.to_string(), "one").is_ok());
        assert!(IdeControl::parse(&value.to_string(), "other").is_err());
    }
    for value in [json!({"type":"steer","requestId":"one","text":""}),
        json!({"type":"steer","requestId":"one","text":"a".repeat(4001)}),
        json!({"type":"plan","requestId":"one","planId":"../bad","decision":"approve"}),
        json!({"type":"plan","requestId":"one","planId":"one","decision":"yes"})] {
        assert!(IdeControl::parse(&value.to_string(), "one").is_err());
    }
}
