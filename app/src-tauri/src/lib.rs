mod account;
mod browsers;
mod html_file_runtime;
#[cfg(windows)]
mod html_file_native;
mod embedded_browser;
mod embedded_browser_visual;
#[cfg(windows)]
mod embedded_browser_native;
#[cfg(windows)]
mod embedded_browser_events;
#[cfg(windows)]
mod embedded_browser_host;
mod browser_registry;
mod feedback;
#[cfg(windows)]
mod app_update;
#[cfg(windows)]
#[path = "../../portable-launcher/src/update.rs"]
mod portable_update;
mod app_identity;
#[cfg(target_os = "macos")]
mod desktop_startup_check;
mod desktop_companion;
mod desktop_window;
mod system_voice_input;
#[cfg(windows)]
mod context_menu;
#[cfg(windows)]
mod desktop_icon;
mod attachments;
mod video_attachments;
mod curl_transport;
mod http_provider_transport;
mod model_catalog_transport;
mod fs_tools;
mod text_file_page;
mod local_tools;
mod directory_snapshot;
mod read_lease;
mod tool_identity;
mod binary_files;
mod text_edit;
mod encoded_text;
mod git_tools;
mod indexer;
mod file_listing;
mod local_file_browser;
mod source_files;
mod code_workspace;
#[cfg(test)]
mod code_workspace_tests;
mod symbols;
mod symbol_tree;
mod symbol_fallback;
mod search_terms;
mod search_index;
mod index_watch;
mod code_index_types;
mod workspace_index;
mod code_navigation;
mod project_overview;
mod project_files;
mod project_conventions;
mod code_intelligence;
mod knowledge;
mod knowledge_files;
mod knowledge_model;
#[cfg(test)]
mod knowledge_tests;
#[cfg(test)]
mod code_intelligence_tests;
#[cfg(test)]
mod code_index_benchmark;
#[cfg(test)]
mod language_index_benchmark;
mod lsp;
mod lsp_source;
mod mcp;
mod mcp_frame;
mod mcp_pipe;
mod mcp_write;
mod mcp_audit_export;
mod usage_export;
mod mcp_oauth;
mod process_command;
mod external_agents;
mod external_usage;
mod external_usage_store;
mod external_usage_collector;
mod runtime_manifest;
mod portable_runtime;
mod windows_portable;
#[cfg(test)]
#[path = "../runtime_build.rs"]
mod runtime_build;
mod command_cancellation;
#[cfg(windows)]
mod command_job;
mod processes;
mod process_intent;
mod process_service;
#[cfg(test)]
mod process_service_ipc_tests;
mod persistent_kv;
mod memory_document;
mod persistent_kv_process_lock;
mod model_catalog;
mod workspace_lock;
mod secrets;
mod session_export;
mod memory_archive;
mod history_catalog;
#[cfg(test)]
mod sync_read_tests;
#[cfg(test)]
mod history_workbench_tests;
mod history_store;
mod history_search;
mod fact_store;
mod history_commands;
#[cfg(test)]
mod history_tests;
#[cfg(test)]
mod memory_archive_tests;
mod support;
mod execution_log;
mod model_trace;
mod ipc_dispatch;
mod ipc_access;
mod system_resources;
mod terminal;
mod command_intent;
mod shell_backend;
mod container_policy;
mod container_engine;
mod container_journal;
mod container_shell;
mod script_runtime;
mod local_components;
mod workspace_changes;
mod workspace_version;
mod verification_session;
mod verification_environment;
mod verification_watch;
mod verification_worktree;
mod child_environment;
mod atomic_text;
mod login_state;
mod attachment_consent;
#[cfg(test)]
mod review_security_tests;
mod web_fetch;
mod model_broker;
mod file_intent;
mod tool_output;
mod checkpoint;
mod artifact_open;
mod refactor_fs;
mod refactor_store;
mod refactor_git;
mod batch_transaction;
mod subagent_worktree;
mod refactor_preview;
mod refactor;
#[cfg(test)]
mod refactor_command_tests;
mod cli;
#[cfg(feature = "native-cli-runtime")]
mod js_runtime;
mod command_sandbox;
mod execution_mode;
mod run_access;
mod computer;
#[cfg(test)]
mod computer_tests;
#[cfg(windows)]
mod computer_windows;
#[cfg(test)]
mod run_access_tests;
#[cfg(test)]
mod execution_mode_tests;
mod task_safety_bridge;
mod task_safety {
    use crate::workspace::WorkspaceState;
    use serde::{Deserialize, Serialize};
    use sha2::{Digest, Sha256};
    use std::{collections::HashSet, fs::{self, File, Metadata}, io::{Read, Write}, path::{Path, PathBuf}, sync::Mutex};
    use tauri::State;

    const MAX_FILE: usize = 8 * 1024 * 1024;
    const MAX_TOTAL: usize = 32 * 1024 * 1024;
    static GATE: Mutex<()> = Mutex::new(());
    type SafetyResult<T> = Result<T, String>;

