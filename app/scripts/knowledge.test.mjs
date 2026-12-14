import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installGlobals } from './headless-run.mjs';
const evidence = fileURLToPath(new URL('../../.dgb-local/knowledge-layer-20261028/fixtures/', import.meta.url));
fs.mkdirSync(evidence, { recursive: true });
const root = fs.mkdtempSync(path.join(evidence, 'unit-'));
installGlobals(root, true); window.__CODEGHOST_TEST__ = true;
const original = window.__TAURI_INTERNALS__.invoke;
const calls = [];
const revision = { workspaceIdentity: 'workspace-hash', directoryIdentity: 'directory-hash', fileIdentity: 'file-hash', sha256: 'content-hash', modifiedNs: '1' };
const base = { path: '.codeghost/knowledge/fixture.md', title: '架构', category: 'decision', content: '原文', revision, metadataInferred: false };
const native = async (command, args) => {
  if (command !== 'knowledge_operation') return original(command, args);
  calls.push(args);
  switch (args.request.operation) {
    case 'prepare': return { path: base.path };
    case 'create': return { status: 'saved', document: { ...base, ...args.request.draft } };
    case 'update': return { status: 'conflict', latest: base, error: '文件已变化' };
    case 'read': return base;
    case 'list': return { items: [base], total: 1, returned: 1, omitted: 0, offset: 0, nextOffset: null, skipped: [], note: 'fixture' };
    case 'search': return { items: [], total: 0, returned: 0, omitted: 0, sourceFiles: 1, ignored: 0, skipped: [], omittedTerms: 0, note: 'fixture' };
    default: throw Error('unexpected request');
  }
};
window.__TAURI_INTERNALS__.invoke = native; window.__TAURI__.core.invoke = native;
const knowledge = await import('../src/api/knowledge.ts');
const editor = await import('../src/api/knowledgeEditor.ts');
const { extractKnowledgeCandidates } = await import('../src/api/knowledgeCandidates.ts');
const { executeTool, isReadOnlyTool, isHighRiskTool } = await import('../src/api/tools.ts');
const { needsApproval } = await import('../src/api/agentTypes.ts');
const { HEADLESS_READ_ONLY_TOOLS, HEADLESS_WRITE_TOOLS } = await import('../src/api/headless.ts');
const { subAgentToolset } = await import('../src/api/subAgentTools.ts');
const { checkpointTargets, requiresWorkspaceVerification } = await import('../src/api/agentCommandPolicy.ts');
const { AGENT_TOOL_DEFINITIONS } = await import('../src/api/toolSchemas.ts');
const args = { title: '知识候选', category: 'decision', content: '长期有效的约定' };

