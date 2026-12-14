import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { connectMcpServer,callMcpTool,disconnectMcpServer } from '../api/mcp';
import { newMcpServer } from '../api/agentSettings';

test('真实本机HTTP无状态服务发现、每请求元数据、Tasks轮询与兼容隔离',async()=>{
  (globalThis as any).window=Object.assign(new EventTarget(),{__CODEGHOST_TEST__:true});
  const calls:Array<{method:string;session?:string;meta:any}>=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;const p=JSON.parse(raw);
    calls.push({method:p.method,session:req.headers['mcp-session-id'] as string|undefined,meta:p.params?._meta});
    assert.equal(req.headers['mcp-protocol-version'],'2026-07-28');
    assert.equal(p.params._meta['io.modelcontextprotocol/protocolVersion'],'2026-07-28');
    assert.deepEqual(p.params._meta['io.modelcontextprotocol/clientCapabilities'],{extensions:{'io.modelcontextprotocol/tasks':{}}});
    const result=p.method==='server/discover'?{supportedVersions:['2026-07-28'],capabilities:{tools:{},extensions:{'io.modelcontextprotocol/tasks':{}}}}
      :p.method==='tools/list'?{tools:[{name:'fixture',inputSchema:{type:'object'}}]}
      :p.method==='tools/call'?{resultType:'task',taskId:'only-task',status:'working',pollIntervalMs:250}
      :p.method==='tasks/get'?{resultType:'complete',taskId:'only-task',status:'completed',result:{content:[{type:'text',text:'finished'}]}}
      :null;
    res.writeHead(200,{'Content-Type':'application/json','Mcp-Session-Id':'must-not-reuse'});res.end(JSON.stringify({jsonrpc:'2.0',id:p.id,result}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const port=(server.address() as any).port;
    await connectMcpServer({...newMcpServer(),id:'v5-stateless',name:'fixture',transport:'http',endpoint:`http://127.0.0.1:${port}`,headers:'X-Fixture: yes',stateless:true,experimentalTasks:true});
    const result=await callMcpTool('v5-stateless','fixture',{}) as any;assert.equal(result.content[0].text,'finished');
    await disconnectMcpServer('v5-stateless');
    assert.deepEqual(calls.map(c=>c.method),['server/discover','tools/list','tools/call','tasks/get']);
    assert(calls.every(c=>c.session===undefined));
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
