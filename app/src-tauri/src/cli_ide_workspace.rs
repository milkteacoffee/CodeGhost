//! IDE 的差异与保留/撤回直接复用检查点、指纹和跨进程租约，不经过模型。
use serde_json::{json, Value};
use std::path::Path;

pub fn execute(workspace: &Path, payload: &Value) -> Option<Result<Value, String>> {
    let action = payload.get("action").and_then(Value::as_str)?;
    if action == "gitRemote" {
        return Some((|| {
            let command = payload.get("command").and_then(Value::as_str).ok_or("缺少 Git 操作")?;
            if !matches!(command, "git_clone" | "git_pull") { return Err("不支持的 Git 操作".into()); }
            let mut request: crate::git_tools::remote::RemoteRequest = serde_json::from_value(
                payload.get("request").cloned().ok_or("缺少 Git 参数")?).map_err(|_| "Git 参数类型无效")?;
            request.workspace_path = Some(workspace.to_string_lossy().into_owned());
            request.timeout_secs = Some(request.timeout_secs.unwrap_or(120).min(120));
            let locks = crate::workspace_lock::headless_app_data_dir()?.join("workspace-locks");
            let lease = crate::workspace_lock::acquire_native(&locks, &workspace.to_string_lossy(), false, None)?;
            let result = crate::git_tools::remote::execute(&crate::workspace::WorkspaceState::new(workspace.into()),
                &crate::system_resources::ResourceState::new(), request, command == "git_clone", &std::sync::atomic::AtomicBool::new(false));
            crate::workspace_lock::release_in(&locks, &lease)?;
            Ok(json!({"result":result,"externalExecution":true,"operation":"workspace"}))
        })());
    }
    if action == "externalAgent" {
        return Some((|| {
            let request = serde_json::from_value(payload.get("request").cloned().ok_or("缺少 CLI 请求")?)
                .map_err(|_| "CLI 请求格式无效")?;
            let mut result = match crate::external_agents::execute(&crate::workspace_lock::headless_app_data_dir()?, Some(workspace), request) {
                Ok(value) => value,
                Err(error) => json!({"commandError":crate::external_agents::public_error(&error)}),
            };
            result["operation"] = json!("workspace");
            // 查询通道自身不发送模型请求，CLI 任务另有明确标记，不能计作零费用模型调用。
            result["networkRequests"] = json!(0);
            result["externalExecution"] = json!(true);
            Ok(result)
        })());
    }
    if !matches!(action, "codeWorkspace" | "filePage" | "imageResource" | "changes" | "diff" | "review" | "knowledgeSave" | "worktrees" | "worktreeCreate" | "worktreeRemove") { return None; }
    Some(checkpoint_workspace(workspace, payload, action).and_then(|root| run(&root, payload, action)).map(|data| {
        let mut result = data;
        result["operation"] = json!("workspace"); result["networkRequests"] = json!(0);
        result
    }))
}

/// 共享会话的快照可能位于父项目根；只接受已保存会话同时绑定当前目录和目标目录。
fn checkpoint_workspace(workspace: &Path, payload: &Value, action: &str) -> Result<std::path::PathBuf, String> {
    let Some(target) = payload.get("checkpointWorkspacePath").and_then(Value::as_str) else { return Ok(workspace.into()); };
    if !matches!(action, "changes" | "diff" | "review" | "filePage") { return Err("此操作不能更改快照项目根".into()); }
    let root = std::path::PathBuf::from(target).canonicalize().map_err(|_| "快照项目目录不可用")?;
    if root == workspace.canonicalize().map_err(|_| "当前项目目录不可用")? { return Ok(root); }
    let id = payload.get("sessionId").and_then(Value::as_str).filter(|id| crate::cli::ide_protocol::valid_id(id)).ok_or("快照项目缺少会话身份")?;
    let data = crate::workspace_lock::headless_app_data_dir()?;
    let store = crate::persistent_kv::PersistentKvStore::from_app_data(&data)?;
    let raw = store.get("codeghost.sessions")?.ok_or("共享会话不存在")?;
    let saved: Value = serde_json::from_str(&raw).map_err(|_| "共享会话格式无效")?;
    checkpoint_session_root(&saved, id, workspace, &root)?;
    Ok(root)
}

fn checkpoint_session_root(saved: &Value, id: &str, working: &Path, target: &Path) -> Result<(), String> {
    let sessions = saved["work"].as_array().ok_or("共享会话列表无效")?;
    let matches: Vec<_> = sessions.iter().filter(|item| item["id"] == id).collect();
    if matches.len() != 1 || !crate::history_catalog::same_project(matches[0], &working.to_string_lossy())
        || !crate::history_catalog::same_project(matches[0], &target.to_string_lossy()) {
        return Err("快照目录不属于此会话的项目，未扩大访问范围".into());
    }
    if !target.is_dir() { return Err("快照项目根必须为目录".into()); }
    Ok(())
}

