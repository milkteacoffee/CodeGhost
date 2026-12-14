import assert from 'node:assert/strict';
import { inspectIdeWorkspace, type IdeInspectionDependencies } from '../api/ideInspection';
import type { Session } from '../data/types';

const workspace = 'D:/fixture/project';
const session = (id: string, path = workspace, extra: Partial<Session> = {}) => ({
  id, workspacePath: path, title: '项目历史', updatedAt: '2026-11-18T01:00:00Z',
  messages: [{ t: 'user', text: '原始指令' }, { t: 'agent', text: '已完成' }], ...extra,
} as Session);
let sessions = [session('local'), session('other', 'D:/fixture/project-other'), session('archived', workspace, { archivedAt: '2026-11-18' })];
const raw = new Map<string, string>();
const deps: IdeInspectionDependencies = {
  read: async key => key === 'codeghost.sessions' ? JSON.stringify({ work: sessions }) : raw.get(key) ?? null,
  configuredModels: id => { assert.equal(id, 'fixture-relay'); return ['model-a', 'model-a', 'model-b']; },
};
const listing = await inspectIdeWorkspace({ operation: 'sessions', workspace: 'd:\\fixture\\project\\' }, deps);
assert.deepEqual('sessions' in listing && listing.sessions.map(item => item.id), ['local']);
assert.equal(listing.networkRequests, 0);
for (const id of ['other', 'archived', 'missing', '../local']) {
  await assert.rejects(inspectIdeWorkspace({ operation: 'history', workspace, sessionId: id }, deps));
}
await assert.rejects(inspectIdeWorkspace({ operation: 'sessions', workspace: '../relative' }, deps));
sessions = [session('local'), session('local')];
await assert.rejects(inspectIdeWorkspace({ operation: 'sessions', workspace }, deps), /重复/);
await assert.rejects(inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'local' }, deps), /不存在/);
sessions = [session('local', workspace, { messages: Array.from({ length: 80 }, (_, index) => ({ t: index % 2 ? 'agent' : 'user', text: '消息 ' + index })) })];
const seen: number[] = [];
let before: number | undefined;
do {
  const page = await inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'local', before }, deps);
  assert.ok('messages' in page);
  assert.ok(page.messages.length <= 30);
  assert.ok(page.messages.reduce((size, message) => size + message.text.length, 0) <= 48000);
  seen.unshift(...page.messages.map(message => message.sourceIndex));
  before = page.before ?? undefined;
} while (before !== undefined);
assert.deepEqual(seen, Array.from({ length: 80 }, (_, index) => index));
for (const cursor of [-1, 81, 1.2, Number.NaN]) {
  await assert.rejects(inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'local', before: cursor }, deps), /分页/);
}
sessions = [session('local', workspace, { messages: [
  { t: 'agent', text: '内容', contextMessages: [{ role: 'assistant', content: 'HIDDEN_NATIVE_STATE' }] },
  { t: 'thinking', thinking: '可展示摘要' },
  { t: 'tools', rows: [{ icon: 'read', path: 'src/test.ts', text: 'read_file：成功' }] },
  { t: 'steps', steps: [{ s: 'done', text: '已检查' }] },
  { t: 'agent', text: 'Authorization: Bearer example-secret-123456' },
] })];
const safe = await inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'local' }, deps);
assert.ok(!JSON.stringify(safe).includes('HIDDEN_NATIVE_STATE'));
assert.ok(!JSON.stringify(safe).includes('example-secret-123456'));
assert.ok('messages' in safe && safe.messages.some(message => message.text === '可展示摘要'));
assert.ok('messages' in safe && safe.messages.some(message => message.text === '已检查'));
sessions = [session('local', workspace, { messages: [{ t: 'agent', text: '中'.repeat(60000) }] })];
const large = await inspectIdeWorkspace({ operation: 'history', workspace, sessionId: 'local' }, deps);
assert.ok('messages' in large && large.messages[0].truncated && large.messages[0].text.length === 48000);
assert.ok(Buffer.byteLength(JSON.stringify(large)) < 512 * 1024);
sessions = Array.from({ length: 105 }, (_, index) => session('local-' + index));
const capped = await inspectIdeWorkspace({ operation: 'sessions', workspace }, deps);
assert.ok('sessions' in capped && capped.sessions.length === 100 && capped.omittedSessions === 5);
raw.set('codeghost.prefs.v1', JSON.stringify({ providerId: 'fixture-relay', model: 'model-b', apiKey: 'NEVER_PROJECT_SECRETS' }));
const models = await inspectIdeWorkspace({ operation: 'models', workspace }, deps);
assert.ok('models' in models);
assert.deepEqual(models.models, ['model-a', 'model-b']);
assert.equal(models.current, 'model-b');
assert.ok(!JSON.stringify(models).includes('NEVER_PROJECT_SECRETS'));
const withThinking = await inspectIdeWorkspace({ operation: 'models', workspace }, { ...deps,
  reasoning: () => ({ kind: 'effort', canDisable: true, defaultLevel: '中', levels: ['低', '中', '高', '超高'] }) });
assert.ok('reasoning' in withThinking);
assert.deepEqual(withThinking.reasoning['model-a'].levels, ['低', '中', '高', '超高']);
assert.equal(withThinking.networkRequests, 0);
raw.clear();
const emptyModels = await inspectIdeWorkspace({ operation: 'models', workspace }, deps);
assert.ok('models' in emptyModels && !emptyModels.models.length);
await assert.rejects(inspectIdeWorkspace({ operation: 'sessions', workspace }, { ...deps, read: async () => '{"work":{}}' }), /格式/);
await assert.rejects(inspectIdeWorkspace({ operation: 'models', workspace }, { ...deps, read: async () => '[]' }), /格式/);
console.log('PASS IDEA read-only inspection: project isolation, history pagination, redaction, bounded output and configured model projection');
