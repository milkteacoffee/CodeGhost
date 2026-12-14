import assert from 'node:assert/strict';
import { cliUsage } from '../api/cliUsage';
import { appendUsage, parseUsageLedger, USAGE_LEDGER_KEY } from '../api/usageLedger';
const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => store.get(key) ?? null } });
store.set(USAGE_LEDGER_KEY, JSON.stringify(appendUsage(parseUsageLedger(null), {
  providerId: 'secret-provider', model: '\u001b[31msecret-model', outcome: 'success', probe: false, durationMs: 0,
  usage: { inputTokens: 12, outputTokens: 2, estimated: true },
}, 'review', 'secret-session')));
for (const by of ['purpose', 'model', 'session']) for (const format of ['json', 'csv', 'table']) {
  const result = cliUsage(7, by, format);
  assert.equal(result.exitCode, 0);
  assert.ok(!result.output.includes('secret') && !result.output.includes('\u001b'));
  if (format === 'json') assert.equal(JSON.parse(result.output).total.requests, 1);
}
assert.equal(cliUsage(61).exitCode, 2);
assert.equal(cliUsage(7, 'invalid').exitCode, 2);
assert.equal(cliUsage(7, 'model', 'invalid').exitCode, 2);
store.set(USAGE_LEDGER_KEY, '{bad');
assert.throws(() => cliUsage(), '损坏台账不可显示为零');
console.log('CLI 用量：三维度三格式、匿名输出、无终端转义、参数/坏数据拒绝通过');
