import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

// 仅本机HTTP合成模型；实际调用最终EXE、原生文件工具、JCEF与共享磁盘，不读取个人配置。
const flags = new Map();
for (let index = 2; index < process.argv.length; index += 2) flags.set(process.argv[index], process.argv[index + 1]);
for (const key of ['--binary', '--plugin-build', '--out']) assert.ok(flags.get(key), key);
const permissionMode = flags.get('--permission-mode') || 'confirm-changes';
assert.ok(['confirm-changes', 'fullauto'].includes(permissionMode), 'explicit test permission');
const output = path.resolve(flags.get('--out'));
const run = path.join(output, 'ide');
const workspace = path.join(output, 'workspace');
const local = path.join(run, 'isolated-app-data');
const data = path.join(local, 'com.codeghost.app/persistent-kv');
await mkdir(data, { recursive: true }); await mkdir(workspace, { recursive: true });
execFileSync('git', ['init', '--quiet', workspace], { windowsHide: true, timeout: 10000 });
await writeFile(path.join(workspace, 'fixture.txt.test.cjs'),
  "const test = require('node:test'); const assert = require('node:assert/strict');\n"
  + "test('independent fixture edit', () => assert.equal(require('node:fs').readFileSync('fixture.txt', 'utf8'), 'after=2\\n'));\n");
