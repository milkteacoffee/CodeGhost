use super::Commands;
use crate::{code_intelligence::{execute, CodeRequest}, workspace::WorkspaceState};
use serde_json::Value;

impl Commands {
    pub(in crate::js_runtime) fn code_intelligence(
        &self, workspace: Option<&WorkspaceState>, args: &Value,
    ) -> Result<Value, String> {
        if *self.stopped.lock().map_err(|_| "命令宿主状态不可用")? {
            return Err("运行已停止，拒绝索引请求".into());
        }
        let workspace = workspace.ok_or("未授权任务工作区，拒绝索引访问")?;
        let root_arg = match args.get("workspacePath") {
            None | Some(Value::Null) => None,
            Some(Value::String(value)) => Some(value.as_str()),
            _ => return Err("workspacePath 必须是字符串".into()),
        };
        let root = workspace.root_for(root_arg)?;
        let request = serde_json::from_value::<CodeRequest>(args.get("request").cloned().ok_or("缺少索引请求")?)
            .map_err(|error| format!("无效的索引请求：{error}"))?;
        execute(&self.index, &root, request)
    }
}

#[cfg(test)]
#[path = "index_query_tests.rs"]
mod tests;
