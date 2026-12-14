import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { installGlobals } from './headless-run.mjs';
import { installNodeRuntime } from './node-command-bridge.mjs';

assert.ok(process.env.CODEGHOST_NATIVE_EXE, '必须指定本轮准确源码构建的原生EXE');
const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR || '../.dgb-local/subagent-reliability-20261125/native');
const workspace = join(evidence, `synthetic-${Date.now()}`);
await mkdir(workspace, { recursive: true });
const git = args => execFileSync('git', ['-c', 'core.hooksPath=NUL', ...args], { cwd: workspace, windowsHide: true, encoding: 'utf8' });
git(['init', '-q']);git(['config', 'user.name', 'CodeGhost验收']);git(['config', 'user.email', 'test@localhost.invalid']);
git(['config', 'core.autocrlf', 'false']);
const docs = process.env.CODEGHOST_DOCS_SCENARIO === '1';
const files = docs ? ['alpha.md', 'beta.md'] : ['alpha.cjs', 'beta.cjs'];
const before = docs ? '# Draft\n' : 'module.exports = 1;\n';
const after = docs ? '# Verified guide\n' : 'module.exports = 2;\n';
for (const file of files) await writeFile(join(workspace, file), before);
await writeFile(join(workspace, 'verify.cjs'), `const assert = require('node:assert/strict');
const fs = require('node:fs');
const files = process.argv.slice(2); const targets = files.length ? files : ${JSON.stringify(files)};
let verified = 0;
for (const file of targets) {
  const value = fs.readFileSync(file,'utf8');
  if (${JSON.stringify(docs)} && !files.length && value === ${JSON.stringify(before)}) continue;
  assert.equal(value, ${JSON.stringify(after)}); verified++;
}
assert.ok(verified > 0);
`);
await writeFile(join(workspace, 'package.json'), JSON.stringify({ scripts: { test: 'node verify.cjs' } }));
git(['add', '.']);git(['commit', '-qm', '合成并行开发基线']);
await writeFile(join(workspace, 'user-draft.txt'), '用户未提交草稿\n');
const originalIndex = await readFile(join(workspace, '.git/index'));
const originalHead = git(['rev-parse', 'HEAD']).trim();
installGlobals(workspace, true);
const runtime = installNodeRuntime(workspace, true);
const { createPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
const invoke = createPersistentKvFixture((command, args) => {
  assert.notEqual(command, 'get_api_key', '测试不得访问系统密钥');
  return runtime.invoke(command, args);
});
window.__TAURI_INTERNALS__.invoke = invoke;window.__TAURI__ = { core: { invoke } };
window.__CODEGHOST_TEST__ = true;window.__CODEGHOST_NATIVE_WORKSPACE_LOCK__ = true;
const { saveProviderOverride, saveModelRoutingConfig, getModelRoutingConfig } = await import('../src/api/providerConfig.ts');
const { runAgent } = await import('../src/api/agent.ts');
const { taskOutcome } = await import('../src/api/taskOutcome.ts');
const target = { providerId: 'oneapi', model: 'fixture-parallel' };
saveProviderOverride(target.providerId, { baseUrl: 'https://offline.invalid/v1', protocol: 'openai',
  modelCapabilities: { [target.model]: { tools: true, contextTokens: 1_000_000, maxOutputTokens: 65_536 },
    'fixture-small': { tools: true, contextTokens: 24_000, maxOutputTokens: 4096 } } });
if (docs) saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: { providerId: target.providerId, model: 'fixture-small' } });
const report = { status: 'partial', scope: '生产runAgent与真实Git Worktree/命令/回带；模型为离线SSE，不证明真实Provider或桌面验收',
  executable: process.env.CODEGHOST_NATIVE_EXE, workspace, parentRequests: 0, childRequests: 0, concurrentChildren: 0, states: [], checks: [] };
