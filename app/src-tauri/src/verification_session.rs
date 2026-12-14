//! A Node compatibility runtime owns one bounded verification stream per workspace.
//! Commands and version reads must see the same native watcher and runtime identity.
use crate::{refactor::RefactorRequest, workspace::WorkspaceState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    id: u64,
    request: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Discovery {
    discover: Vec<String>,
}

fn execute(
    workspace: &WorkspaceState,
    path: &str,
    writable: bool,
    request: Value,
    cancelled: &AtomicBool,
) -> Result<Value, String> {
    if request == "version" {
        let version = crate::workspace_version::version_in_workspace(workspace, path)?;
        return serde_json::to_value(version).map_err(|e| e.to_string());
    }
    if request.get("discover").is_some() {
        let query: Discovery = serde_json::from_value(request).map_err(|_| "检查发现请求无效")?;
        let changed = if query.discover.len() > 64 { vec![] } else { query.discover };
        let report = crate::verification::discover_project_check_report_in_workspace(
            workspace, Some(changed), Some(path.to_owned()), &crate::system_resources::ResourceState::default(),
        )?;
        return serde_json::to_value(report).map_err(|e| e.to_string());
    }
    if !writable {
        return Err("只读核对会话不能执行命令".into());
    }
    let RefactorRequest::RunCommand {
        cmd,
        args,
        cwd,
        timeout_secs,
        env,
        track_workspace_changes: Some(true),
    } = serde_json::from_value(request).map_err(|_| "验证请求无效")?
    else {
        return Err("仅支持跟踪工作区的验证命令".into());
    };
    let output = crate::terminal::run_command(
        workspace,
        &crate::system_resources::ResourceState::default(),
        cmd,
        args,
        cwd,
        timeout_secs,
        env,
        None,
        Some(true),
        cancelled,
        false,
    )?;
    serde_json::to_value(output).map_err(|e| e.to_string())
}

pub(crate) fn run(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    let writable = args.len() == 3 && args[2] == "--allow-write";
    if !(args.len() == 2 || writable)
        || args[0] != "--workspace"
        || !Path::new(&args[1]).is_absolute()
    {
        return 2;
    }
    let Ok(root) = Path::new(&args[1]).canonicalize() else {
        return 2;
    };
    if !root.is_dir() {
        return 2;
    }
    let workspace = WorkspaceState::new(root);
    let active = Arc::new(Mutex::new(None::<(u64, Arc<AtomicBool>)>));
    let reader = active.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        let mut previous = 0;
        loop {
            let mut bytes = Vec::new();
            if input
                .by_ref()
                .take(48 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut bytes)
                .is_err()
                || bytes.last() != Some(&b'\n')
            {
                break;
            }
            let Ok(frame) = serde_json::from_slice::<Frame>(&bytes) else {
                break;
            };
            let Ok(mut slot) = reader.lock() else { break };
            if frame.request == "cancel" {
                if let Some((id, flag)) = slot.as_ref() {
                    if *id == frame.id {
                        flag.store(true, Ordering::Release);
                    }
                }
                continue;
            }
            if slot.is_some() || frame.id <= previous {
                break;
            }
            previous = frame.id;
            let flag = Arc::new(AtomicBool::new(false));
            *slot = Some((frame.id, flag.clone()));
            if tx.try_send((frame, flag)).is_err() {
                break;
            }
        }
        // A disconnected parent must not leave a verification command running.
        if let Ok(slot) = reader.lock() {
            if let Some((_, flag)) = slot.as_ref() {
                flag.store(true, Ordering::Release);
            }
        }
    });
    for (frame, flag) in rx {
        let result = execute(&workspace, &args[1], writable, frame.request, &flag);
        let response = match result {
            Ok(data) => json!({"id":frame.id, "success":true,"data":data}),
            Err(error) => json!({"id":frame.id, "success":false,"error":error}),
        };
        if let Ok(mut slot) = active.lock() {
            *slot = None;
        } else {
            return 2;
        }
        let mut out = std::io::stdout().lock();
        if serde_json::to_writer(&mut out, &response).is_err()
            || out.write_all(b"\n").is_err()
            || out.flush().is_err()
        {
            return 2;
        }
    }
    0
}