fn run(root: &Path, payload: &Value, action: &str) -> Result<Value, String> {
    let directory = crate::workspace_lock::headless_app_data_dir()?.join("workspace-locks");
    let id = crate::workspace_lock::acquire_native(&directory, &root.to_string_lossy(),
        !matches!(action, "review" | "knowledgeSave" | "worktreeCreate" | "worktreeRemove")
            && !(action == "codeWorkspace" && matches!(payload["command"].as_str(),Some("rebuild"|"clear"|"savePolicy"))), None)?;
    let result = perform(root, payload, action);
    let released = crate::workspace_lock::release_in(&directory, &id);
    released?;
    result
}

fn perform(root: &Path, payload: &Value, action: &str) -> Result<Value, String> {
    if action == "codeWorkspace" { return crate::code_workspace::execute(&crate::indexer::IndexState::default(),root,payload); }
    let state = crate::workspace::WorkspaceState::new(root.to_owned());
    let workspace = root.to_string_lossy();
    if action == "filePage" {
        return crate::checkpoint::page::page_at(&state, &workspace, payload).map(|page| json!({"page":page}));
    }
    if action == "imageResource" {
        use sha2::{Digest, Sha256};
        let path = payload.get("path").and_then(Value::as_str).ok_or("缺少图片路径")?;
        let resolved = state.resolve_existing_for(Some(&workspace), path)?;
        let extension = resolved.extension().and_then(|part| part.to_str()).unwrap_or("").to_ascii_lowercase();
        if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg") { return Err("资源不是支持的图片".into()); }
        let data = if extension == "svg" {
            use base64::Engine;
            const MAX_SVG_BYTES: u64 = 256 * 1024;
            if std::fs::metadata(&resolved).map_err(|_| "SVG图标不可读")?.len() > MAX_SVG_BYTES { return Err("SVG图标超过256KiB预览上限".into()); }
            let bytes = std::fs::read(&resolved).map_err(|_| "SVG图标读取失败")?;
            if bytes.len() as u64 > MAX_SVG_BYTES { return Err("SVG图标读取期间大小变化".into()); }
            std::str::from_utf8(&bytes).map_err(|_| "SVG图标不是UTF-8文本")?;
            json!({"mime":"image/svg+xml","content":base64::engine::general_purpose::STANDARD.encode(bytes)})
        } else {
            serde_json::to_value(crate::attachments::read_attachment_content(resolved.to_string_lossy().into_owned())?)
                .map_err(|_| "图片无法预览")?
        };
        let content = data["content"].as_str().ok_or("图片内容缺失")?;
        let digest = format!("{:x}", Sha256::digest(content.as_bytes()));
        if payload.get("digest").and_then(Value::as_str).is_some_and(|expected| expected != digest) { return Err("图片已变化，请重新预览".into()); }
        let offset = payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
        if offset > content.len() || offset % 4 != 0 { return Err("图片分页位置无效".into()); }
        let end = (offset + 180_000).min(content.len());
        return Ok(json!({"mime":data["mime"],"content":&content[offset..end],"digest":digest,
            "next":if end < content.len() { Some(end) } else { None },"total":content.len()}));
    }
    if matches!(action, "worktrees" | "worktreeCreate" | "worktreeRemove") {
        return crate::git_tools::ide_worktree(&state, &workspace, payload);
    }
    if action == "knowledgeSave" {
        let request = serde_json::from_value::<crate::knowledge::Request>(payload.get("request").cloned().ok_or("缺少知识内容")?)
            .map_err(|_| "知识格式无效")?;
        if !matches!(request, crate::knowledge::Request::Create { .. } | crate::knowledge::Request::Update { .. }) {
            return Err("知识保存操作无效".into());
        }
        return crate::knowledge::execute(&state, &workspace, request, true).map(|result| json!({"result":result}));
    }
    let run_id = payload.get("runId").and_then(Value::as_str);
    if action == "changes" && run_id.is_none() {
        return Ok(json!({"checkpoints":crate::checkpoint::list_at(&state, None)?}));
    }
    let run_id = run_id.ok_or("缺少任务快照")?;
    if action == "review" {
        let decision = match payload.get("decision").and_then(Value::as_str) {
            Some("keep") => crate::checkpoint::CheckpointReviewAction::Keep,
            Some("restore") => crate::checkpoint::CheckpointReviewAction::Restore,
            _ => return Err("审查决定无效".into()),
        };
        let targets = serde_json::from_value::<Vec<crate::checkpoint::CheckpointReviewTarget>>(
            payload.get("targets").cloned().ok_or("缺少文件指纹")?).map_err(|_| "文件指纹格式无效")?;
        return Ok(json!({"report":crate::checkpoint::review_at_scoped(&state, &workspace, run_id, decision, targets,
            payload.get("all").and_then(Value::as_bool).unwrap_or(false))?}));
    }
    let mut report = serde_json::to_value(crate::checkpoint::task_changes_at(&state, &workspace, Some(run_id))?)
        .map_err(|_| "差异结果无法读取")?;
    if action == "diff" {
        let path = payload.get("path").and_then(Value::as_str).ok_or("缺少文件路径")?;
        let file = report["files"].as_array().and_then(|files| files.iter().find(|file| file["path"] == path))
            .ok_or("文件改动已变化，请刷新")?;
        if file.to_string().len() > 350_000 { return Err("文件较大，请在桌面版查看完整差异".into()); }
        return Ok(json!({"file":file}));
    }
    if let Some(files) = report["files"].as_array_mut() {
        for file in files { file.as_object_mut().map(|file| { file.remove("before"); file.remove("after"); }); }
    }
    Ok(json!({"report":report}))
}

