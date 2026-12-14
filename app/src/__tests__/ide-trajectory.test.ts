import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdeTrajectory } from '../api/ideTrajectory';
import { resolveIdeReasoning } from '../api/ideReasoning';
import { reasoningCapability } from '../api/modelReasoning';
import type { SubAgentTask } from '../api/subAgents';

test('trajectory pairs calls independently, shows command outcome and excludes raw output', () => {
  const events: Array<Record<string, unknown>> = [];
  const trajectory = createIdeTrajectory(event => events.push(event));
  const command = { name: 'exec_command', arguments: { cmd: 'git', args: ['diff', '--check'] } };
  const sameTool = { name: 'exec_command', arguments: { cmd: 'git', args: ['status'] } };
  trajectory.start(command);
  trajectory.start(sameTool);
  trajectory.finish(command, { success: false, result: { exit_code: 1, stdout: 'private output' } });
  trajectory.finish(sameTool, { success: true, result: { exit_code: 0 } });
  assert.equal(events[0].stepId, events[2].stepId);
  assert.equal(events[1].stepId, events[3].stepId);
  assert.notEqual(events[0].stepId, events[1].stepId);
  assert.equal(events[2].summary, '退出码 1');
  assert.equal(events[0].preview, 'git diff --check');
  assert.doesNotMatch(JSON.stringify(events), /private output/);
});

test('tools denied before execution do not fabricate a start and previews are bounded and redacted', () => {
  const events: Array<Record<string, unknown>> = [];
  const trajectory = createIdeTrajectory(event => events.push(event));
  const secret = 'fixturePrivateToken123';
  trajectory.finish({ name: 'exec_command', arguments: { cmd: 'fixture', args: ['--token', secret] } },
    { success: false, error: '无法运行，token=' + secret });
  trajectory.start({ name: 'write_file', arguments: { path: 'src/main.ts', content: 'private body' } });
  assert.deepEqual(events.map(event => event.type), ['tool', 'activity']);
  assert.equal(events[0].success, false);
  assert.equal(events[1].preview, 'src/main.ts');
  assert.ok(!JSON.stringify(events).includes(secret));
  assert.ok(!JSON.stringify(events).includes('private body'));
});

test('subagent snapshots expose actual state without instructions, raw results or invented running counts', () => {
  const events: Array<Record<string, unknown>> = [];
  const trajectory = createIdeTrajectory(event => events.push(event));
  const task: SubAgentTask = { id: 'task-one', title: '检查网关', instruction: 'PRIVATE_INSTRUCTION',
    workspacePath: 'D:/private/project', status: 'running', startedAt: '2026-11-20T02:00:00Z' };
  trajectory.subagent('batch-one', task);
  assert.equal(events[0].type, 'notice');
  assert.equal(events[0].status, 'running');
  assert.equal(events[0].tools, undefined);
  trajectory.subagent('batch-one', { ...task, status: 'blocked', error: 'Authorization: Bearer fixturePrivateToken123' });
  assert.equal(events[1].status, 'blocked');
  assert.equal(events[1].batchId, events[0].batchId);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_INSTRUCTION|private\/project|fixturePrivateToken123/);
});

test('IDE reasoning preserves model limits and explicit off does not become a default effort', () => {
  const optional = reasoningCapability('alias', 'openai', 'openai-xhigh');
  assert.equal(resolveIdeReasoning('超高', optional), '超高');
  assert.equal(resolveIdeReasoning('off', optional), undefined);
  assert.equal(resolveIdeReasoning('on', optional), '中');
  assert.throws(() => resolveIdeReasoning('最高', optional), /不支持/);
  assert.throws(() => resolveIdeReasoning('off', reasoningCapability('alias', 'openai', 'openai-xhigh-required')), /不支持/);
  assert.throws(() => resolveIdeReasoning('on', reasoningCapability('unknown-alias', 'openai')), /不支持/);
  assert.equal(resolveIdeReasoning('inherit', reasoningCapability('unknown-alias', 'openai')), undefined);
});
