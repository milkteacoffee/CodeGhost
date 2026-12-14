use crate::{execution_mode::ExecutionMode, processes::ProcessState, workspace::WorkspaceState};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Start {
        cmd: String,
        args: Vec<String>,
        cwd: Option<String>,
        pty: Option<bool>,
        rows: Option<u16>,
        cols: Option<u16>,
        workspace_path: Option<String>,
    },
    Input {
        process_id: String,
        input: String,
        append_newline: Option<bool>,
    },
    Resize {
        process_id: String,
        rows: u16,
        cols: u16,
    },
}

#[derive(PartialEq)]
struct Binding {
    mode: Option<ExecutionMode>,
    root: same_file::Handle,
    directory: Option<same_file::Handle>,
    digest: String,
}

fn bind(
    workspace: &WorkspaceState,
    mode: Option<ExecutionMode>,
    action: Action,
) -> Result<Binding, String> {
    let ws = workspace.for_execution(mode);
    if ws.is_read_only() {
        return Err("只读任务禁止操作进程".into());
    }
    let bytes = serde_json::to_vec(&action).map_err(|_| "无法固定进程参数")?;
    if bytes.len() > 1024 * 1024 {
        return Err("进程参数超过上限".into());
    }
    let (root, directory) = match action {
        Action::Start {
            cwd,
            workspace_path,
            ..
        } => {
            let path = workspace_path.as_deref();
            let root = ws.root_for(path)?;
            let dir = match cwd {
                Some(value) => ws.resolve_existing_for(path, &value)?,
                None => root.clone(),
            };
            if !dir.is_dir() {
                return Err("进程目录无效".into());
            }
            (
                root,
                Some(same_file::Handle::from_path(dir).map_err(|_| "无法固定进程目录")?),
            )
        }
        Action::Input { .. } | Action::Resize { .. } => {
            if mode.is_some() && ws.commands_require_sandbox() {
                return Err("缺少本轮进程控制授权".into());
            }
            (ws.root()?, None)
        }
    };
    Ok(Binding {
        mode,
        root: same_file::Handle::from_path(root).map_err(|_| "无法固定项目身份")?,
        directory,
        digest: crate::container_journal::digest(&bytes),
    })
}

#[derive(Default)]
pub(crate) struct Registry(Mutex<HashMap<[u8; 32], (Instant, Binding)>>);

impl Registry {
    fn issue(
        &self,
        workspace: &WorkspaceState,
        mode: Option<ExecutionMode>,
        action: Action,
    ) -> Result<String, String> {
        let binding = bind(workspace, mode, action)?;
        let mut entries = self.0.lock().map_err(|_| "进程凭据不可用")?;
        let now = Instant::now();
        entries.retain(|_, (deadline, _)| *deadline > now);
        if entries.len() >= 64 {
            return Err("进程操作等待确认过多".into());
        }
        let mut key = [0; 32];
        getrandom::fill(&mut key).map_err(|_| "无法生成进程凭据")?;
        entries.insert(key, (now + Duration::from_secs(600), binding));
        Ok(key.iter().map(|b| format!("{b:02x}")).collect())
    }

    pub(crate) fn consume(
        &self,
        ws: &WorkspaceState,
        ticket: &str,
        mode: Option<ExecutionMode>,
        action: Action,
    ) -> Result<(), String> {
        let (deadline, approved) = self
            .0
            .lock()
            .map_err(|_| "进程凭据不可用")?
            .remove(&crate::run_access::parse_key(ticket)?)
            .ok_or("进程凭据已失效")?;
        if deadline <= Instant::now() || approved != bind(ws, mode, action)? {
            return Err("进程操作、工作目录或授权已变化，请重新确认".into());
        }
        Ok(())
    }
}

#[tauri::command]
pub fn prepare_process_action(
    workspace: tauri::State<'_, WorkspaceState>,
    state: tauri::State<'_, ProcessState>,
    execution_mode: Option<ExecutionMode>,
    action: Action,
) -> Result<String, String> {
    state.actions.issue(&workspace, execution_mode, action)
}

#[tauri::command]
pub fn discard_process_action(
    state: tauri::State<'_, ProcessState>,
    ticket: String,
) -> Result<(), String> {
    state
        .actions
        .0
        .lock()
        .map_err(|_| "进程凭据不可用")?
        .remove(&crate::run_access::parse_key(&ticket)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn process_ticket_is_single_use_and_bound_to_run_input_and_operation() {
        let dir = tempfile::tempdir().unwrap();
        let ws = WorkspaceState::new(dir.path().into());
        let registry = Registry::default();
        let input = |text: &str| Action::Input {
            process_id: "first".into(),
            input: text.into(),
            append_newline: Some(true),
        };
        let issue = || registry.issue(&ws, None, input("original")).unwrap();
        let ticket = issue();
        assert!(registry
            .consume(&ws, &ticket, None, input("other"))
            .is_err());
        assert!(registry
            .consume(&ws, &ticket, None, input("original"))
            .is_err());
        assert!(registry
            .consume(
                &ws,
                &issue(),
                None,
                Action::Resize {
                    process_id: "first".into(),
                    rows: 20,
                    cols: 80
                }
            )
            .is_err());
        assert!(registry
            .consume(&ws, &issue(), None, input("original"))
            .is_ok());
        let grant = ws
            .begin_run_access(&crate::run_access::RunAccessRequest {
                workspace_path: dir.path().to_string_lossy().into(),
                run_id: "test".into(),
                execution_mode: ExecutionMode::Fullauto,
                access_scope: "project".into(),
                read_only: false,
                computer: false,
                computer_target: None,
            })
            .unwrap();
        let mode = Some(ExecutionMode::Authorized {
            key: crate::run_access::parse_key(&grant).unwrap(),
            read_only: false,
        });
        let ticket = registry.issue(&ws, mode, input("original")).unwrap();
        ws.revoke_run_access(&grant).unwrap();
        assert!(registry
            .consume(&ws, &ticket, mode, input("original"))
            .is_err());
    }
}