    #[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct TaskSnapshot {
        pub workspace_identity: String,
        pub files: Vec<SnapshotFile>,
    }
    #[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct SnapshotFile {
        pub path: String,
        pub fingerprint: String,
    }
    fn io(error: std::io::Error) -> String { format!("任务文件安全检查失败：{error}") }

    #[cfg(windows)]
    fn linked(meta: &Metadata) -> bool {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    fn linked(meta: &Metadata) -> bool { meta.file_type().is_symlink() }

    #[cfg(windows)]
    pub(crate) fn identity(file: &File) -> SafetyResult<(String, u64)> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0 {
            return Err(io(std::io::Error::last_os_error()));
        }
        Ok((format!("win:{}:{}:{}:{}:{}", info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow, info.ftCreationTime.dwHighDateTime, info.ftCreationTime.dwLowDateTime), info.nNumberOfLinks as u64))
    }
    #[cfg(unix)]
    pub(crate) fn identity(file: &File) -> SafetyResult<(String, u64)> {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata().map_err(io)?;
        Ok((format!("unix:{}:{}:{:?}", meta.dev(), meta.ino(), meta.created().ok()), meta.nlink()))
    }
    fn open_checked(path: &Path, directory: bool) -> SafetyResult<File> {
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)] {
            use std::os::windows::fs::OpenOptionsExt;
            options.custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
        }
        let file = options.open(path).map_err(io)?;
        let meta = file.metadata().map_err(io)?;
        if linked(&meta) || (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
            return Err("拒绝链接或非常规文件".into());
        }
        if !directory && identity(&file)?.1 != 1 { return Err("拒绝硬链接文件".into()); }
        Ok(file)
    }
    pub(crate) fn root_identity(root: &Path) -> SafetyResult<String> {
        let mut part = PathBuf::new();
        for component in root.components() {
            part.push(component);
            if matches!(component, std::path::Component::Prefix(_)) { continue; }
            if matches!(component, std::path::Component::ParentDir | std::path::Component::CurDir) { return Err("工作区路径必须规范化".into()); }
            if linked(&fs::symlink_metadata(&part).map_err(io)?) { return Err("工作区路径包含链接".into()); }
        }
        Ok(format!("{}|{}", root.display(), identity(&open_checked(root, true)?)?.0))
    }
    pub(crate) fn authorized(state: &WorkspaceState, input: &str) -> SafetyResult<PathBuf> {
        if input.trim().is_empty() || input != input.trim() || !Path::new(input).is_absolute() {
            return Err("必须显式指定已授权工作区绝对路径".into());
        }
        root_identity(Path::new(input))?;
        state.root_for(Some(input))
    }
    fn validate_name(path: &str) -> SafetyResult<()> {
        if path.is_empty() || path.contains('\\') || path.chars().any(|c| c.is_control() || ":*?\"<>|".contains(c)) {
            return Err("文件路径必须是规范工作区相对路径".into());
        }
        for part in path.split('/') {
            let lower = part.to_ascii_lowercase();
            let stem = lower.split('.').next().unwrap_or("");
            if part.is_empty() || part == "." || part == ".." || part.ends_with(['.', ' ']) || part.starts_with(' ')
                || matches!(lower.as_str(), ".git" | ".hg" | ".svn" | ".codebuddy" | ".codeghost" | ".agents" | ".claude" | ".codex")
                || matches!(stem, "con" | "prn" | "aux" | "nul")
                || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.as_bytes()[3].is_ascii_digit()) {
                return Err("拒绝非规范路径或元数据路径".into());
            }
        }
        Ok(())
    }
    fn checked_path(root: &Path, relative: &str) -> SafetyResult<PathBuf> {
        validate_name(relative)?;
        let mut current = root.to_path_buf();
        let parts: Vec<_> = relative.split('/').collect();
        for (index, part) in parts.iter().enumerate() {
            current.push(part);
            match fs::symlink_metadata(&current) {
                Ok(meta) => {
                    if linked(&meta) { return Err("拒绝符号链接或 junction".into()); }
                    if index + 1 < parts.len() && !meta.is_dir() { return Err("父路径不是目录".into()); }
                    if index + 1 == parts.len() && !meta.is_file() { return Err("目标不是普通文件".into()); }
                    let actual = fs::read_dir(current.parent().ok_or("路径没有父目录")?).map_err(io)?
                        .filter_map(Result::ok).any(|entry| entry.file_name() == std::ffi::OsStr::new(part));
                    if !actual { return Err("拒绝路径大小写或短文件名别名".into()); }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
                Err(error) => return Err(io(error)),
            }
        }
        Ok(current)
    }
    fn fingerprint(root: &Path, relative: &str) -> SafetyResult<(String, usize)> {
        let path = checked_path(root, relative)?;
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(("missing".into(), 0)),
            Err(error) => return Err(io(error)),
            Ok(_) => {},
        }
        let mut file = open_checked(&path, false)?;
        let before = identity(&file)?.0;
        let metadata = file.metadata().map_err(io)?;
        let mut bytes = Vec::new();
        (&mut file).take((MAX_FILE + 1) as u64).read_to_end(&mut bytes).map_err(io)?;
        if bytes.len() > MAX_FILE { return Err("任务文件超过 8 MiB".into()); }
        let after = file.metadata().map_err(io)?;
        let again = open_checked(&checked_path(root, relative)?, false)?;
        let current = again.metadata().map_err(io)?;
        if identity(&again)?.0 != before || metadata.len() != after.len() || after.len() != bytes.len() as u64
            || after.len() != current.len() || metadata.modified().map_err(io)? != after.modified().map_err(io)?
            || after.modified().map_err(io)? != current.modified().map_err(io)? {
            return Err("读取期间文件身份或内容元数据发生变化".into());
        }
        Ok((format!("sha256:{:x}", Sha256::digest(&bytes)), bytes.len()))
    }
    fn capture(root: &Path, paths: &[String]) -> SafetyResult<TaskSnapshot> {
        if paths.len() > 100 { return Err("任务文件不能超过 100 个".into()); }
        let workspace_identity = root_identity(root)?;
        let mut names = HashSet::new();
        let mut total = 0usize;
        let mut files = Vec::new();
        for path in paths {
            if !names.insert(path.to_lowercase()) { return Err("任务文件存在重复路径或别名".into()); }
            let (fingerprint, size) = fingerprint(root, path)?;
            total += size;
            if total > MAX_TOTAL { return Err("任务文件总量超过 32 MiB".into()); }
            files.push(SnapshotFile { path: path.clone(), fingerprint });
        }
        if root_identity(root)? != workspace_identity { return Err("工作区身份已变化".into()); }
        Ok(TaskSnapshot { workspace_identity, files })
    }
    fn verify(root: &Path, snapshot: &TaskSnapshot) -> SafetyResult<()> {
        let current = capture(root, &snapshot.files.iter().map(|f| f.path.clone()).collect::<Vec<_>>())?;
        if current != *snapshot { return Err("任务快照冲突：工作区或文件已变化".into()); }
        Ok(())
    }
    fn string_arg<'a>(args: &'a serde_json::Value, name: &str, alias: &str) -> SafetyResult<&'a str> {
        if args.get(name).is_some() && name != alias && args.get(alias).is_some() { return Err("工具参数重复".into()); }
        args.get(name).or_else(|| args.get(alias)).and_then(|v| v.as_str()).ok_or_else(|| format!("缺少字符串参数 {name}"))
    }
    fn optional_string_arg<'a>(args: &'a serde_json::Value, name: &str, alias: &str) -> SafetyResult<Option<&'a str>> {
        if name!=alias && args.get(name).is_some() && args.get(alias).is_some() { return Err("工具参数重复".into()); }
        match args.get(name).or_else(|| args.get(alias)) {
            None | Some(serde_json::Value::Null) => Ok(None),
            Some(serde_json::Value::String(value)) if value.len()<=128 => Ok(Some(value)),
            _ => Err(format!("{name}必须是有界字符串")),
        }
    }
    fn edit(root: &Path, snapshot: TaskSnapshot, allowed: &[String], tool: &str, args: &serde_json::Value) -> SafetyResult<TaskSnapshot> {
        if !matches!(tool, "write_file" | "write_binary_file" | "replace_text" | "delete_file") { return Err("不允许的任务编辑工具".into()); }
        if allowed.len() > 100 { return Err("允许路径数量超限".into()); }
        let mut names = HashSet::new();
        for path in allowed {
            checked_path(root, path)?;
            if !names.insert(path.to_lowercase()) || !snapshot.files.iter().any(|f| f.path == *path) { return Err("允许路径必须唯一且属于快照".into()); }
        }
        let target = string_arg(args, "path", "path")?;
        if !allowed.iter().any(|path| path == target) { return Err("目标不在当前允许编辑范围（可能已完成）".into()); }
        verify(root, &snapshot)?;
        let path = checked_path(root, target)?;
        let index = snapshot.files.iter().position(|f| f.path == target).ok_or("目标未被快照覆盖")?;
        let encoding=optional_string_arg(args,"encoding","encoding")?;
        let expected_sha256=optional_string_arg(args,"expected_sha256","expectedSha256")?;
        let content = match tool {
            "write_file" => {
                let previous=if snapshot.files[index].fingerprint=="missing" { None } else {
                    let mut bytes=Vec::new();
                    open_checked(&path,false)?.take(MAX_FILE as u64+1).read_to_end(&mut bytes).map_err(io)?;
                    if bytes.len()>MAX_FILE || format!("sha256:{:x}",Sha256::digest(&bytes))!=snapshot.files[index].fingerprint { return Err("写入前文件发生冲突".into()); }
                    Some(bytes)
                };
                Some(crate::encoded_text::write_bytes(previous.as_deref(),string_arg(args,"content","content")?,encoding,expected_sha256,MAX_FILE)?)
            },
            "write_binary_file" => Some(crate::binary_files::decode_binary(string_arg(args, "content_base64", "contentBase64")?)?),
            "replace_text" => {
                let old = string_arg(args, "old_text", "oldText")?;
                let new = string_arg(args, "new_text", "newText")?;
                if old.is_empty() { return Err("old_text 不能为空".into()); }
                let replace_all = match (args.get("replace_all"), args.get("replaceAll")) {
                    (Some(_), Some(_)) => return Err("replace_all 参数重复".into()),
                    (Some(value), None) | (None, Some(value)) => value.as_bool().ok_or("replace_all 必须是布尔值")?,
                    (None, None) => false,
                };
                let mut bytes = Vec::new();
                open_checked(&path, false)?.take((MAX_FILE + 1) as u64).read_to_end(&mut bytes).map_err(io)?;
                if bytes.len() > MAX_FILE { return Err("任务文件超过 8 MiB".into()); }
                if format!("sha256:{:x}", Sha256::digest(&bytes)) != snapshot.files[index].fingerprint { return Err("替换前文件发生冲突".into()); }
                Some(crate::encoded_text::replace_bytes(&bytes,old,new,replace_all,encoding,expected_sha256,MAX_FILE)?.0)
            },
            _ => None,
        };
        if content.as_ref().is_some_and(|bytes| bytes.len() > MAX_FILE) { return Err("写入超过 8 MiB".into()); }
        let mut total = content.as_ref().map_or(0, Vec::len);
        for entry in &snapshot.files { if entry.path != target { total += fingerprint(root, &entry.path)?.1; } }
        if total > MAX_TOTAL { return Err("写入后总量超过 32 MiB".into()); }
        let expected = content.as_ref().map(|bytes| format!("sha256:{:x}", Sha256::digest(bytes))).unwrap_or_else(|| "missing".into());
        if let Some(bytes) = content {
            let parent = path.parent().ok_or("目标没有父目录")?;
            let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(io)?;
            temporary.write_all(&bytes).map_err(io)?;
            if let Ok(meta) = fs::metadata(&path) { temporary.as_file().set_permissions(meta.permissions()).map_err(io)?; }
            temporary.as_file().sync_all().map_err(io)?;
            verify(root, &snapshot)?;
            checked_path(root, target)?;
            if snapshot.files[index].fingerprint == "missing" {
                temporary.persist_noclobber(&path).map_err(|error| io(error.error))?;
            } else {
                temporary.persist(&path).map_err(|error| io(error.error))?;
            }
        } else {
            verify(root, &snapshot)?;
            checked_path(root, target)?;
            fs::remove_file(&path).map_err(io)?;
        }
        let mut updated = snapshot;
        updated.files[index].fingerprint = expected;
        verify(root, &updated).map_err(|error| format!("编辑后检测到冲突，请人工核对，禁止盲目重试：{error}"))?;
        Ok(updated)
    }
    /// Shared read-only fingerprint probe; rechecks authorization after capture.
    /// History/cache callers receive no write authority or process control from this snapshot.
    pub(crate) fn capture_in_workspace(workspace: &WorkspaceState, workspace_path: &str, paths: &[String]) -> SafetyResult<TaskSnapshot> {
        let _guard = GATE.lock().map_err(|_| "任务安全锁不可用")?;
        let root = authorized(workspace, workspace_path)?;
        let snapshot = capture(&root, paths)?;
        if authorized(workspace, workspace_path)? != root || root_identity(&root)? != snapshot.workspace_identity {
            return Err("指纹读取期间工作区授权或身份已变化".into());
        }
        Ok(snapshot)
    }
    #[tauri::command]
    pub fn capture_task_snapshot(workspace: State<'_, WorkspaceState>, workspace_path: String, paths: Vec<String>) -> SafetyResult<TaskSnapshot> {
        capture_in_workspace(&workspace, &workspace_path, &paths)
    }
    #[tauri::command]
    pub fn verify_task_snapshot(workspace: State<'_, WorkspaceState>, workspace_path: String, snapshot: TaskSnapshot) -> SafetyResult<()> {
        verify_in_workspace(&workspace, &workspace_path, &snapshot)
    }
    pub(crate) fn verify_in_workspace(workspace: &WorkspaceState, workspace_path: &str, snapshot: &TaskSnapshot) -> SafetyResult<()> {
        let _guard = GATE.lock().map_err(|_| "任务安全锁不可用")?;
        verify(&authorized(workspace, workspace_path)?, snapshot)
    }
    #[tauri::command]
    pub fn guarded_task_edit(workspace: State<'_, WorkspaceState>, workspace_path: String, snapshot: TaskSnapshot, allowed_paths: Vec<String>, tool: String, arguments: serde_json::Value) -> SafetyResult<TaskSnapshot> {
        edit_in_workspace(&workspace, &workspace_path, snapshot, &allowed_paths, &tool, &arguments)
    }
    pub(crate) fn edit_in_workspace(workspace: &WorkspaceState, workspace_path: &str, snapshot: TaskSnapshot, allowed_paths: &[String], tool: &str, arguments: &serde_json::Value) -> SafetyResult<TaskSnapshot> {
        let _guard = GATE.lock().map_err(|_| "任务安全锁不可用")?;
        edit(&authorized(workspace, workspace_path)?, snapshot, allowed_paths, tool, arguments)
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn guarded_legacy_edits_bind_raw_snapshot_and_keep_codec() {
            use super::*;
            for encoding in ["UTF-16LE","gb18030"] {
                let directory=tempfile::tempdir().unwrap();let root=directory.path().canonicalize().unwrap();
                let original=crate::encoded_text::write_bytes(None,"中文=old\r\n",Some(encoding),None,1024).unwrap();
                fs::write(root.join("legacy.txt"),&original).unwrap();let paths=vec!["legacy.txt".to_string()];
                let before=capture(&root,&paths).unwrap();
                let bad=serde_json::json!({"path":"legacy.txt","old_text":"old","new_text":"new","encoding":encoding,"expected_sha256":"0".repeat(64)});
                assert!(edit(&root,before.clone(),&paths,"replace_text",&bad).is_err());assert_eq!(fs::read(root.join("legacy.txt")).unwrap(),original);
                let args=serde_json::json!({"path":"legacy.txt","old_text":"old","new_text":"new","encoding":encoding,"expected_sha256":crate::encoded_text::digest(&original)});
                let after=edit(&root,before.clone(),&paths,"replace_text",&args).unwrap();
                assert!(verify(&root,&before).is_err());verify(&root,&after).unwrap();
                assert_eq!(crate::encoded_text::decode(&fs::read(root.join("legacy.txt")).unwrap(),Some(encoding)).unwrap().text,"中文=new\r\n");
            }
        }
        use super::*;
        use serde_json::json;
        fn paths() -> Vec<String> { vec!["a.txt".into(), "b.txt".into()] }
        #[test]
        fn capture_missing_changes_and_camel_case() {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("a.txt"), "before").unwrap();
            let snapshot = capture(dir.path(), &paths()).unwrap();
            assert_eq!(snapshot.files[1].fingerprint, "missing");
            assert!(serde_json::to_value(&snapshot).unwrap().get("workspaceIdentity").is_some());
            verify(dir.path(), &snapshot).unwrap();
            fs::write(dir.path().join("a.txt"), "after").unwrap();
            assert!(verify(dir.path(), &snapshot).is_err());
        }
        #[test]
        fn root_recreation_conflicts() {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("root");
            fs::create_dir(&root).unwrap();
            let snapshot = capture(&root, &[]).unwrap();
            fs::rename(&root, dir.path().join("old")).unwrap();
            fs::create_dir(&root).unwrap();
            assert!(verify(&root, &snapshot).is_err());
        }
        #[test]
        fn reject_paths_links_and_limits() {
            let dir = tempfile::tempdir().unwrap();
            for path in ["../x", "/x", "a/./b", "a//b", ".git/config", ".GIT/config", "C:/x", "a\\b", "a.", "NUL", "a:stream"] {
                assert!(capture(dir.path(), &[path.into()]).is_err(), "{path}");
            }
            fs::write(dir.path().join("a.txt"), "a").unwrap();
            fs::hard_link(dir.path().join("a.txt"), dir.path().join("alias.txt")).unwrap();
            assert!(capture(dir.path(), &["a.txt".into()]).is_err());
            assert!(capture(dir.path(), &vec!["x".into(); 101]).is_err());
            fs::write(dir.path().join("large"), vec![0; MAX_FILE + 1]).unwrap();
            assert!(capture(dir.path(), &["large".into()]).is_err());
        }
        #[test]
        fn edits_conflicts_and_completed_paths() {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("a.txt"), "one one").unwrap();
            let snapshot = capture(dir.path(), &paths()).unwrap();
            assert!(edit(dir.path(), snapshot.clone(), &paths(), "exec_command", &json!({"path":"a.txt"})).is_err());
            assert!(edit(dir.path(), snapshot.clone(), &["b.txt".into()], "delete_file", &json!({"path":"a.txt"})).is_err());
            assert!(edit(dir.path(), snapshot.clone(), &paths(), "replace_text", &json!({"path":"a.txt","old_text":"one","new_text":"two"})).is_err());
            let snapshot = edit(dir.path(), snapshot, &paths(), "replace_text", &json!({"path":"a.txt","old_text":"one","new_text":"two","replace_all":true})).unwrap();
            assert_eq!(fs::read_to_string(dir.path().join("a.txt")).unwrap(), "two two");
            let snapshot = edit(dir.path(), snapshot, &paths(), "write_file", &json!({"path":"b.txt","content":"new"})).unwrap();
            let snapshot = edit(dir.path(), snapshot, &paths(), "delete_file", &json!({"path":"b.txt"})).unwrap();
            assert_eq!(snapshot.files[1].fingerprint, "missing");
            fs::write(dir.path().join("a.txt"), "external").unwrap();
            assert!(edit(dir.path(), snapshot, &paths(), "write_file", &json!({"path":"a.txt","content":"lost"})).is_err());
            assert_eq!(fs::read_to_string(dir.path().join("a.txt")).unwrap(), "external");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
        #[test]
        fn guarded_multiline_edit_preserves_windows_bytes_and_snapshot() {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("a.txt"), "\u{feff}head\r\nold\r\nline\r\ntail\n").unwrap();
            let snapshot = capture(dir.path(), &paths()).unwrap();
            let updated = edit(dir.path(), snapshot, &paths(), "replace_text", &json!({
                "path":"a.txt", "old_text":"old\nline", "new_text":"new\nlines"
            })).unwrap();
            assert_eq!(fs::read_to_string(dir.path().join("a.txt")).unwrap(), "\u{feff}head\r\nnew\r\nlines\r\ntail\n");
            verify(dir.path(), &updated).unwrap();
        }
        #[test]
        fn guarded_binary_edit_preserves_bytes_scope_and_limits() {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("a.txt"), [0, 255, 128]).unwrap();
            let snapshot = capture(dir.path(), &paths()).unwrap();
            for arguments in [json!({"path":"a.txt","content_base64":"!"}), json!({"path":"../escape","content_base64":"AA=="}),
                json!({"path":"a.txt","content_base64":"AA==","contentBase64":"AA=="}), json!({"path":"a.txt"})] {
                assert!(edit(dir.path(), snapshot.clone(), &paths(), "write_binary_file", &arguments).is_err());
                assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), [0, 255, 128]);
            }
            let oversized = STANDARD.encode(vec![42; MAX_FILE + 1]);
            assert!(edit(dir.path(), snapshot.clone(), &paths(), "write_binary_file", &json!({"path":"a.txt","content_base64":oversized})).unwrap_err().contains("8 MiB"));
            let updated = edit(dir.path(), snapshot, &paths(), "write_binary_file", &json!({"path":"a.txt","content_base64":"AP8AgA=="})).unwrap();
            assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), [0, 255, 0, 128]);
            verify(dir.path(), &updated).unwrap();
            let updated = edit(dir.path(), updated, &paths(), "write_binary_file", &json!({"path":"b.txt","contentBase64":""})).unwrap();
            assert!(fs::read(dir.path().join("b.txt")).unwrap().is_empty());
            verify(dir.path(), &updated).unwrap();
            fs::write(dir.path().join("a.txt"), [99]).unwrap();
            assert!(edit(dir.path(), updated, &paths(), "write_binary_file", &json!({"path":"a.txt","content_base64":"AA=="})).is_err());
            assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), [99]);
        }
        #[test]
        fn native_cache_shared_probe_preserves_hash_limits_and_authority() {
            let dir=tempfile::tempdir().unwrap().keep();let root=dir.join("root");let other=dir.join("outside");
            fs::create_dir(&root).unwrap();fs::create_dir(&other).unwrap();
            fs::write(root.join("a.txt"),"first").unwrap();fs::write(other.join("private.txt"),"private").unwrap();
            let state=WorkspaceState::new(root.clone());let input=root.to_string_lossy().to_string();
            let metadata=fs::metadata(root.join("a.txt")).unwrap();
            let first=capture_in_workspace(&state,&input,&["a.txt".into()]).unwrap();
            assert_eq!(first.files[0].fingerprint,format!("sha256:{:x}",Sha256::digest(b"first")));
            fs::write(root.join("a.txt"),"other").unwrap();
            fs::OpenOptions::new().write(true).open(root.join("a.txt")).unwrap()
                .set_times(fs::FileTimes::new().set_modified(metadata.modified().unwrap())).unwrap();
            let changed=capture_in_workspace(&state,&input,&["a.txt".into()]).unwrap();
            assert_ne!(first.files[0].fingerprint,changed.files[0].fingerprint);
            assert_eq!(fs::metadata(root.join("a.txt")).unwrap().len(),metadata.len());
            assert_eq!(fs::metadata(root.join("a.txt")).unwrap().modified().unwrap(),metadata.modified().unwrap());
            for invalid in ["../outside/private.txt",".git/config","a\\b","/outside","a.txt/"] {
                assert!(capture_in_workspace(&state,&input,&[invalid.into()]).is_err(),"{invalid}");
            }
            assert!(capture_in_workspace(&state,&other.to_string_lossy(),&["private.txt".into()]).is_err());
            assert!(capture_in_workspace(&state,&input,&vec!["a.txt".into();101]).is_err());
            fs::write(root.join("large"),vec![0;MAX_FILE+1]).unwrap();
            assert!(capture_in_workspace(&state,&input,&["large".into()]).is_err());
            let missing=capture_in_workspace(&state,&input,&["missing.txt".into()]).unwrap();assert_eq!(missing.files[0].fingerprint,"missing");
            state.revoke_root(&state.root().unwrap()).unwrap();
            assert!(capture_in_workspace(&state,&input,&["a.txt".into()]).is_err());
            assert_eq!(fs::read_to_string(other.join("private.txt")).unwrap(),"private");
        }
        #[cfg(windows)]
        #[test]
        fn native_cache_shared_probe_rejects_junctions_and_hardlinks() {
            let dir=tempfile::tempdir().unwrap().keep();let root=dir.join("root");let outside=dir.join("outside");
            fs::create_dir(&root).unwrap();fs::create_dir(&outside).unwrap();fs::write(outside.join("private.txt"),"private").unwrap();
            let link=root.join("junction");
            let output=crate::process_command::background_command("cmd").args(["/C","mklink","/J"])
                .arg(&link).arg(&outside).output().unwrap();
            assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
            assert!(linked(&fs::symlink_metadata(&link).unwrap()));
            let state=WorkspaceState::new(root.clone());
            assert!(capture_in_workspace(&state,&root.to_string_lossy(),&["junction/private.txt".into()]).is_err());
            fs::write(root.join("a.txt"),"local").unwrap();fs::hard_link(root.join("a.txt"),root.join("alias.txt")).unwrap();
            assert!(capture_in_workspace(&state,&root.to_string_lossy(),&["a.txt".into()]).is_err());
            assert_eq!(fs::read_to_string(outside.join("private.txt")).unwrap(),"private");
        }
        #[test]
        fn missing_parent_is_not_created_and_unauthorized_root_rejected() {
            let dir = tempfile::tempdir().unwrap();
            let other = tempfile::tempdir().unwrap();
            let state = WorkspaceState::new(dir.path().to_path_buf());
            assert!(authorized(&state, "").is_err());
            assert!(authorized(&state, &other.path().to_string_lossy()).is_err());
            let paths = vec!["absent/file.txt".into()];
            let snapshot = capture(dir.path(), &paths).unwrap();
            assert!(edit(dir.path(), snapshot, &paths, "write_file", &json!({"path":"absent/file.txt","content":"new"})).is_err());
            assert!(!dir.path().join("absent").exists());
        }
        #[cfg(unix)]
        #[test]
        fn rejects_symlink_components() {
            let dir = tempfile::tempdir().unwrap();
            std::os::unix::fs::symlink(dir.path(), dir.path().join("link")).unwrap();
            assert!(capture(dir.path(), &["link/missing".into()]).is_err());
        }
        #[cfg(windows)]
        #[test]
        fn rejects_symlinks_when_creation_is_permitted() {
            let dir = tempfile::tempdir().unwrap();
            match std::os::windows::fs::symlink_dir(dir.path(), dir.path().join("link")) {
                Ok(()) => {
                    let link = dir.path().join("link");
                    let metadata = match fs::symlink_metadata(&link) {
                        Ok(value) => value,
                        Err(error) => { eprintln!("BLOCKED: environment did not create requested symlink: {error}"); return; }
                    };
                    if !linked(&metadata) || fs::read_link(&link).is_err() {
                        eprintln!("BLOCKED: environment replaced symlink with a normal directory; no symlink validation evidence");
                        return;
                    }
                    assert!(capture(dir.path(), &["link/missing".into()]).is_err());
                },
                Err(error) if error.raw_os_error() == Some(1314) => eprintln!("symlink test unavailable: privilege not held"),
                Err(error) => panic!("{error}"),
            }
        }
    }
}
mod verification;
mod workspace;

