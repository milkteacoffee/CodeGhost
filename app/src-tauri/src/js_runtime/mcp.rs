//! 共享 MCP handler 的运行级桥。启动外部服务和调用工具必须显式授权。
use crate::{mcp::McpState, system_resources::ResourceState, workspace::WorkspaceState};
use serde_json::{json, Value};
use std::sync::{Arc, atomic::AtomicBool};

pub(super) struct Mcp {
    state: McpState,
    resources: ResourceState,
    allow_write: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn remote_mcp_reads_shared_vault_and_refresh_writes_require_authority() {
        let id = format!("native-fixture-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = crate::secrets::delete_mcp_headers(self.0.clone());
                let _ = crate::secrets::delete_mcp_oauth_credential(self.0.clone());
            }
        }
        let _cleanup = Cleanup(id.clone());
        crate::secrets::set_mcp_headers(id.clone(), "Authorization: Bearer fixture-only".into()).unwrap();
        let fixture = tempfile::tempdir().unwrap();
        let source = format!(r#"(async()=>{{
            const headers=await invoke('get_mcp_headers',{{serverId:{id}}});
            let denied=false;try{{await invoke('set_mcp_oauth_credential',{{serverId:{id},credential:'{{"accessToken":"fixture"}}'}});}}catch{{denied=true;}}
            return JSON.stringify({{headerMatches:headers==='Authorization: Bearer fixture-only',denied}});
        }})()"#, id=json!(id));
        for allowed in [false, true] {
            let result=tauri::async_runtime::block_on(super::super::evaluate_authorized(&source,fixture.path(),None,allowed,Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
            assert_eq!(result["headerMatches"],true);
            assert_eq!(result["denied"],!allowed);
        }
        assert!(crate::secrets::get_mcp_oauth_credential(id.clone()).unwrap().is_some());
        for mode in ["headers", "oauth"] {
            let source = format!(r#"(async()=>{{
                await invoke('persistent_kv_set',{{key:'codeghost.agent-settings.v1',value:JSON.stringify({{mcpServers:[{{
                    id:{id},name:'fixture',transport:'http',endpoint:'https://fixture.invalid/mcp',headers:'',enabled:true,authMode:{mode}
                }}]}})}});
                let calls=0,authValid=true;
                globalThis.fetch=async(url,init)=>{{
                    authValid=authValid && new Headers(init.headers).get('authorization')==={expected};
                    if(init.method==='DELETE')return new Response(null,{{status:204}});
                    const r=JSON.parse(init.body);
                    if(!('id'in r))return new Response(null,{{status:202}});
                    const result=r.method==='initialize'?{{capabilities:{{tools:{{}}}}}}:r.method==='tools/list'?{{tools:[{{name:'echo',inputSchema:{{type:'object'}}}}]}}:(calls++,{{content:[{{type:'text',text:'fixture'}}]}});
                    return new Response(JSON.stringify({{jsonrpc:'2.0',id:r.id,result}}),{{headers:{{'Content-Type':'application/json','Mcp-Session-Id':'fixture'}}}});
                }};
                const result=await CodeGhostCore.nativeMcp('call','', {id},'echo',{{}},true);
                return JSON.stringify({{exitCode:result.exitCode,calls,authValid}});
            }})()"#, id=json!(id),mode=json!(mode),expected=json!(if mode=="oauth" {"Bearer fixture"} else {"Bearer fixture-only"}));
            let result=tauri::async_runtime::block_on(super::super::evaluate_authorized(&source,fixture.path(),None,true,Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
            assert_eq!(result["exitCode"],0);
            assert_eq!(result["calls"],1);
            assert_eq!(result["authValid"],true);
        }
    }

    #[test]
    fn native_mcp_bridge_requires_authority_and_runs_shared_protocol() {
        let fixture = tempfile::tempdir().unwrap();
        let data = fixture.path().join("data");
        let script = r#"require('readline').createInterface({input:process.stdin}).on('line',l=>{const r=JSON.parse(l);if(!('id'in r))return;const result=r.method==='initialize'?{capabilities:{tools:{}}}:r.method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:r.params.arguments.text}]};console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,result}))})"#;
        let request = json!({"server_id":"fixture","name":"Fixture","command":"node","args":["-e",script],"env":{},"cwd":null});
        let source = format!(r#"(async()=>{{
            const before=await invoke('mcp_list_servers');
            await invoke('mcp_connect',{{request:{request}}});
            const tools=await invoke('mcp_list_tools');
            const args={{serverId:'fixture',toolName:'echo',arguments:{{text:'鹈鹕'}}}};
            const reject=async call=>{{let refused=false;try{{await call()}}catch{{refused=true}}if(!refused)throw Error('unexpected MCP execution')}};
            await reject(()=>invoke('mcp_call_tool',args));
            const old=await invoke('mcp_prepare_call',args);
            await invoke('mcp_connect',{{request:{request}}});
            await reject(()=>invoke('mcp_call_tool',{{...args,ticket:old}}));
            const changed=await invoke('mcp_prepare_call',args);
            await reject(()=>invoke('mcp_call_tool',{{...args,ticket:changed,arguments:{{text:'changed'}}}}));
            await reject(()=>invoke('mcp_call_tool',{{...args,ticket:changed}}));
            const discarded=await invoke('mcp_prepare_call',args);
            await invoke('mcp_discard_call',{{ticket:discarded}});
            await reject(()=>invoke('mcp_call_tool',{{...args,ticket:discarded}}));
            const ticket=await invoke('mcp_prepare_call',args);
            const result=await invoke('mcp_call_tool',{{...args,ticket}});
            await reject(()=>invoke('mcp_call_tool',{{...args,ticket}}));
            await invoke('mcp_disconnect',{{serverId:'fixture'}});
            return JSON.stringify({{before,tools,result,after:await invoke('mcp_list_servers')}});
        }})()"#);
        let run = |allowed| tauri::async_runtime::block_on(super::super::evaluate_authorized(
            &source, &data, Some(fixture.path()), allowed, Arc::new(AtomicBool::new(false)), Duration::from_secs(5),
        ));
        assert!(run(false).unwrap_err().contains("只读"));
        let value = run(true).unwrap();
        assert_eq!(value["before"], json!([]));
        assert_eq!(value["tools"][0]["name"], "echo");
        assert_eq!(value["result"]["content"][0]["text"], "鹈鹕");
        assert_eq!(value["after"], json!([]));
    }
}

