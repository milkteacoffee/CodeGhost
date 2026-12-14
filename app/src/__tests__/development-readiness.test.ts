import assert from 'node:assert/strict';
import { checkDevelopmentReadiness, MISSING_WORKSPACE_HINT, PLAN_MODE_HINT, READ_ONLY_AGENT_HINT } from '../api/developmentReadiness';
import { getDevelopmentSnapshot, setDevelopmentSnapshot } from '../api/developmentSnapshot';

const base = { workspacePath: 'D:/fixture', mode: 'autoedit' as const, registeredTools: ['read_file', 'write_file'],
  effectiveTools: ['read_file', 'write_file'], isReadOnlyTool: (name: string) => name === 'read_file',
  providerConfigured: true, model: 'test-model', protocol: 'openai' };
assert.equal(checkDevelopmentReadiness(base).tools.writeTools, 1);
assert.equal(checkDevelopmentReadiness(base).provider.toolCallSupport, 'unknown');
assert.equal(checkDevelopmentReadiness({ ...base, workspacePath: ' ' }).workspace.hint, MISSING_WORKSPACE_HINT);
assert.equal(checkDevelopmentReadiness({ ...base, mode: 'plan' }).execMode.hint, PLAN_MODE_HINT);
assert.equal(checkDevelopmentReadiness({ ...base, effectiveTools: ['read_file'] }).tools.hint, READ_ONLY_AGENT_HINT);
assert.equal(checkDevelopmentReadiness({ ...base, effectiveTools: [] }).tools.available, 0);
assert.equal(checkDevelopmentReadiness({ ...base, model: '' }).provider.configured, false);
assert.equal(checkDevelopmentReadiness({ ...base, providerConfigured: false }).provider.configured, false);
assert.equal(checkDevelopmentReadiness({ ...base, pendingCount: 2 }).approval.pendingCount, 2);
assert.equal(checkDevelopmentReadiness({ ...base, effectiveTools: ['write_file', 'write_file'] }).tools.writeTools, 1);
console.log('开发能力自检：本地状态、未知能力、只读与计划模式断言通过');
setDevelopmentSnapshot({ mode: 'plan', workspacePath: '', agentId: 'readonly', pendingCount: 1,
  lastRequest: { tools: ['read_file'], providerId: 'fixture', model: 'fixture' } });
assert.equal(getDevelopmentSnapshot()?.agentId, 'readonly');
assert.equal(getDevelopmentSnapshot()?.pendingCount, 1);
setDevelopmentSnapshot({ mode: 'autoedit', workspacePath: 'D:/second', agentId: '', pendingCount: 0 });
assert.equal(getDevelopmentSnapshot()?.lastRequest, undefined, '切换会话不能沿用上一会话请求');