use serde::Serialize;
use tauri::Manager;
use tauri::State;
use tauri_plugin_deep_link::DeepLinkExt;

// ══════════════════════════════════════════════════
// 文件索引命令
// ══════════════════════════════════════════════════

#[tauri::command]
async fn search_files(
    workspace: State<'_, workspace::WorkspaceState>,
    workspace_path: String,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<indexer::FileInfo>, String> {
    let workspace_path = workspace.root_for(Some(&workspace_path))?;
    tauri::async_runtime::spawn_blocking(move || indexer::search_files(
        &workspace_path.to_string_lossy(),
        &query,
        max_results.unwrap_or(50),
    )).await.map_err(|error| format!("项目文件搜索失败：{error}"))?
}

#[tauri::command]
async fn list_project_files(workspace: State<'_, workspace::WorkspaceState>, workspace_path: String, offset: usize, limit: usize, snapshot: Option<String>) -> Result<project_files::ProjectFilesPage, String> {
    let root = workspace.root_for(Some(&workspace_path))?;
    tauri::async_runtime::spawn_blocking(move || project_files::project_files(&root, offset, limit, snapshot.as_deref()))
        .await.map_err(|error| format!("项目清单失败：{error}"))?
}

#[tauri::command]
async fn list_directory_files(
    workspace: State<'_, workspace::WorkspaceState>,
    dir_path: String,
    workspace_path: Option<String>,
) -> Result<Vec<indexer::FileInfo>, String> {
    let dir_path = workspace.resolve_existing_for(workspace_path.as_deref(), &dir_path)?;
    tauri::async_runtime::spawn_blocking(move || indexer::list_directory_files(&dir_path.to_string_lossy()))
        .await.map_err(|error| format!("项目目录枚举失败：{error}"))?
}

#[tauri::command]
async fn glob_search(
    workspace: State<'_, workspace::WorkspaceState>,
    workspace_path: String,
    pattern: String,
) -> Result<Vec<indexer::FileInfo>, String> {
    let workspace_path = workspace.root_for(Some(&workspace_path))?;
    tauri::async_runtime::spawn_blocking(move || indexer::glob_search(&workspace_path.to_string_lossy(), &pattern))
        .await.map_err(|error| format!("项目路径搜索失败：{error}"))?
}

#[tauri::command]
async fn search_symbols(
    workspace: State<'_, workspace::WorkspaceState>,
    index: State<'_, indexer::IndexState>,
    query: String,
    max_results: Option<usize>,
    workspace_path: Option<String>,
) -> Result<Vec<indexer::SymbolInfo>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let index = index.inner().clone();
    tauri::async_runtime::spawn_blocking(move || index.search(&root, &query, max_results.unwrap_or(100).min(500)))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn refresh_workspace_index(
    workspace: State<'_, workspace::WorkspaceState>,
    index: State<'_, indexer::IndexState>,
    workspace_path: Option<String>,
) -> Result<indexer::IndexStatus, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let index = index.inner().clone();
    tauri::async_runtime::spawn_blocking(move || index.refresh(&root)).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn code_workspace(workspace:tauri::State<'_,crate::workspace::WorkspaceState>,index:tauri::State<'_,indexer::IndexState>,
    workspace_path:String,payload:serde_json::Value) -> Result<serde_json::Value,String> {
    let root=workspace.root_for(Some(&workspace_path))?;
    let index=index.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let directory=crate::workspace_lock::headless_app_data_dir()?.join("workspace-locks");
        let read=matches!(payload["command"].as_str(),None|Some("status"|"preview"));
        let lease=crate::workspace_lock::acquire_native(&directory,&root.to_string_lossy(),read,None)?;
        let result=code_workspace::execute(&index,&root,&payload);
        crate::workspace_lock::release_in(&directory,&lease)?;
        result
    }).await.map_err(|_| "代码智能工作线程未完成")?
}

