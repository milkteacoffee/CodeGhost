import assert from 'node:assert/strict';
import test from 'node:test';
import { executeHeadless } from '../api/headless';
import type { Session } from '../data/types';

const data = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) } });
const request = { prompt: '独立测试', workspace: '/fixture/parity', outputFormat: 'json' as const, allowWrite: false };

test('成功、异常和取消均保留供应商思考快照；正文流明确标记replace', async () => {
  for (const mode of ['success', 'failure', 'cancel'] as const) {
    const saved: Session[] = [], events: Array<Record<string, unknown>> = [];
    const controller = new AbortController();
    const result = await executeHeadless(request, { signal: controller.signal,
      onEvent: event => events.push(event), persistSession: async session => { saved.push(session); },
      run: async (_prompt, options) => {
        options.onThinking?.('第一步'); options.onThinking?.('第一步\n第二步');
        options.onStream?.('答'); options.onStream?.('答案');
        if (mode === 'cancel') controller.abort();
        if (mode !== 'success') throw new Error('独立失败');
        return { text: '答案', thinking: '第一步\n第二步', providerId: 'qwen', model: 'fixture',
          usage: { inputTokens: 1, outputTokens: 2 },
          usageByRoute: [{ phase: 'executor', providerId: 'qwen', model: 'fixture', inputTokens: 1, outputTokens: 2 }],
          longDevelopment: { targetMs: 3600000, elapsedMs: 1000, stages: 1 }, contextTokens: 0,
          switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
      },
    });
    assert.equal(result.success, mode === 'success');
    assert.equal(saved.at(-1)!.messages.filter(message => message.t === 'thinking').length, 1);
    assert.equal(saved.at(-1)!.messages.find(message => message.t === 'thinking')!.thinking, '第一步\n第二步');
    assert.ok(events.filter(event => event.type === 'text').every(event => event.mode === 'replace'));
    if (mode === 'success') {
      const final = saved.at(-1)!.messages.at(-1)!;
      assert.deepEqual(final.usageByRoute, [{ phase: 'executor', providerId: 'qwen', model: 'fixture', inputTokens: 1, outputTokens: 2 }]);
      assert.deepEqual(final.longDevelopment, { targetMs: 3600000, elapsedMs: 1000, stages: 1 });
    }
  }
});
