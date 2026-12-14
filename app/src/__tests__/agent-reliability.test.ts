import assert from 'node:assert/strict';
import test from 'node:test';
import { ModelSelectionBarrier, selectedModel, modelOptionValue } from '../ideWorkbench/modelSelection';
import { createHeadlessSession } from '../api/headlessSession';
import { projectContains } from '../api/sessionProjectBinding';
import { inspectIdeSync } from '../api/ideSync';
import { sessionTurnFixture } from './sessionTurnFixture';
import type { ProviderConfiguration } from '../ideWorkbench/protocol';

test('发送等待全部选模，等待期间再次选模仍准确串行；失败保留且显式新选择后恢复', async () => {
  const barrier = new ModelSelectionBarrier();
  let first!: () => void, second!: () => void;
  const events: string[] = [];
  const a = barrier.change(() => new Promise<void>(resolve => { first = () => { events.push('a'); resolve(); }; }));
  await new Promise(resolve => setTimeout(resolve, 0));
  let sent = false;
  const ready = barrier.settled().then(() => { sent = true; events.push('send'); });
  const b = barrier.change(() => new Promise<void>(resolve => { second = () => { events.push('b'); resolve(); }; }));
  first(); await a; await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(sent, false);
  second(); await b; await ready; assert.deepEqual(events, ['a','b','send']);
  await assert.rejects(barrier.change(async () => { throw new Error('选择失败'); }));
  await assert.rejects(barrier.settled(), /选择失败/);
  await barrier.change(async () => events.push('confirmed-again'));
  await barrier.settled(); assert.equal(events.at(-1), 'confirmed-again');
});
test('同名模型按供应商区分，发送读取新修订；停用不回退旧路由', () => {
  const configuration: ProviderConfiguration = { revision: 'new', current: { providerId: 'a', model: 'same' },
    availableProviders: [], providers: ['a','b'].map(id => ({ id, name: id, enabled: true, hasKey: true, baseUrl: '',
      protocol: id === 'a' ? 'openai' : 'responses', models: [{ id: 'same', routeRevision: id + '-new' }] })) };
  assert.equal(selectedModel(configuration, { providerId: 'b', model: 'same' })?.routeRevision, 'b-new');
  configuration.providers[1].enabled = false;
  assert.equal(selectedModel(configuration, { providerId: 'b', model: 'same' }), undefined);
  assert.equal(selectedModel(configuration)?.providerId, 'a'); assert.equal(selectedModel(), undefined);
  assert.equal(selectedModel(configuration, { providerId: 'missing', model: 'same' }), undefined);
  assert.equal(selectedModel(configuration, { providerId: 'a', model: 'missing' }), undefined);
  assert.notEqual(modelOptionValue('a', 'same'), modelOptionValue('b', 'same'));
});
test('双端共享同步保持子目录会话可见，跨项目与词法回退拒绝', async () => {
  const root = 'D:/fixture/project';
  const previous = { ...sessionTurnFixture(), workspacePath: root, projectRootPath: root };
  const request = { prompt: '继续', workspace: root + '/src', outputFormat: 'json' as const, allowWrite: true };
  const next = createHeadlessSession(request, previous);
  const sync = await inspectIdeSync(root, next.id, async key => key === 'codeghost.sessions' ? JSON.stringify({ work: [next] }) : null);
  assert.equal(sync.deleted, false); assert.ok(sync.sessionRevision);
  assert.equal((await inspectIdeSync('D:/foreign', next.id, async key => key === 'codeghost.sessions' ? JSON.stringify({ work: [next] }) : null)).deleted, true);
  for (const path of ['/project/../foreign','/project/src/..','/project/.','D:/project/../foreign']) assert.equal(projectContains(path.startsWith('D:') ? 'D:/project' : '/project', path), false);
});
