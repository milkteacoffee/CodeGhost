import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
const values = new Map<string, string>();
const disk = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true,
    __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async (command: string) => command === 'list_configured_providers' ? []
      : { success: true, data: command.includes('list') || command.includes('search') ? [] : '' }, disk) } } });
const { executeHeadless } = await import('../api/headless');
const { ideConfiguration } = await import('../api/ideConfiguration');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false,
  autoVerifyAfterEdits: false, memoryRecallEnabled: false });

test('CLI读取持久能力而非临时窗口；只读和纯对话不获得电脑工具', async () => {
  disk.set('codeghost.prefs.v1', JSON.stringify({ executionAccess: { accessScope: 'project', computerEnabled: true } }));
  for (const kind of ['execute', 'readonly', 'chat'] as const) {
    let received: import('../api/agentTypes').AgentOptions | undefined;
    const result = await executeHeadless({ prompt: '检查独立配置', workspace: '/fixture', outputFormat: 'json',
      allowWrite: kind !== 'readonly', interactionMode: kind === 'chat' ? 'chat' : 'execute' }, {
      checkpoint: false, idePermissionMode: kind === 'readonly' ? 'read-only' : 'fullauto',
      resolveModel: () => ({ providerId: 'fixture', model: 'fixture', apiKey: 'synthetic' }),
      run: async (_prompt, options) => { received = options; return { text: '合成执行回执', iterations: 1, toolCalls: 0, usage: { inputTokens: 0, outputTokens: 0 } } as any; },
    });
    assert.equal(result.exitCode, 0, result.text);
    assert.equal(received?.accessScope, 'project');
    assert.equal(received?.computerAllowed, kind === 'execute');
    assert.equal(received?.allowedTools?.includes('computer_use'), kind === 'execute');
  }
});

test('IDE权限配置必须有完整输入与前像，错误不覆盖共享偏好', async () => {
  const before = disk.get('codeghost.prefs.v1');
  await assert.rejects(ideConfiguration({ action: 'saveExecutionPreferences' }), /缺少权限设置/);
  await assert.rejects(ideConfiguration({ action: 'saveExecutionPreferences', executionPreferences: { accessScope: 'machine', computerEnabled: false } }), /前像/);
  await assert.rejects(ideConfiguration({ action: 'bad-action' as any }), /操作无效/);
  assert.equal(disk.get('codeghost.prefs.v1'), before);
});

test('损坏的权限配置阻止执行并返回可恢复错误，纯对话不读取执行能力', async () => {
  disk.set('codeghost.prefs.v1', '{invalid');
  const events: string[] = [];
  let runs = 0;
  for (const interactionMode of ['execute', 'chat'] as const) {
    const result = await executeHeadless({ prompt: '保留输入', workspace: '/fixture', outputFormat: 'json',
      allowWrite: true, interactionMode }, {
      checkpoint: false, idePermissionMode: 'fullauto', onEvent: event => events.push(event.type),
      resolveModel: () => ({ providerId: 'fixture', model: 'fixture', apiKey: 'synthetic' }),
      run: async (_prompt, options) => {
        runs++;
        assert.equal(options.computerAllowed, false);
        assert.deepEqual(options.allowedTools, []);
        return { text: '合成对话回执', iterations: 1, toolCalls: 0, usage: { inputTokens: 0, outputTokens: 0 } } as any;
      },
    });
    assert.equal(result.exitCode, interactionMode === 'execute' ? 2 : 0);
    if (interactionMode === 'execute') assert.match(result.text, /无法读取安全与权限设置/);
  }
  assert.equal(runs, 1);
  assert.ok(events.includes('error'));
  assert.equal(disk.get('codeghost.prefs.v1'), '{invalid');
});
