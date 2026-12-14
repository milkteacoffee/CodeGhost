import test from 'node:test';
import assert from 'node:assert/strict';
import { callShape, evaluatePolicy, parsePermissionPolicy } from '../api/permissionPolicy';
import { recoveryDecision } from '../api/providerHealth';
import { contextMessageWindowLimit } from '../api/contextRequestBudget';
import { contextInputBudget } from '../api/agentContextWindow';

test('命令限制覆盖完整执行器路径、真实argv和不透明脚本，不把其包装当安全沙箱', () => {
  const policy = parsePermissionPolicy(JSON.stringify({ deny: ['exec_command(command:git push*)'], ask: [], allow: [] }));
  for (const args of [
    { cmd: 'git', args: ['push', '--force'] },
    { cmd: 'C:/Program Files/Git/bin/git.exe', args: ['push', '--force'] },
    { cmd: 'sh', args: ['-c', 'git push --force'] },
    { cmd: 'node', args: ['-e', 'opaque shell execution'] },
  ]) assert.equal(evaluatePolicy(policy, callShape('exec_command', args)).decision, 'deny');
  assert.notEqual(evaluatePolicy(policy, callShape('exec_command', { cmd: 'git', args: ['status'] })).decision, 'deny');
  assert.equal(evaluatePolicy(policy, callShape('exec_command', { cmd: 'env', args: ['sh', '-c', 'git push'] })).bucket, 'ask');
});
test('带Retry-After的5xx直接故障切换，不重复打当前站点', () => {
  assert.equal(recoveryDecision({ kind: 'network', code: 503, retryAfter: 3 }, 0), 'failover');
});
test('消息窗口的输出预留只扣一次，原式中的加回不是窗口泄漏', () => {
  for (const ratio of [1, 1.2, 2]) {
    const limit = 100000, output = 20000, extra = 4000;
    const window = contextMessageWindowLimit(limit, output, extra, ratio);
    const input = contextInputBudget(window, output);
    assert(input * ratio + extra * ratio + output <= limit);
  }
});