impl Mcp {
    pub fn new(allow_write: bool, stopped: Arc<AtomicBool>) -> Self {
        Self { state: McpState::with_cancel(stopped), resources: ResourceState::new(), allow_write }
    }

    pub fn dispatch(&self, workspace: Option<&WorkspaceState>, command: &str, raw: &str) -> Result<Value, String> {
        if raw.len() > 4 * 1024 * 1024 { return Err("MCP 参数超过 4 MiB 上限".into()); }
        let args: Value = serde_json::from_str(raw).map_err(|_| "MCP 参数不是有效 JSON")?;
        if !args.is_object() { return Err("MCP 参数必须是对象".into()); }
        let string = |key| super::argument(&args, key).map(str::to_owned);
        if matches!(command, "mcp_connect" | "mcp_prepare_call" | "mcp_call_tool" | "mcp_read_resource" | "mcp_get_prompt") && !self.allow_write {
            return Err("当前原生运行只读，未授权启动或调用外部 MCP 服务".into());
        }
        use crate::mcp::*;
        match command {
            "mcp_connect" => {
                let workspace = workspace.ok_or("未授权任务工作区，拒绝启动 MCP")?;
                let request: McpConnectRequest = serde_json::from_value(args.get("request").cloned().ok_or("缺少 MCP request")?)
                    .map_err(|_| "MCP 连接参数无效")?;
                if request.args.len() > 4096 || request.env.len() > 256 { return Err("MCP 参数数量超过安全上限".into()); }
                Ok(json!(mcp_connect_in_state(workspace, &self.state, &self.resources, request)?))
            }
            "mcp_list_tools" => Ok(json!(mcp_list_tools_in_state(&self.state)?)),
            "mcp_list_servers" => Ok(json!(mcp_list_servers_in_state(&self.state)?)),
            "mcp_list_resources" => Ok(json!(mcp_list_resources_in_state(&self.state)?)),
            "mcp_list_prompts" => Ok(json!(mcp_list_prompts_in_state(&self.state)?)),
            "mcp_read_resource" => Ok(json!(mcp_read_resource_in_state(&self.state, string("serverId")?, string("uri")?)?)),
            "mcp_get_prompt" => {
                let arguments = match args.get("arguments") {
                    None | Some(Value::Null) => None,
                    Some(value) => Some(serde_json::from_value(value.clone()).map_err(|_| "MCP 提示词参数必须是字符串键值对象")?),
                };
                Ok(json!(mcp_get_prompt_in_state(&self.state, string("serverId")?, string("promptName")?, arguments)?))
            }
            "mcp_prepare_call" => Ok(json!(prepare_call(&self.state, &string("serverId")?, &string("toolName")?, &args["arguments"])?)),
            "mcp_discard_call" => { discard_call(&self.state, &string("ticket")?)?; Ok(Value::Null) }
            "mcp_call_tool" => {
                execute_call(&self.state, string("serverId")?, string("toolName")?, args["arguments"].clone(), &string("ticket")?)
            }
            "mcp_disconnect" => { mcp_disconnect_in_state(&self.state, string("serverId")?)?; Ok(Value::Null) }
            _ => Err("未支持的 MCP 原生命令".into()),
        }
    }
}