#[cfg(test)]
mod image_tests {
    use super::*;
    use base64::Engine;
    #[test]
    fn checkpoint_parent_root_requires_saved_project_identity() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("project"); let child = root.join("src");
        std::fs::create_dir_all(&child).unwrap();
        let saved = json!({"work":[{"id":"one","workspacePath":child,"projectRootPath":root}]});
        assert!(checkpoint_session_root(&saved, "one", &child, &root).is_ok());
        assert!(checkpoint_session_root(&saved, "foreign", &child, &root).is_err());
        assert!(checkpoint_session_root(&saved, "one", &child, fixture.path()).is_err());
        assert!(checkpoint_session_root(&saved, "one", fixture.path(), &root).is_err());
        let duplicate = json!({"work":[saved["work"][0],saved["work"][0]]});
        assert!(checkpoint_session_root(&duplicate, "one", &child, &root).is_err());
        std::fs::write(root.join("file.txt"), "fixture").unwrap();
        assert!(checkpoint_session_root(&saved, "one", &child, &root.join("file.txt")).is_err());
    }
    #[test]
    fn svg_preview_is_utf8_bounded_and_workspace_scoped() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("workspace"); std::fs::create_dir(&root).unwrap();
        let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><title>图标</title></svg>";
        std::fs::write(root.join("icon.svg"), svg).unwrap();
        let result = perform(&root, &json!({"path":"icon.svg"}), "imageResource").unwrap();
        assert_eq!(result["mime"], "image/svg+xml");
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(result["content"].as_str().unwrap()).unwrap(), svg.as_bytes());
        std::fs::write(root.join("invalid.svg"), [0xff, 0xfe]).unwrap();
        assert!(perform(&root, &json!({"path":"invalid.svg"}), "imageResource").is_err());
        std::fs::write(root.join("large.svg"), vec![b' '; 256 * 1024 + 1]).unwrap();
        assert!(perform(&root, &json!({"path":"large.svg"}), "imageResource").is_err());
        let outside = fixture.path().join("outside.svg"); std::fs::write(&outside, svg).unwrap();
        assert!(perform(&root, &json!({"path":outside}), "imageResource").is_err());
    }
    #[test]
    fn image_preview_is_chunked_and_bound_to_workspace_and_content() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("workspace"); std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("sample.png"), vec![1u8; 180_000]).unwrap();
        let first = perform(&root, &json!({"path":"sample.png"}), "imageResource").unwrap();
        assert_eq!(first["content"].as_str().unwrap().len(), 180_000);
        assert_eq!(first["next"], 180_000);
        let second = perform(&root, &json!({"path":"sample.png","offset":180_000,"digest":first["digest"]}), "imageResource").unwrap();
        assert_eq!(second["content"].as_str().unwrap().len(), 60_000); assert!(second["next"].is_null());
        for input in [json!({"path":"sample.png","offset":1}), json!({"path":"sample.png","offset":999_996}),
            json!({"path":"sample.png","digest":"stale"}), json!({}), json!({"path":"missing.png"})] {
            assert!(perform(&root, &input, "imageResource").is_err());
        }
        std::fs::write(root.join("wrong.txt"), b"fixture").unwrap();
        assert!(perform(&root, &json!({"path":"wrong.txt"}), "imageResource").is_err());
        let outside = fixture.path().join("outside.png"); std::fs::write(&outside, b"fixture").unwrap();
        assert!(perform(&root, &json!({"path":outside}), "imageResource").is_err());
        std::fs::write(root.join("large.png"), vec![0u8; 10 * 1024 * 1024 + 1]).unwrap();
        assert!(perform(&root, &json!({"path":"large.png"}), "imageResource").is_err());
    }
}
