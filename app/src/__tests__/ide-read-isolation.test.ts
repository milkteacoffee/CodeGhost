import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const disk = new Map<string,string>([
  ['codeghost.provider-config.v1', '{"providers":{}}'],
  ['codeghost.prefs.v1', '{}'],
  ['codeghost.sessions', '{"work":[],"code":[]}'],
]);
const calls: Array<{command:string;key?:string}> = [];
let nativeHistory: ((command: string, args?: Record<string,unknown>) => unknown) | undefined;
const fixture = createPersistentKvFixture(async command => {
  if (command === 'list_configured_providers') return [];
  throw new Error('只读检查不应访问此接口：' + command);
}, disk);
Object.assign(globalThis, { window: { __CODEGHOST_TEST__:true, dispatchEvent:()=>true,
  __TAURI_INTERNALS__: { invoke: async(command:string,args?:Record<string,unknown>)=>{
    calls.push({command,key:args?.key as string|undefined});
    if (nativeHistory && ['persistent_kv_history_operation','persistent_kv_history_view','history_request'].includes(command)) return nativeHistory(command,args);
    return fixture(command,args);
  } } } });
const { nativeIdeInspect } = await import('../api/nativeHeadless');
const { codeWorkspace } = await import('../api/codeWorkspace');
const workspace='D:/isolated-fixture/read-isolation';

test('全局历史预览只展开指定会话，不初始化模型或读取其他项目正文', async () => {
  calls.length = 0;
  nativeHistory = (command, args) => {
    assert.equal(command, 'persistent_kv_history_operation');
    assert.equal((args?.request as Record<string, unknown>).action, 'sessionPreview');
    return { session: { id: 'ordinary', title: '普通对话', workspacePath: '', workspaceKind: 'default', messages: [
      { t: 'user', text: 'ORDINARY_HISTORY' }, { t: 'text', text: '完整结论' }] }, revision: 'native:preview',
      workspacePath: '', workspaceKind: 'default', canContinue: false };
  };
  try {
    const result = await nativeIdeInspect({ operation: 'workspace', workspace, payload: { action: 'sessionPreview', sessionId: 'ordinary' } });
    assert.equal(result.sessionId, 'ordinary'); assert.equal(result.workspaceKind, 'default');
    assert.equal(result.revision, 'native:preview'); assert.match(JSON.stringify(result.messages), /ORDINARY_HISTORY/);
    assert.ok(calls.every(item => item.command === 'persistent_kv_history_operation'));
  } finally { nativeHistory = undefined; }
});

test('原生原文分片复用sessionPreview与history/read，拒绝跨项目和陈旧修订且不初始化凭据', async () => {
  const { verificationDigest } = await import('../api/verificationIdentity');
  const digest = 'd'.repeat(64), revision = 'native:' + 'e'.repeat(64);
  const session = { id: 'source-one', workspacePath: workspace, messages: [{ t: 'text', id: 'source-message', historyRef: {
    sessionId: 'source-one', page: 'a'.repeat(64), digest, position: 0, index: 0,
  } }] };
  const sourceId = `${verificationDigest(session.id)}:0:${digest}`;
  const payload = { action: 'sessionPreview', sessionId: session.id, revision, sourceId, sourceIndex: 0, offset: 0 };
  nativeHistory = (command, args) => {
    if (command === 'persistent_kv_history_operation') return { session, revision };
    assert.equal(command, 'history_request'); assert.equal(args?.operation, 'read');
    assert.deepEqual(args?.args, { workspacePath: workspace, sessionId: session.id, sourceId, offset: 0 });
    return { sourceId, content: '保留的原文', offset: 0, totalChars: 5, nextOffset: null, trust: 'fixture' };
  };
  try {
    calls.length = 0;
    const result = await nativeIdeInspect({ operation: 'workspace', workspace, payload });
    assert.equal(result.content, '保留的原文'); assert.equal(result.networkRequests, 0);
    assert.deepEqual(calls.map(item => item.command), ['persistent_kv_history_operation', 'history_request']);
    const before = calls.length;
    await assert.rejects(nativeIdeInspect({ operation: 'workspace', workspace, payload: { ...payload, revision: 'old' } }), /修订已变化/);
    await assert.rejects(nativeIdeInspect({ operation: 'workspace', workspace: workspace + '-other', payload }), /宿主当前项目/);
    assert.equal(calls.slice(before).some(item => item.command === 'history_request'), false);
    assert.ok(!calls.some(item => /configured_providers|migrate_secrets|persistent_kv_list/.test(item.command)));
  } finally { nativeHistory = undefined; }
});

test('插件只读配置仅加载供应商与偏好，不全量装载历史和记忆或迁移凭据', async()=>{
  for (const payload of [undefined,{action:'read'}]) {
    calls.length=0;
    const result=await nativeIdeInspect({operation:'configuration',workspace,payload});
    assert.equal(result.networkRequests,0);
    assert.deepEqual(calls.filter(item=>item.command==='persistent_kv_get').map(item=>item.key).sort(),
      ['codeghost.prefs.v1','codeghost.provider-config.v1']);
    assert.ok(!calls.some(item=>item.command==='persistent_kv_list'||item.command==='persistent_kv_migrate_secrets'));
  }
});
test('空历史和同步探针不依赖初始化、模型或凭据迁移',async()=>{
  calls.length=0;
  await nativeIdeInspect({operation:'sessions',workspace});
  await nativeIdeInspect({operation:'sync',workspace});
  assert.equal(calls.filter(item=>item.command==='persistent_kv_history_view').length,2);
  assert.ok(!calls.some(item=>item.command==='persistent_kv_get'&&item.key==='codeghost.sessions'));
  assert.ok(!calls.some(item=>/list_configured|migrate_secrets|persistent_kv_list/.test(item.command)));
});
test('共享代码智能原生传输保留项目和操作，不吞掉宿主失败',async()=>{
  await assert.rejects(codeWorkspace(workspace,{command:'status'}),/只读检查不应访问此接口：code_workspace/);
});