test('知识读写API绑定显式工作区，更新透传原始指纹而非猜测', async () => {
  assert.throws(() => knowledge.listKnowledge(''), /选择项目/);
  await knowledge.listKnowledge(root, 0); await knowledge.searchKnowledge(root, '架构'); await knowledge.readKnowledge(root, base.path);
  const result = await knowledge.saveKnowledge(root, args, base);
  assert.equal(result.status, 'conflict');
  assert.deepEqual(calls.at(-1).request.expected, revision);
  assert.ok(calls.every(call => call.workspacePath === root));
});
test('知识写入一次性批准不能伪造、复用、跨工作区或更换正文', async () => {
  const count = () => calls.filter(call => call.request.operation === 'create').length;
  const before = count();
  assert.equal((await executeTool({ name: 'write_knowledge', arguments: args }, { workspacePath: root })).success, false);
  assert.equal(count(), before);
  const plan = await knowledge.prepareKnowledgeWrite(args, root);
  assert.throws(() => knowledge.approveKnowledgeWrite({ ...plan }), /当前待确认/);
  knowledge.approveKnowledgeWrite(plan);
  assert.equal((await knowledge.executeKnowledgeWrite(args, root, plan)).status, 'saved');
  await assert.rejects(knowledge.executeKnowledgeWrite(args, root, plan), /逐次确认/);
  const altered = await knowledge.prepareKnowledgeWrite(args, root); knowledge.approveKnowledgeWrite(altered);
  await assert.rejects(knowledge.executeKnowledgeWrite({ ...args, content: '篡改' }, root, altered), /逐次确认/);
  const foreign = await knowledge.prepareKnowledgeWrite(args, root); knowledge.approveKnowledgeWrite(foreign);
  await assert.rejects(knowledge.executeKnowledgeWrite(args, root + '-foreign', foreign), /逐次确认/);
  assert.equal(count(), before + 1);
});
test('候选参数拒绝附加授权、无效分类、空正文和超限，不提前写盘', () => {
  for (const patch of [{ approved: true }, { category: 'other' }, { title: ' bad' }, { title: 'a\nb' }, { content: '' }, { content: '\0' }, { content: 'x'.repeat(128 * 1024) }]) {
    assert.throws(() => knowledge.knowledgeDraft({ ...args, ...patch }));
  }
  assert.deepEqual(knowledge.knowledgeDraft(args), args);
});
test('知识工具分类与CLI子任务权限只收紧，不把知识当编程验证成果', () => {
  for (const name of ['search_knowledge', 'read_knowledge']) {
    assert.ok(isReadOnlyTool(name)); assert.ok(HEADLESS_READ_ONLY_TOOLS.includes(name)); assert.ok(subAgentToolset(false).includes(name));
  }
  assert.ok(isHighRiskTool('write_knowledge'));
  for (const policy of ['plan', 'autoedit', 'fullauto']) assert.ok(needsApproval('write_knowledge', policy));
  assert.ok(!HEADLESS_WRITE_TOOLS.includes('write_knowledge'));
  assert.ok(!subAgentToolset(true).includes('write_knowledge'));
  assert.deepEqual(checkpointTargets({ name: 'write_knowledge', arguments: args }), []);
  assert.equal(requiresWorkspaceVerification('write_knowledge'), false);
  assert.equal(new Set(AGENT_TOOL_DEFINITIONS.map(tool => tool.name)).size, AGENT_TOOL_DEFINITIONS.length);
  assert.equal(AGENT_TOOL_DEFINITIONS.filter(tool => tool.name.endsWith('_knowledge')).length, 3);
});
test('知识检索和读取每次执行，不借用旧文件缓存身份', async () => {
  const before = calls.length;
  for (let index = 0; index < 2; index++) {
    assert.ok((await executeTool({ name: 'search_knowledge', arguments: { query: '架构' } }, { workspacePath: root })).success);
    assert.ok((await executeTool({ name: 'read_knowledge', arguments: { path: base.path } }, { workspacePath: root })).success);
  }
  assert.equal(calls.length - before, 4);
});
test('冲突保留完整草稿与最新版本，明确重基准不自动保存', () => {
  const start = editor.editKnowledgeDraft(editor.openKnowledgeEditor(base), { content: '本地草稿' });
  const latest = { ...base, content: '外部版本', revision: { ...revision, sha256: 'new-hash' } };
  const conflict = editor.knowledgeSaveCompleted(start, { status: 'conflict', latest, error: '冲突' });
  assert.equal(conflict.draft.content, '本地草稿'); assert.equal(conflict.conflict.latest.content, '外部版本');
  editor.rememberKnowledgeDraft(root, conflict); assert.equal(editor.restoreKnowledgeDraft(root), conflict);
  const rebased = editor.rebaseKnowledgeDraft(conflict);
  assert.equal(rebased.base.content, '外部版本'); assert.equal(rebased.draft.content, '本地草稿'); assert.equal(rebased.dirty, true);
  const saved = editor.knowledgeSaveCompleted(rebased, { status: 'saved', document: { ...latest, content: '合并正文' } });
  assert.equal(saved.dirty, false); assert.equal(saved.draft.content, '合并正文');
  editor.rememberKnowledgeDraft(root, saved); assert.equal(editor.restoreKnowledgeDraft(root).draft.content, '');
  assert.throws(() => editor.rebaseKnowledgeDraft({ ...start, conflict: { latest: null, error: '已删除' } }), /已删除/);
});
test('知识候选只来自用户明确长期结论，敏感和疑问内容跳过', () => {
  const messages = [
    { role: 'user', text: '架构决策：将持久化与界面分离，保证命令行复用。\n项目约定：所有错误必须显示可操作原因。' },
    { role: 'assistant', text: '架构决策：模型猜测项目采用远程数据库。' },
    { role: 'user', text: '架构决策：是否应该改用远程数据库？\n踩坑经验：api_key=fixture-secret-123不要共享。\n项目约定：临时路径C:\\Users\\fixture不用保存。' },
    { role: 'tool', text: '踩坑经验：这是工具临时日志。' },
  ];
  const result = extractKnowledgeCandidates(messages);
  assert.equal(result.items.length, 2); assert.equal(result.skipped, 3);
  assert.ok(result.items.every(item => !/fixture-secret|模型猜测|临时日志/.test(item.content)));
  assert.equal(extractKnowledgeCandidates([...messages, messages[0]]).items.length, 2);
});
test('候选扫描和展示省略显式计数，提取零存储调用', () => {
  const before = calls.length;
  const result = extractKnowledgeCandidates(Array.from({ length: 210 }, (_, index) => ({ role: 'user', text: '领域概念：可复用的业务定义编号' + index })));
  assert.equal(result.scannedMessages, 200); assert.equal(result.omittedMessages, 10);
  assert.equal(result.total, 200); assert.equal(result.items.length, 8); assert.equal(result.omitted, 192); assert.equal(calls.length, before);
});
test('明确重基准保留远端独改字段，同字段正文仍需人工合并', () => {
  const state = editor.editKnowledgeDraft(editor.openKnowledgeEditor(base), { content: '本地正文' });
  const latest = { ...base, title: '外部新标题', category: 'convention', content: '外部正文' };
  const conflict = editor.knowledgeSaveCompleted(state, { status: 'conflict', latest, error: '冲突' });
  const rebased = editor.rebaseKnowledgeDraft(conflict);
  assert.equal(rebased.draft.title, '外部新标题'); assert.equal(rebased.draft.category, 'convention');
  assert.equal(rebased.draft.content, '本地正文'); assert.equal(rebased.base.content, '外部正文');
});
test('Node桥拒绝所有知识写入通道，包括普通文件写替删', async () => {
  const { createCommandBridge } = await import('./node-command-bridge.mjs');
  const bridge = createCommandBridge({ workspace: root, allowWrite: true });
  fs.mkdirSync(path.join(root, '.codeghost', 'knowledge'), { recursive: true });
  const target = path.join(root, '.codeghost', 'knowledge', 'protected.md'); fs.writeFileSync(target, '原文');
  for (const command of ['write_file', 'write_binary_file', 'replace_text', 'delete_file', 'create_dir']) {
    const result = await bridge.invoke(command, { path: '.codeghost/knowledge/protected.md', content: '改动', old_text: '原文', new_text: '改动' });
    assert.equal(result.success, false); assert.match(result.error, /知识/); assert.equal(fs.readFileSync(target, 'utf8'), '原文');
  }
  const result = await bridge.invoke('knowledge_operation', { workspacePath: root, request: { operation: 'create', draft: args } });
  assert.equal(result.success, false); assert.match(result.error, /禁止写入/);
});