const calls = [];
const finalMarkdown = 'CONTINUED_OK：已读取PC历史，修改独立夹具文件并通过测试。\n\n'
  + '```ts\nconst ghost = "AI";\n```\n\n|项目|结果|\n|---|---|\n|本地验证|通过|\n\n'
  + '![本地图片](result.png)\n\n![本地图标](icon.svg)';
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    let raw = ''; for await (const bytes of request) { raw += bytes; assert.ok(raw.length < 500000); }
    const body = JSON.parse(raw), serialized = JSON.stringify(body.messages);
    if (serialized.includes('ENHANCE_FIXTURE')) {
      assert.equal(body.model, 'enhancement-fixture-model');
      assert.equal(body.tools?.length ?? 0, 0, '增强不能获得项目工具');
      assert.equal(serialized.includes('PC_HISTORY_ANCHOR'), false, '增强不发送会话历史');
      calls.push({ enhancement: true, model: body.model, toolCount: body.tools?.length ?? 0 });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'ENHANCED_OK：明确目标、约束和验证条件。' },
        finish_reason: 'stop' }], usage: { prompt_tokens: 32, completion_tokens: 16 } }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    const fresh = serialized.includes('NEW_CHAT_TASK');
    if (!fresh) assert.ok(serialized.includes('PC_HISTORY_ANCHOR'), '续聊请求必须携带PC原历史');
    const tools = body.messages.filter(message => message.role === 'tool');
    let delta;
    if (fresh) delta = { content: 'NEW_CHAT_OK：独立对话已执行。' };
    else if (!tools.length) delta = { tool_calls: [{ index: 0, id: 'read-before', type: 'function',
      function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' } }] };
    else if (!body.messages.some(message => message.role === 'assistant' && message.tool_calls?.some(call => call.function.name === 'replace_text'))) {
      assert.ok(JSON.stringify(tools).includes('before=1'));
      delta = { tool_calls: [{ index: 0, id: 'edit-fixture', type: 'function', function: { name: 'replace_text',
        arguments: '{"path":"fixture.txt","old_text":"before=1","new_text":"after=2"}' } }] };
    } else if (!tools.some(message => String(message.content).includes('"verification_invalidated":false'))
      && body.messages.filter(message => message.role === 'assistant' && message.tool_calls?.some(call => call.function.name === 'exec_command')).length < 3) {
      // 文件监听通知可能晚于刚完成的修改；只有真实稳定观察才能结束，最多重验三次。
      await new Promise(resolve => setTimeout(resolve, 1000));
      delta = { tool_calls: [{ index: 0, id: 'verify-fixture-' + tools.length, type: 'function', function: { name: 'exec_command',
        arguments: JSON.stringify({ cmd: process.execPath, args: ['--test', 'fixture.txt.test.cjs'], cwd: workspace,
          verification: true, timeout_secs: 30 }) } }] };
    } else {
      assert.ok(JSON.stringify(tools).includes('independent fixture edit'), '最终回复前必须包含实际测试输出');
      if (permissionMode === 'fullauto') assert.ok(tools.some(message => /"sandboxed"\s*:\s*false/.test(String(message.content))),
        '自主模式必须到达原生命令策略，不能只解禁菜单');
      delta = { content: finalMarkdown };
    }
    calls.push({ fresh, historyIncluded: serialized.includes('PC_HISTORY_ANCHOR'), toolResults: tools.length,
      toolObservations: tools,
      response: delta.content ? 'text' : delta.tool_calls[0].function.name });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = partial => response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: partial }] }) + '\n\n');
    await new Promise(resolve => setTimeout(resolve, 600));
    send({ reasoning_content: '先检查独立夹具与原会话。' });
    await new Promise(resolve => setTimeout(resolve, 180));
    send({ reasoning_content: '再验证修改和输出资源。' });
    if (delta.content) {
      const text = delta.content;
      for (const chunk of [text.slice(0, 10), text.slice(10, 55), text.slice(55)]) {
        if (chunk) send({ content: chunk });
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      delta = {};
    }
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta,
      finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 20 } }) + '\n\ndata: [DONE]\n\n');
  } catch (error) { response.writeHead(500); response.end('fixture failed'); calls.push({ error: error.message }); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
const set = async (name, value) => writeFile(path.join(data, name + '.json'), JSON.stringify(value));
await set('codeghost__sessions', { work: [{ id: 'pc-resume-fixture', title: 'PC同步会话', workspacePath: workspace,
  workspaceKind: 'project', model: 'fixture-model', status: 'done', badge: ['done', '已回复'], files: [], chips: [],
  time: '', meta: '', messages: [{ t: 'user', text: 'PC_HISTORY_ANCHOR：之前PC端说明，文件fixture.txt需要修改。' },
    { t: 'text', text: '原PC回复，等待继续处理。' }] }] });
await set('codeghost__prefs__v1', { providerId: 'qwen', model: 'fixture-model' });
await set('codeghost__provider-config__v1', { providers: { qwen: { enabled: true, models: ['fixture-model', 'enhancement-fixture-model'], baseUrl, protocol: 'openai' } } });
await set('codeghost__model-routing__v1', { strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
  cheapModel: { providerId: 'qwen', model: 'fixture-model' } });
await set('codeghost__agent-settings__v1', { hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false,
  autoVerifyAfterEdits: false, executionRoundBudget: 8, memoryRecallEnabled: false });
await set('codeghost__usage-budget__v1', {});
await writeFile(path.join(workspace, 'fixture.txt'), 'before=1\n');
await writeFile(path.join(workspace, 'result.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
await writeFile(path.join(workspace, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path fill="#54a8ef" d="M0 0h16v16H0z"/></svg>');
const env = { ...process.env, CODEGHOST_API_KEY_QWEN: 'independent-local-fixture-key', CODEGHOST_SMOKE_PERMISSION: permissionMode };
const child = spawn(process.execPath, ['plugins/jetbrains/scripts/jcef-smoke.mjs',
  '--idea-home', flags.get('--idea-home') || 'D:/Software/IDEA/IntelliJ IDEA 2026.2.0.1',
  '--plugin-build', path.resolve(flags.get('--plugin-build')), '--out', run,
  '--conversation', 'true', '--lifecycle', path.resolve(flags.get('--binary')), '--workspace', workspace],
{ env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '', stderr = '';
child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
const deadline = setTimeout(() => child.kill(), 200000);
const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
clearTimeout(deadline);
await writeFile(path.join(output, 'process.log'), stdout + stderr);
const report = { status: 'partial', permissionMode, exitCode, calls, personalDataRead: false, realProvider: false };
try {
  assert.equal(exitCode, 0, stdout + stderr);
  assert.equal(await readFile(path.join(workspace, 'fixture.txt'), 'utf8'), 'after=2\n');
  const saved = JSON.parse(await readFile(path.join(data, 'codeghost__sessions.json'), 'utf8'));
  const identity = row => row.meta ?? row;
  const original = saved.work.find(row => identity(row).id === 'pc-resume-fixture');
  assert.equal(identity(original).title, 'PC与插件同步名称');
  assert.equal(saved.work.length, 1, '新建后删除的对话不复活，PC原会话保留');
  // 分页索引只保存摘要和散列，正文必须通过同一真实CLI回读，不能在索引中搜索全文。
  const history = JSON.parse(execFileSync(path.resolve(flags.get('--binary')), ['ide', 'inspect'], {
    cwd: workspace, windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 2000000,
    env: { ...env, LOCALAPPDATA: local, APPDATA: local },
    input: JSON.stringify({ protocolVersion: 1, operation: 'history', workspace, sessionId: 'pc-resume-fixture' }) + '\n',
  }));
  assert.equal(history.success, true); assert.equal(history.data.networkRequests, 0);
  assert.equal(history.data.sessionId, 'pc-resume-fixture');
  assert.equal(history.data.title, 'PC与插件同步名称');
  assert.ok(JSON.stringify(history.data.messages).includes('PC_HISTORY_ANCHOR'));
  assert.ok(JSON.stringify(history.data.messages).includes('CONTINUED_OK'));
  assert.equal(history.data.messages.find(message => message.role === 'assistant' && message.text.includes('CONTINUED_OK')).text, finalMarkdown);
  assert.ok(history.data.messages.some(message => message.role === 'thinking' && message.text.includes('再验证修改和输出资源')));
  assert.ok(history.data.messages.some(message => message.role === 'tool-history' && message.tools?.some(tool => tool.name === 'replace_text')));
  const ide = JSON.parse(await readFile(path.join(run, 'report.json'), 'utf8'));
  assert.equal(ide.observations.find(item => item.phase === 'continue').parity, true);
  assert.equal(ide.observations.find(item => item.phase === 'continue').metricsNavigation, true);
  assert.equal(ide.observations.find(item => item.phase === 'continue').contextComposition, true);
  // JSON对象键顺序不是跨语言合同；显示顺序已由JCEF中的六行DOM独立严格验证。
  assert.deepEqual(Object.keys(history.data.context.snapshot.categories).sort(),
    ['messages', 'systemTools', 'skills', 'systemPrompt', 'mcpTools', 'other'].sort());
  assert.equal(history.data.context.basis, 'retained-history');
  assert.equal(JSON.stringify(history.data.context).includes('endpoint'), false);
  if (permissionMode === 'fullauto') {
    assert.equal(ide.observations.find(item => item.phase === 'continue').approvalCount, 0);
    assert.equal(ide.observations.find(item => item.phase === 'fresh').permission, '放手去做');
  }
  assert.equal(identity(original).lastVerification.status, 'passed', '真实执行检查与稳定文件观察都必须通过');
  assert.deepEqual(calls.slice(0, 3).map(call => call.response), ['read_file', 'replace_text', 'exec_command']);
  assert.deepEqual(calls.slice(-2).map(call => call.response), ['text', 'text']);
  assert.ok(calls.length >= 5 && calls.length <= 7);
  // 最终EXE通过真实本地协议保存独立模型、请求本机SSE并回读费用归集，不能只验证Webview模拟宿主。
  const inspect = payload => new Promise((resolve, reject) => {
    const query = spawn(path.resolve(flags.get('--binary')), ['ide', 'inspect'], { cwd: workspace, windowsHide: true,
      env: { ...env, LOCALAPPDATA: local, APPDATA: local }, stdio: ['pipe', 'pipe', 'pipe'] });
    let result = '', failure = '';
    const timer = setTimeout(() => { query.kill(); reject(new Error('增强集成查询超时')); }, 100000);
    query.stdout.on('data', bytes => { result += bytes; }); query.stderr.on('data', bytes => { failure += bytes; });
    query.once('error', error => { clearTimeout(timer); reject(error); });
    query.once('exit', code => { clearTimeout(timer); if (code !== 0) { reject(new Error(failure || result)); return; }
      try { const reply = JSON.parse(result); assert.equal(reply.success, true, result); resolve(reply.data); } catch (error) { reject(error); } });
    query.stdin.end(JSON.stringify({ protocolVersion: 1, workspace, ...payload }) + '\n');
  });
  const before = await inspect({ operation: 'configuration' });
  const enhancement = { template: '请完善目标与验收：{{prompt}}', model: { providerId: 'qwen', model: 'enhancement-fixture-model' } };
  const configured = await inspect({ operation: 'configuration', payload: { action: 'savePromptEnhancement',
    promptEnhancement: enhancement, expectedEnhancement: before.promptEnhancement } });
  assert.deepEqual(configured.current, before.current);
  assert.deepEqual(configured.promptEnhancement, enhancement);
  const enhanced = await inspect({ operation: 'workspace', payload: { action: 'enhancePrompt', prompt: 'ENHANCE_FIXTURE',
    expected: JSON.stringify([enhancement.template, enhancement.model.providerId, enhancement.model.model]) } });
  assert.equal(enhanced.text, 'ENHANCED_OK：明确目标、约束和验证条件。');
  assert.deepEqual(enhanced.model, enhancement.model); assert.equal(enhanced.networkRequests, 1);
  assert.equal(calls.filter(call => call.enhancement).length, 1, '增强只能发出一次请求');
  const ledger = JSON.parse(await readFile(path.join(data, 'codeghost__usage-ledger__v1.json'), 'utf8'));
  assert.ok(ledger.entries.some(row => row.purpose === 'enhancement' && row.model === 'enhancement-fixture-model'
    && row.requests === 1 && row.inputTokens === 32 && row.outputTokens === 16), '增强必须记入真实用量');
  assert.deepEqual((await inspect({ operation: 'configuration' })).current, before.current);
  report.enhancement = { independentModel: true, sharedConfiguration: true, singleRequest: true,
    noToolsOrHistory: true, usageRecorded: true, primaryModelUnchanged: true };
  report.status = 'passed'; report.fileModified = true; report.sharedHistoryUpdated = true;
  report.sharedHistoryReadbackMessages = history.data.messages.length;
} finally {
  server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
