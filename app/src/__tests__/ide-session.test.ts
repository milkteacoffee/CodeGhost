import assert from 'node:assert/strict';
import { requestIdeApproval } from '../api/ideSession';
import type { ApprovalRequest } from '../api/agentTypes';
import { canGrantIdeSession, ideApprovalRequest, idePermissionPolicy } from '../api/idePermissions';
import { EMPTY_POLICY, callShape, evaluatePolicy, parsePermissionPolicy } from '../api/permissionPolicy';

const request = { summary: '确认本项目操作', tool: { name: 'delete_file', arguments: { path: 'fixture.txt' } } } as ApprovalRequest;
for (const decision of ['approve', 'reject'] as const) {
  let approvalId = '';
  const result = await requestIdeApproval(request, {
    signal: new AbortController().signal,
    emit: event => { approvalId = String(event.approvalId); },
    poll: () => JSON.stringify({ type: 'approval', approvalId, decision }),
  });
  assert.equal(result, decision);
}
for (const invalid of [null, [], { type: 'approval', approvalId: 'stale', decision: 'approve' },
  { type: 'approval', approvalId: 'stale', decision: 'approve-all' }]) {
  await assert.rejects(requestIdeApproval(request, { signal: new AbortController().signal,
    emit: () => undefined, poll: () => JSON.stringify(invalid) }), /无效|不匹配/);
}
const alreadyCancelled = new AbortController();
alreadyCancelled.abort(new Error('fixture cancellation'));
await assert.rejects(requestIdeApproval(request, { signal: alreadyCancelled.signal,
  emit: () => { throw new Error('不应展示已取消审批'); }, poll: () => null }), /fixture cancellation/);
const waiting = new AbortController();
const timer = setTimeout(() => waiting.abort(new Error('waiting cancelled')), 25);
try {
  await assert.rejects(requestIdeApproval(request, { signal: waiting.signal, emit: () => undefined, poll: () => null }), /waiting cancelled/);
} finally { clearTimeout(timer); }
const originalNow = Date.now;
let nowCalls = 0;
const notices: Record<string, unknown>[] = [];
try {
  Date.now = () => nowCalls++ === 0 ? 0 : 300001;
  const result = await requestIdeApproval(request, { signal: new AbortController().signal,
    emit: event => { notices.push(event); }, poll: () => { throw new Error('过期后不得消费输入'); } });
  assert.equal(result, 'timeout');
  assert.equal(notices.at(-1)?.kind, 'approval-timeout');
  assert.equal(notices.at(-1)?.type, 'notice');
} finally { Date.now = originalNow; }
const change: ApprovalRequest = { summary: '修改 src/fixture.ts', highRisk: false,
  tool: { id: 'write-one', name: 'write_file', arguments: { path: 'src/fixture.ts', content: 'fixture' } } };
const granted = new Set<string>();
let currentId = '';
const answer = await requestIdeApproval(change, { signal: new AbortController().signal, sessionAllowedTools: granted,
  emit: event => { currentId = String(event.approvalId); assert.equal(event.sessionEligible, true); assert.equal(event.tool, 'write_file'); },
  poll: () => JSON.stringify({ type: 'approval', approvalId: currentId, decision: 'approve-session' }) });
assert.equal(answer, 'approve'); assert.deepEqual([...granted], ['write_file']);
assert.equal(await requestIdeApproval(change, { signal: new AbortController().signal, sessionAllowedTools: granted,
  emit: () => { throw new Error('同类项目修改不应再次询问'); }, poll: () => null }), 'approve');
for (const unsafe of [request, { ...change, highRisk: true }, { ...change, forcePrompt: true },
  ...['.env', '.git/config', '.codeghost/permissions.json', 'AGENTS.md', 'nested/CLAUDE.md'].map(path =>
    ({ ...change, tool: { ...change.tool, arguments: { path } } }))]) {
  assert.equal(canGrantIdeSession(unsafe), false);
  let id = '';
  await assert.rejects(requestIdeApproval(unsafe, { signal: new AbortController().signal, sessionAllowedTools: granted,
    emit: event => { id = String(event.approvalId); assert.equal(event.sessionEligible, false); },
    poll: () => JSON.stringify({ type: 'approval', approvalId: id, decision: 'approve-session' }) }), /不允许会话级授权/);
}
const rules = parsePermissionPolicy(JSON.stringify({ deny: ['delete_file'], ask: ['write_file(path:protected/**)'] }));
for (const mode of ['confirm-changes', 'safe', 'ask-all', 'read-only', 'fullauto'] as const) {
  const policy = idePermissionPolicy(rules, mode, ['write_file', 'exec_command']);
  assert.equal(evaluatePolicy(policy, callShape('delete_file', { path: 'file' })).decision, 'deny');
  assert.equal(evaluatePolicy(policy, callShape('write_file', { path: 'protected/file' })).bucket, 'ask');
  assert.equal(ideApprovalRequest(change, rules, mode).forcePrompt, mode === 'ask-all');
}
const protectedChange = { ...change, tool: { ...change.tool, arguments: { path: 'protected/file' } } };
assert.equal(canGrantIdeSession(ideApprovalRequest(protectedChange, rules, 'safe')), false);
assert.equal(evaluatePolicy(idePermissionPolicy(EMPTY_POLICY, 'ask-all', []), callShape('read_file', {})).bucket, 'ask');
assert.deepEqual(EMPTY_POLICY, { version: 1, deny: [], allow: [], ask: [] });
console.log('PASS IDEA approval: scoped grants, forced policy, protected files, cancellation and timeout');