#[tauri::command]
async fn find_symbol_references(
    workspace: State<'_, workspace::WorkspaceState>,
    index: State<'_, indexer::IndexState>,
    symbol: String,
    max_results: Option<usize>,
    workspace_path: Option<String>,
) -> Result<Vec<indexer::ReferenceInfo>, String> {
    let root = workspace.root_for(workspace_path.as_deref())?;
    let index = index.inner().clone();
    tauri::async_runtime::spawn_blocking(move || index.references(&root, &symbol, max_results.unwrap_or(200).min(1000)))
        .await.map_err(|error| error.to_string())?
}

// ══════════════════════════════════════════════════

#[derive(Serialize)]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    mode: &'static str,
    identifier: &'static str,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "CodeGhost",
        version: env!("CARGO_PKG_VERSION"),
        identifier: app_identity::IDENTIFIER,
        mode: if cfg!(debug_assertions) {
            "dev"
        } else {
            "release"
        },
    }
}

/// 免安装版不能依赖 Windows 通知注册。使用系统原生任务栏注意请求，
/// 不抢焦点，也不把任务内容交给操作系统。
#[tauri::command]
fn notify_task_attention(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .request_user_attention(Some(tauri::UserAttentionType::Informational))
        .map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // headless 入口优先：带 `run` 子命令时完全不起窗口，执行完直接退出。
    // 这样同一个可执行文件既能当桌面应用，也能当 CI / 脚本里的命令行 Agent。
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let graphical = argv.is_empty() || argv.first().is_some_and(|value| value.starts_with("codeghost://"))
        || cfg!(all(debug_assertions, target_os = "macos")) && argv.as_slice() == ["--desktop-startup-check"];
    if !graphical { cli::attach_parent_console(); }
    if argv.as_slice() == ["--portable-runtime-info"] {
        println!("{}", portable_runtime::descriptor());
        return;
    }
    if let Err(error) = portable_runtime::initialize() {
        portable_runtime::report_failure(&error, graphical);
        std::process::exit(2);
    }
    if argv.as_slice() == ["--portable-runtime-check"] {
        let mut checked = portable_runtime::descriptor();
        if checked["portable"] != true { eprintln!("当前开发程序未绑定便携运行时"); std::process::exit(2); }
        checked["verified"] = serde_json::json!(true);
        checked["scope"] = serde_json::json!("bundled-files-only");
        println!("{checked}");
        return;
    }
    if graphical || argv.as_slice() == ["--portable-webview-check"] {
        match portable_runtime::prepare_desktop(|| tauri::webview_version().map_err(|error| error.to_string())) {
            Ok(version) => {
                if !graphical {
                    println!("{}", serde_json::json!({"webviewMode": portable_runtime::descriptor()["webviewMode"], "browserVersion": version, "desktopLaunched": false}));
                    return;
                }
            },
            Err(error) => { portable_runtime::report_failure(&error, graphical); std::process::exit(2); },
        }
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("ide")) {
        std::process::exit(cli::ide::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("mcp")) {
        std::process::exit(cli::mcp::run(&argv[1..]));
    }
    #[cfg(all(feature = "native-cli-runtime", windows))]
    if matches!(argv.first().map(String::as_str), Some("chat")) {
        std::process::exit(cli::chat::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("review")) {
        std::process::exit(cli::review::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("provider")) {
        std::process::exit(cli::provider::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("usage")) {
        std::process::exit(cli::usage::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("config")) {
        std::process::exit(cli::config::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("doctor")) {
        std::process::exit(cli::doctor::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("index")) {
        std::process::exit(cli::index::run(&argv[1..]));
    }
    #[cfg(feature = "native-cli-runtime")]
    if matches!(argv.first().map(String::as_str), Some("search")) {
        std::process::exit(cli::search::run(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("video-read")) {
        std::process::exit(video_attachments::run_cli(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("binary-write")) {
        std::process::exit(binary_files::run_cli(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("checkpoint")) {
        #[cfg(feature = "native-cli-runtime")]
        if argv.get(1).map(String::as_str) != Some("--workspace") {
            std::process::exit(cli::checkpoint::run(&argv[1..]));
        }
        // 保留旧 Node/内部桥的 --workspace ... + stdin JSON 协议。
        std::process::exit(binary_files::run_checkpoint_cli(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("inspect")) {
        std::process::exit(code_intelligence::run_inspect(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("refactor")) {
        if argv.get(1).map(String::as_str) == Some("--verification-session") {
            std::process::exit(verification_session::run(&argv[2..]));
        }
        if argv.get(1).map(String::as_str) == Some("--task-safety") {
            std::process::exit(task_safety_bridge::run_cli(&argv[2..]));
        }
        std::process::exit(refactor::run_cli(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("run")) {
        std::process::exit(cli::run_headless(&argv[1..]));
    }
    if matches!(argv.first().map(String::as_str), Some("--prompt" | "-p")) {
        std::process::exit(cli::run_headless(&argv));
    }
    if matches!(argv.first().map(String::as_str), Some("--help" | "-h" | "help")) {
        print!("{}", cli::HELP_TEXT);
        std::process::exit(0);
    }
    let initial_workspace =
        std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    tauri::Builder::default()
        // 必须最先注册：系统回调启动第二个进程时，将 URL 转交给已运行的主窗口。
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            account::handle_callback_urls(app, argv);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .manage(workspace::WorkspaceState::new(initial_workspace))
        .manage(persistent_kv::PersistentKvLock::new())
        .manage(workspace_lock::WorkspaceLockState::new())
        .manage(local_tools::LocalToolState::default())
        .manage(local_file_browser::LocalBrowserState::default())
        .manage(local_tools::library::LibraryState::default())
        .manage(indexer::IndexState::default())
        .manage(refactor::RefactorState::default())
        .manage(lsp::LspState::default())
        .manage(processes::ProcessState::default())
        .manage(command_cancellation::CommandState::default())
        .manage(system_resources::ResourceState::default())
        .manage(mcp::McpState::default())
        .manage(curl_transport::CurlRequestState::default())
        .manage(http_provider_transport::HttpProviderState::default())
        // 沙箱状态此前从未注册：exec_command 每次读它都会 panic，设置页的开关一打开就崩。
        .manage(command_sandbox::CommandSandboxState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            #[cfg(feature = "native-cli-runtime")]
            if let Err(error) = cli::ide::register_runtime() { eprintln!("CodeGhost 程序定位登记：{error}"); }
            let _ = execution_log::initialize(app);
            #[cfg(windows)]
            app.manage(app_update::UpdateState::default());
            app_identity::validate_identifier(&app.config().identifier)?;
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            app.deep_link().register_all()?;
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                account::handle_callback_urls(
                    app.handle(),
                    urls.into_iter().map(|url| url.to_string()),
                );
            }
            // 沙箱默认开启（探测可用时）：防写坏的隔离应该开箱即用。
            // 探测失败时保持关闭，原因由状态接口如实带给设置页与诊断面板。
            let sandbox_default = command_sandbox::apply_default(&app.state::<command_sandbox::CommandSandboxState>());
            eprintln!("[codeghost] 命令沙箱默认状态：{}", if sandbox_default { "已开启" } else { "不可用，已关闭" });
            // 主窗口保持 Tauri 默认 WebView2 用户数据目录。实测自定义 data_directory 后，
            // 该目录下不会创建 "Local Storage"，localStorage 只存活于内存，约两秒后读取即丢失；
            // 默认目录中 http://tauri.localhost 的会话与配置可正常落盘。不要再改这里的目录。
            let main = app
                .get_webview_window("main")
                .expect("main window not found");
            #[cfg(windows)]
            {
                context_menu::install(&main)?;
                let icons = desktop_icon::DesktopIcons::default();
                icons.apply(main.hwnd()?.0 as _, main.scale_factor()?)?;
                app.manage(icons);
            }
            #[cfg(not(windows))]
            main.set_icon(app.default_window_icon().ok_or("桌面窗口缺少内嵌品牌图标")?.clone())?;
            desktop_window::show_initial(&main)?;
            #[cfg(target_os = "macos")]
            desktop_startup_check::install_timeout(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            #[cfg(target_os = "macos")]
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                desktop_startup_check::on_page_load(webview);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (webview, payload);
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Focused(false)) {
                system_voice_input::cancel_active();
            }
            #[cfg(windows)]
            if window.label() == "main" {
                if let tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } = event {
                    if let (Ok(handle), Some(icons)) = (window.hwnd(), window.try_state::<desktop_icon::DesktopIcons>()) {
                        if let Err(error) = icons.apply(handle.0 as _, *scale_factor) {
                            eprintln!("[codeghost] 窗口图标缩放失败：{error}");
                        }
                    }
                }
            }
            #[cfg(windows)]
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Destroyed => {
                        embedded_browser_native::close();
                        html_file_native::close();
                    }
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                        embedded_browser_native::hide();
                        html_file_native::hide();
                    }
                    _ => {}
                }
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                system_voice_input::cancel_active();
                execution_log::record_shutdown(window.app_handle());
                if let Some(pet) = window.app_handle().get_webview_window("companion") { let _ = pet.close(); }
            }
        })
        .invoke_handler(|invoke: tauri::ipc::Invoke| {
            let webview = invoke.message.webview_ref();
            let development = if cfg!(debug_assertions) { webview.app_handle().config().build.dev_url.as_ref() } else { None };
            let trusted = webview.url().is_ok_and(|document| ipc_access::trusted_document(&document, development));
            if !trusted || !ipc_access::allowed(webview.label(), invoke.message.command()) {
                invoke.resolver.reject("该窗口没有原生操作权限");
                return true;
            }
            #[cfg(target_os = "macos")]
            if invoke.message.command() == "codeghost_desktop_startup_ready" {
                return desktop_startup_check::complete(invoke);
            }
            #[cfg(windows)]
            if matches!(invoke.message.command(), "codeghost_update_capability" | "download_codeghost_update" | "cancel_codeghost_update" | "install_codeghost_update" | "codeghost_recovery_status" | "create_codeghost_restore_point" | "prepare_codeghost_rollback" | "export_codeghost_restore_point") {
                return app_update::invoke_handler(invoke);
            }
            #[cfg(not(windows))]
            if invoke.message.command() == "codeghost_recovery_status" {
                invoke.resolver.resolve(serde_json::json!({"supported":false,"reason":"当前平台尚无已验收的本地版本回退通道。","points":[],"unavailable":0,"retention":2,"currentSha256":null}));
                return true;
            }
            #[cfg(not(windows))]
            if matches!(invoke.message.command(), "create_codeghost_restore_point" | "prepare_codeghost_rollback" | "export_codeghost_restore_point") {
                invoke.resolver.reject("当前平台尚不支持本地版本回退，不会替换现有程序");
                return true;
            }
            #[cfg(not(windows))]
            if invoke.message.command() == "codeghost_update_capability" {
                invoke.resolver.resolve(serde_json::json!({"supported":false,"reason":"当前平台尚无已验收的自动更新通道，不会下载或安装Windows EXE。"}));
                return true;
            }
            #[cfg(not(windows))]
            if matches!(invoke.message.command(), "download_codeghost_update" | "cancel_codeghost_update" | "install_codeghost_update") {
                invoke.resolver.reject("当前平台尚不支持自动更新，不会替换现有程序");
                return true;
            }
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            system_voice_input::recognize_voice_input,
            system_voice_input::finish_voice_input,
            html_file_runtime::html_file_preview,
            embedded_browser::embedded_browser_command,
            embedded_browser_visual::embedded_browser_visual,
            local_file_browser::local_file_browser,
            desktop_companion::desktop_companion_action,
            persistent_kv::persistent_kv_get,
            persistent_kv::sync::persistent_kv_sync_snapshot,
            history_commands::history_request,
            persistent_kv::persistent_kv_compare_exchange,
            persistent_kv::guarded::persistent_kv_compare_exchange_guarded,
            persistent_kv::persistent_kv_set,
            persistent_kv::persistent_kv_remove,
            persistent_kv::persistent_kv_list,
            persistent_kv::persistent_kv_migrate_secrets,
            workspace_lock::workspace_lock_acquire,
            workspace_lock::workspace_lock_release,
            local_tools::local_tool_begin,
            local_tools::local_tool_validate,
            local_tools::local_tool_close,
            local_tools::local_tool_cancel,
            local_tools::local_tool_invalidate,
            local_tools::local_tool_pick,
            local_tools::local_tool_preview,
            local_tools::local_tool_freeze,
            local_tools::local_tool_run,
            local_tools::library::local_tool_library_begin,
            local_tools::library::local_tool_library_close,
            local_tools::library::local_tool_library_cancel,
            local_tools::library::local_tool_library_snapshot,
            local_tools::library::measurement_export::local_tool_measurements_export,
            local_tools::library::local_tool_library_register,
            local_tools::library::local_tool_library_select,
            local_tools::library::local_tool_library_pick,
            local_tools::library::local_tool_library_preflight,
            local_tools::library::local_tool_library_run,
            local_tools::library::local_tool_library_inspect,
            local_tools::library::local_tool_library_cleanup,
            local_tools::library::maintenance::local_tool_maintenance_begin,
            local_tools::library::maintenance::local_tool_maintenance_action,
            local_tools::library::maintenance::local_tool_maintenance_cancel,
            local_tools::library::maintenance::local_tool_maintenance_close,
            local_tools::library::portable::local_tool_transfer_begin,
            local_tools::library::portable::local_tool_transfer_action,
            local_tools::library::portable::local_tool_transfer_cancel,
            local_tools::library::portable::local_tool_transfer_close,
            app_info,
            notify_task_attention,
            system_resources::get_system_resources,
            system_resources::get_local_model_environment,
            system_resources::set_agent_memory_limit,
            http_provider_transport::http_provider_stream,
            http_provider_transport::abort_http_provider_fetch,
            curl_transport::curl_provider_fetch,
            curl_transport::curl_provider_stream,
            curl_transport::abort_curl_provider_fetch,
            account::open_account_login,
            account::open_account_home,
            account::open_external_https_url,
            account::open_local_preview_url,
            browsers::detect_web_browsers,
            artifact_open::open_artifact_web,
            artifact_open::open_artifact_file,
            artifact_open::open_artifact_with,
            artifact_open::reveal_artifact_file,
            account::get_account_status,
            account::logout_account,
            feedback::submit_feedback,
            attachments::read_attachment,
            video_attachments::read_video_attachment,
            attachments::read_workspace_attachment,
            attachments::write_generated_video,
            attachments::read_generated_video_preview,
            session_export::export_session_markdown,
            session_export::export_session_portable,
            session_export::read_session_markdown,
            session_export::read_session_file,
            memory_archive::export_memory_archive,
            memory_archive::export_work_profiles,
            memory_archive::read_memory_archive,
            support::run_support_diagnostics,
            support::export_support_diagnostics,
            execution_log::execution_log_status,
            execution_log::configure_execution_log,
            execution_log::append_execution_logs,
            execution_log::export_execution_logs,
            model_trace::model_trace_policy,
            model_trace::model_trace_status,
            model_trace::append_model_trace,
            model_trace::configure_model_trace,
            model_trace::export_model_trace,
            mcp_audit_export::export_mcp_audit,
            usage_export::export_usage_report,
            secrets::set_api_key,
            model_broker::get_api_key,
            model_broker::prepare_model_credential,
            model_broker::discard_model_credential,
            secrets::delete_api_key,
            secrets::list_configured_providers,
            secrets::set_mcp_headers,
            secrets::get_mcp_headers,
            secrets::delete_mcp_headers,
            secrets::set_mcp_oauth_credential,
            secrets::get_mcp_oauth_credential,
            secrets::delete_mcp_oauth_credential,
            mcp_oauth::start_mcp_oauth_callback,
            // 文件系统工具
            fs_tools::read_file,
            text_file_page::read_file_page,
            checkpoint::page::read_task_file_page,
            fs_tools::write_file,
            fs_tools::write_binary_file,
            fs_tools::list_dir,
            directory_snapshot::capture_directory_snapshot,
            tool_identity::capture_tool_identity,
            fs_tools::delete_file,
            fs_tools::remove_empty_dir,
            fs_tools::create_dir,
            fs_tools::path_exists,
            fs_tools::get_cwd,
            shell_backend::get_runtime_environment,
            command_sandbox::command_sandbox_status,
            command_sandbox::command_sandbox_set_enabled,
            fs_tools::search_content,
            fs_tools::replace_text,
            task_safety::capture_task_snapshot,
            workspace_version::workspace_code_version,
            task_safety::verify_task_snapshot,
            task_safety::guarded_task_edit,
            checkpoint::create_checkpoint,
            checkpoint::list_checkpoints,
            checkpoint::get_task_changes,
            checkpoint::review_checkpoint,
            checkpoint::restore_checkpoint,
            checkpoint::drop_checkpoint,
            processes::start_process,
            file_intent::prepare_file_action,
            file_intent::discard_file_action,
            process_intent::prepare_process_action,
            process_intent::discard_process_action,
            external_agents::external_agent,
            processes::process_status,
            processes::process_status_summaries,
            process_service::check_process_service,
            processes::process_write_stdin,
            processes::stop_process,
            processes::resize_process,
            mcp::mcp_connect,
            mcp::mcp_list_tools,
            mcp::mcp_list_servers,
            mcp::mcp_call_tool,
            mcp::mcp_prepare_call,
            mcp::mcp_discard_call,
            mcp::mcp_list_resources,
            mcp::mcp_read_resource,
            mcp::mcp_list_prompts,
            mcp::mcp_get_prompt,
            mcp::mcp_disconnect,
            // Git 工具
            git_tools::git_status,
            git_tools::git_list_files,
            git_tools::git_list_commits,
            git_tools::git_list_branches,
            git_tools::git_switch_branch,
            git_tools::git_create_branch,
            git_tools::git_delete_branch,
            git_tools::git_commit,
            git_tools::git_push,
            git_tools::push_intent::prepare_git_push,
            git_tools::push_intent::execute_prepared_git_push,
            git_tools::push_intent::discard_git_push,
            git_tools::remote::git_clone,
            git_tools::remote::git_pull,
            git_tools::git_init,
            git_tools::git_diff,
            git_tools::git_stage_file,
            git_tools::git_discard_file,
            git_tools::git_discard_unstaged_file,
            git_tools::git_diff_hunks,
            git_tools::git_accept_hunk,
            git_tools::git_reject_hunk,
            git_tools::git_create_worktree,
            git_tools::git_list_worktrees,
            git_tools::git_remove_worktree,
            // 终端工具
            terminal::exec_command,
            command_intent::prepare_command,
            command_intent::discard_command,
            shell_backend::shell_backend_prepare,
            shell_backend::shell_backend_save,
            shell_backend::shell_backend_status,
            shell_backend::shell_backend_reconcile,
            shell_backend::shell_backend_release_conflict,
            shell_backend::inspect_container_operation,
            web_fetch::web_fetch,
            tool_output::persist_tool_output,
            tool_output::read_tool_output,
            command_cancellation::cancel_command,
            shell_backend::command_exists,
            script_runtime::detect_script_runtime,
            verification::discover_project_checks,
            verification::discover_project_check_report,
            verification::detect_toolchains,
            local_components::discover_local_components,
            // 文件索引
            search_files,
            list_directory_files,
            list_project_files,
            glob_search,
            search_symbols,
            refresh_workspace_index,
            code_workspace,
            lsp::lsp_runtime,
            find_symbol_references,
            code_intelligence::code_intelligence,
            knowledge::knowledge_operation,
            refactor::refactor_operation,
            refactor::cancel_refactor,
            lsp::lsp_definition,
            lsp::lsp_references,
            lsp::lsp_diagnostics,
            lsp::lsp_disconnect_all,
            workspace::get_workspace_info,
            workspace::create_project_workspace,
            workspace::get_default_chat_workspace,
            workspace::set_workspace_root,
            workspace::authorize_workspace,
            workspace::authorize_reference_workspace,
            workspace::revoke_reference_workspace,
            run_access::begin_run_access,
            run_access::revoke_run_access,
            run_access::run_access_active,
            computer::computer_capabilities,
            computer::computer_operation,
            workspace::list_reference_workspaces,
            workspace::read_project_instructions,
            project_conventions::read_project_conventions,
            workspace::read_scoped_project_instructions,
            workspace::list_project_skills,
            workspace::read_project_skill,
            workspace::read_skill_resource,
            workspace::discover_models,
            workspace::discover_model_catalog,
            ];
            ipc_dispatch::dispatch(invoke, handler)
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
