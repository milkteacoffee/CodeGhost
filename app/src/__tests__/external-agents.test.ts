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
  assert.equal(new Set(EXTERNAL_AGENTS.map(item => item.kind)).size, 5);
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