let waitingChildren = 0, releaseChildren;
const bothStarted = new Promise(resolve => { releaseChildren = resolve; });
const childStages = new Map();
function stream(content, calls = []) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content,
    ...(calls.length ? { tool_calls: calls.map((call, index) => ({ index, id: `call-${index}`, type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) } }],
    usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`,
  { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const check = (...args) => ({ name: 'exec_command', arguments: { cmd: process.execPath, args: ['verify.cjs', ...args], verification: true } });
globalThis.fetch = async (url, init) => {
  assert.ok(String(url).startsWith('https://offline.invalid/'), '测试禁止真实联网');
  const body = JSON.parse(init.body);
  const system = body.messages.find(message => message.role === 'system').content;
  if (system.includes('<subagent_execution_contract>')) {
    const contract = JSON.parse(system.match(/<subagent_execution_contract>\s*([\s\S]*?)\s*<\/subagent_execution_contract>/)[1]);
    const file = contract.paths[0];assert.ok(files.includes(file));assert.equal(contract.isolated, true);
    assert.notEqual(contract.workspacePath.replaceAll('\\','/'), workspace.replaceAll('\\','/'));
    assert.equal(body.model, docs ? 'fixture-small' : target.model);
    assert.equal(body.max_tokens ?? body.max_completion_tokens, docs ? 4096 : 65_536);
    if (docs) {
      assert.equal(contract.reasoningLevel, 'model-default');
      assert.ok(!body.tools.some(tool => tool.function.name === 'exec_command'));
    }
    report.childRequests++;
    const stage = childStages.get(file) ?? 0;childStages.set(file, stage + 1);
    if (stage === 0) {
      waitingChildren++;report.concurrentChildren = Math.max(report.concurrentChildren, waitingChildren);
      if (waitingChildren === 2) releaseChildren();
      let timer;
      try { await Promise.race([bothStarted, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('两个子任务未重叠执行')), 15000); })]); }
      finally { clearTimeout(timer);waitingChildren--; }
      return stream('', [{ name: 'read_file', arguments: { path: file } }]);
    }
    if (stage === 1) return stream('', [{ name: 'write_file', arguments: { path: file, content: after } }, ...(docs ? [] : [check(file)])]);
    return stream('声明文件已修改，范围检查已通过。');
  }
  report.parentRequests++;
  if (report.parentRequests === 1) return stream('', [{ name: 'dispatch_subagents', arguments: { tasks: files.map((file, index) => ({
    id: `writer-${index}`, title: `${docs ? '文档' : '模块'}${index}`, profile: docs ? 'docs' : 'implement', paths: [file],
    instruction: docs ? `读取并整理${file}，写成指定的合成文档内容，检查交给宿主。` : `把${file}导出值改为2；读取后修改，执行node verify.cjs ${file}独立验证，不修改其他文件。`,
  })) } }]);
  if (report.parentRequests === 2) return stream('', [check()]);
  return stream('两个模块已回带，集成检查通过。');
};
try {
  const result = await runAgent('并行修改alpha.cjs和beta.cjs的导出值为2，完成后运行集成检查', {
    ...target, apiKey: 'offline-test-key', workspacePath: workspace, mode: 'fullauto', maxIterations: 8, maxContextTokens: 1_000_000,
    useSelectedModel: true, reasoningLevel: '超高',
    allowedTools: ['read_file', 'write_file', 'exec_command', 'discover_project_checks', 'dispatch_subagents'],
    onSubAgentUpdate: (batch, task) => { report.states.push({ batch, id: task.id, status: task.status,
      ...(task.error ? { error: task.error } : {}), verification: task.result?.verification?.status }); },
  });
  assert.equal(report.concurrentChildren, 2);
  assert.equal(report.states.filter(item => item.status === 'completed').length, 2, JSON.stringify(report.states));
  assert.equal(taskOutcome(result).incomplete, false, JSON.stringify(taskOutcome(result)));
  assert.equal(result.verification?.status, 'passed');
  for (const file of files) assert.equal(await readFile(join(workspace, file), 'utf8'), after);
  assert.equal(await readFile(join(workspace, 'user-draft.txt'), 'utf8'), '用户未提交草稿\n');
  assert.deepEqual(await readFile(join(workspace, '.git/index')), originalIndex);
  assert.equal(git(['rev-parse', 'HEAD']).trim(), originalHead);
  report.checks.push(docs ? '经济文档模型实际重叠、模型无命令工具、宿主验证、隔离回带和父集成检查、原草稿与Git索引/HEAD保护' : '父原生工具分发、两子模型请求实际重叠、真实隔离写入/独立验证/patch回带、父集成验证、原草稿与Git索引/HEAD保护');
  report.status = 'passed';
} catch (error) { report.error = String(error.stack ?? error);throw error; }
finally { await writeFile(join(evidence, 'parallel-native.json'), JSON.stringify(report, null, 2)); }
console.log(JSON.stringify(report));