test('单会话历史使用定向只读入口，消息与原项目绑定保持一致',async()=>{
  disk.set('codeghost.sessions',JSON.stringify({work:[{id:'history-one',title:'读取目标',workspacePath:workspace,messages:[{t:'user',text:'目标正文'}]}]}));
  calls.length=0;
  const result=await nativeIdeInspect({operation:'history',workspace,sessionId:'history-one'});
  assert.ok('messages' in result);if(!('messages' in result))return;
  assert.equal(result.messages[0].text,'目标正文');
  assert.ok(calls.some(item=>item.command==='persistent_kv_history_view'));
  assert.ok(!calls.some(item=>item.command==='persistent_kv_get'&&item.key==='codeghost.sessions'));
});

test('完整历史管理的原生修订不触发全库初始化，目标事务失败原样返回',async()=>{
  const operations: unknown[]=[];
  nativeHistory=(command,args)=>{ assert.equal(command,'persistent_kv_history_operation');assert.equal(args?.workspace,workspace);
    operations.push(args?.request);if((args?.request as {title?:string})?.title==='过期')throw Error('会话已变化，请刷新后重试');
    return {sessions:[],revision:'native:target'}; };
  try {
    calls.length=0;
    for(const action of [{action:'sessionList'},{action:'sessionInfo',sessionId:'one'},
      {action:'sessionRename',sessionId:'one',revision:'native:target',title:'新名称'},
      {action:'sessionDelete',sessionId:'one',revision:'native:target'}]){
      await nativeIdeInspect({operation:'workspace',workspace,payload:action});
    }
    assert.equal(operations.length,4);
    await assert.rejects(nativeIdeInspect({operation:'workspace',workspace,payload:{action:'sessionRename',revision:'native:target',title:'过期'}}),/会话已变化/);
    assert.ok(calls.every(item=>item.command==='persistent_kv_history_operation'));
  } finally {nativeHistory=undefined;}
});

test('原生分支只提交新会话，不能误取投影中的其他旧会话作为分支',async()=>{
  const session={id:'one',title:'原会话',workspacePath:workspace,model:'fixture',status:'done',badge:['done','完成'],time:'',meta:'',chips:[],files:[],
    messages:[{t:'user',id:'user-one',text:'需求'},{t:'agent',text:'完成'}]};
  let written: Record<string,unknown> | undefined;
  nativeHistory=(command,args)=>{
    if(command==='persistent_kv_history_view')return JSON.stringify({projection:'read-only',work:[session,{...session,id:'other',messages:undefined}],nativeRevisions:{one:'native:target',other:'native:other'}});
    written=args?.request as Record<string,unknown>;return {};
  };
  try {
    const result=await nativeIdeInspect({operation:'workspace',workspace,payload:{action:'sessionFork',sessionId:'one',revision:'native:target'}});
    const fork=written?.fork as typeof session;
    assert.ok(fork && !['one','other'].includes(fork.id));assert.equal(result.sessionId,fork.id);
    assert.equal(fork.messages[0].text,'需求');
    written=undefined;
    const exported=await nativeIdeInspect({operation:'workspace',workspace,payload:{action:'sessionExport',sessionId:'one',revision:'native:target'}});
    assert.match(String(exported.content),/原会话/);assert.equal(written,undefined);
  } finally {nativeHistory=undefined;}
});

test('旧FNV修订兼容写入保留CAS',async()=>{
  const {ideSessionRevision}=await import('../api/ideWorkspace');
  const source={id:'legacy',title:'旧历史',workspacePath:workspace,status:'done' as const,messages:[],model:'fixture',badge:['done','完成'] as [string,string],time:'',meta:'',chips:[],files:[]};
  disk.set('codeghost.sessions',JSON.stringify({work:[source]}));
  await nativeIdeInspect({operation:'workspace',workspace,payload:{action:'sessionRename',sessionId:source.id,revision:ideSessionRevision(source),title:'兼容后的名称'}});
  assert.equal(JSON.parse(disk.get('codeghost.sessions')!).work[0].title,'兼容后的名称');
});

test('旧原生投影缺少单条修订时同步探针回退旧修订',async()=>{
  const {inspectIdeSync}=await import('../api/ideSync');
  const {ideSessionRevision}=await import('../api/ideWorkspace');
  const current={id:'one',workspacePath:workspace,status:'done',messages:[]};
  const result=await inspectIdeSync(workspace,'one',async key=>key==='codeghost.sessions'?JSON.stringify({work:[current],nativeRevisions:{}}):null);
  assert.equal(result.sessionRevision,ideSessionRevision(current as never));
});
