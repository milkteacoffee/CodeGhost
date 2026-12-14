import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTERNAL_AGENTS, externalAgentOutput, rememberedExternalRun, rememberExternalRun, type ExternalAgentRun } from '../api/externalAgents';
import { PROVIDERS, providerById } from '../data/providers';
import { uniqueModelProviders } from '../api/modelSettingsPresentation';

test('供应商完整 ID 唯一，国内目录完整，同品牌密钥分组不被合并', () => {
  assert.equal(new Set(PROVIDERS.map(item => item.id)).size, PROVIDERS.length);
  for (const id of ['zhipu', 'minimax', 'baichuan', 'yi', 'kimi', 'qwen', 'baidu', 'doubao', 'hunyuan', 'spark', 'deepseek', 'stepfun']) {
    assert.equal(providerById(id).id, id); assert.ok(providerById(id).color);
  }
  assert.deepEqual(uniqueModelProviders([{ id: 'anthropic' }, { id: 'anthropic' }, { id: 'oneapi-key2' }, { id: '' }]), [{ id: 'anthropic' }, { id: 'oneapi-key2' }]);
  assert.deepEqual(uniqueModelProviders([]), []);
  assert.equal(new Set(EXTERNAL_AGENTS.map(item => item.kind)).size, 7);
  assert.equal(EXTERNAL_AGENTS.find(item => item.kind === 'kimi')?.executable, false);
});

test('CLI 文字输出清除控制符、限制大小；工作区和执行器分别保留 ticket', () => {
  const run: ExternalAgentRun = { runId: 'fixture-run', timedOut: false, probe: false,
    snapshot: { running: true, exit_code: null, stdout: '\x1b[31m中文\x1b[0m\x00\x1b]2;fake-title\x07', stderr: 'failed' } };
  assert.equal(externalAgentOutput(run), '中文\nfailed');
  assert.equal(externalAgentOutput({ ...run, snapshot: { ...run.snapshot, stdout: 'x'.repeat(20000), stderr: '' } }).length, 16000);
  rememberExternalRun('D:/fixture-one', 'codex', run);
  assert.equal(rememberedExternalRun('D:/fixture-one', 'codex'), run);
  assert.equal(rememberedExternalRun('D:/fixture-two', 'codex'), undefined);
  assert.equal(rememberedExternalRun('D:/fixture-one', 'claude'), undefined);
  const ended = { ...run, snapshot: { ...run.snapshot, running: false, exit_code: 1 } };
  rememberExternalRun('D:/fixture-one', 'codex', ended);
  assert.equal(rememberExternalRun('D:/fixture-one', 'codex', run), ended);
  const next = { ...run, runId: 'next-run' };
  rememberExternalRun('D:/fixture-one', 'codex', next);
  assert.equal(rememberExternalRun('D:/fixture-one', 'codex', ended, run.runId), next);
});

test('CLI 回执只认本次运行和递增序号，终态允许追加用量但不能改写退出结果', () => {
  const root = 'D:/fixture-order';
  const initial = { runId: 'active', sequence: 1, timedOut: false, probe: false,
    snapshot: { running: true, exit_code: null, stdout: '', stderr: '' } };
  const accept = (run: ExternalAgentRun) => rememberExternalRun(root, 'zcode', run, initial.runId);
  rememberExternalRun(root, 'zcode', initial);
  const latest = { ...initial, sequence: 3, snapshot: { ...initial.snapshot, stdout: 'hello' } };
  assert.equal(accept(latest), latest);
  for (const sequence of [1, 2, 3, undefined]) assert.equal(accept({ ...initial, sequence }), latest);
  assert.throws(() => accept({ ...latest, runId: 'foreign' }), /身份/);
  assert.throws(() => accept({ ...latest, sequence: -1 }), /序号/);
  assert.equal(rememberedExternalRun(root, 'zcode'), latest);
  const ended = { ...latest, sequence: 4, snapshot: { ...latest.snapshot, running: false, exit_code: 1 } };
  assert.equal(accept(ended), ended);
  assert.equal(accept({ ...latest, sequence: 5 }), ended);
  assert.equal(accept({ ...ended, sequence: 6, snapshot: { ...ended.snapshot, exit_code: 0 } }), ended);
  const accounted = { ...ended, sequence: 7, usagePersisted: true };
  assert.equal(accept(accounted), accounted);
  assert.equal(accept(ended), accounted);
});
