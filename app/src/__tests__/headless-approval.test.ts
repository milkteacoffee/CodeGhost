import assert from 'node:assert/strict';
import { executeHeadless, toolsForHeadless } from '../api/headless';
import type { ApprovalDecision, ApprovalRequest } from '../api/agent';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
const invoke = createPersistentKvFixture(async () => null);
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => storage.delete(key) },
  window: { dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });

// 执行器注入测试：验证共享入口传递审批、保留白名单；不冒充真实终端审批验收。
const request = { prompt: '测试交互审批', workspace: '/fixture', outputFormat: 'json' as const, allowWrite: false };
const approval: ApprovalRequest = {
  tool: { id: 'fixture', name: 'exec_command', arguments: { cmd: 'fixture' } },
  summary: '执行测试命令', highRisk: true,
};
for (const allowWrite of [false, true]) {
  for (const decision of ['approve', 'reject', 'approve-all'] as const) {
    let received = 0;
    const result = await executeHeadless({ ...request, allowWrite }, {
      checkpoint: false,
      onApprovalRequest: async item => {
        received++;
        assert.deepEqual(item, approval);
        return decision;
      },
      run: async (_prompt, options) => {
        assert.equal(options.mode, 'autoedit');
        assert.deepEqual(options.allowedTools, toolsForHeadless({ allowWrite }));
        const answer: ApprovalDecision | undefined = await options.onApprovalRequest?.(approval);
        assert.equal(answer, decision);
        assert.equal(options.allowedTools?.includes('exec_command'), allowWrite);
        return { text: '测试结果', thinking: '', providerId: 'qwen', model: 'fixture',
          usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
          switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(received, 1);
  }
}
console.log('PASS 交互审批三种结果原样传递，读写白名单不随批准升级');