function agentFixture(mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/knowledge-approval-agent.mjs', import.meta.url)), root, mode],
      { cwd: fileURLToPath(new URL('..', import.meta.url)), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let summary; let output = '';
    const timer = setTimeout(() => { child.kill(); reject(Error('knowledge fixture timeout')); }, 60000);
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; }); child.on('message', message => { summary = message; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); code || !summary ? reject(Error(output)) : resolve(summary); });
  });
}
for (const mode of ['fullauto', 'approve-all', 'hook-allow', 'hook-rewrite', 'reject', 'deny-knowledge', 'deny-files', 'readonly', 'no-handler']) {
  test('真实Agent循环知识审批边界（显式Provider夹具）：' + mode, async () => {
    const result = await agentFixture(mode);
    const saved = ['fullauto', 'approve-all', 'hook-allow'].includes(mode);
    assert.equal(result.writes, saved ? 2 : 0, JSON.stringify(result));
    assert.equal(result.approvals, mode === 'reject' ? 1 : ['fullauto', 'approve-all', 'hook-allow', 'hook-rewrite'].includes(mode) ? 2 : 0, JSON.stringify(result));
    assert.equal(result.updates.filter(update => update.success).length, saved ? 2 : 0, JSON.stringify(result));
    if (mode.startsWith('hook-')) assert.ok(result.hooks >= 2);
    if (mode === 'reject') assert.equal(result.fetches, 1, '拒绝后立即停止，不继续请求模型绕过');
  });
}
after(() => {
  const actual = fs.realpathSync(root); const parent = fs.realpathSync(evidence);
  assert.equal(path.dirname(actual), parent); assert.ok(path.basename(actual).startsWith('unit-'));
  fs.rmSync(actual, { recursive: true, force: false });
});
