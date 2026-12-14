import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-query-gap-agent-'));
const app = fileURLToPath(new URL('..', import.meta.url));
let sequence = 0;
after(() => {
  assert.equal(path.dirname(workspaceRoot), path.resolve(tmpdir()));
  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});
function fixture(tool, mode = 'on') {
  const workspace = path.join(workspaceRoot, 'run-' + ++sequence);
  fs.mkdirSync(workspace);
  const script = tool === 'find_references' ? 'index-output-agent-process.mjs' : 'fresh-output-agent-process.mjs';
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/' + script,
      import.meta.url)), workspace, tool, mode], { cwd: app, env: process.env,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let summary; let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Query fixture exceeded 120 seconds')); }, 120000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('message', message => { summary = message; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code || !summary) reject(new Error(output || 'Fixture did not return an observation'));
      else resolve(summary);
    });
  });
}
function reconstruct(row) {
  const bodies = new Map();
  return row.finalMessages.map(message => {
    const wire = JSON.parse(message.content);
    if (wire.body_id) bodies.set(wire.body_id, wire.stable_body);
    const body = wire.stable_body ?? bodies.get(wire.body_reference);
    assert.ok(body, 'Every reference must have a visible complete source');
    return { ...body, index: wire.latest_index };
  });
}
for (const tool of ['find_references', 'git_list_branches']) {
  test('实际Agent ' + tool + ' 开关A/B：逐次查询且减少相同正文回灌', async () => {
    const off = await fixture(tool, 'off'); const on = await fixture(tool);
    for (const row of [off, on]) {
      assert.equal(row.queries, 3); assert.equal(row.fetches, 4); assert.equal(row.probes, 0);
      assert.ok(row.events.every(event => event.success));
    }
    assert.equal(off.stats.freshChecks, 0);
    assert.equal(on.stats.freshChecks, 3); assert.equal(on.stats.freshMatches, 2);
    assert.equal(on.stats.hits, 0); assert.equal(on.stats.references, 2);
    assert.ok(on.bodyChars < off.bodyChars);
    if (tool === 'find_references') {
      const rebuilt = reconstruct(on);
      assert.deepEqual(rebuilt, on.events.map(event => event.result));
      assert.ok(rebuilt[0].omitted > 0);
      assert.ok(rebuilt[0].fallback_reason);
      for (let index = 0; index < 3; index++) assert.deepEqual(rebuilt[index].index, on.observed[index].index);
    } else {
      const source = on.finalMessages[0].content;
      assert.ok(on.events[0].result.branches.some(branch => branch.name === 'main' && branch.current));
      assert.equal(on.events[0].result.summary.total_count, 31);
      for (const message of on.finalMessages.slice(1)) {
        assert.equal(JSON.parse(message.content).cache_reference, on.events[0].cache.reference);
      }
      assert.match(source, /不执行 fetch/);
    }
    console.log('EVIDENCE ' + JSON.stringify({ tool, off: { queries: off.queries, bodyChars: off.bodyChars },
      on: { queries: on.queries, bodyChars: on.bodyChars, references: on.stats.references },
      boundary: 'Actual Node Agent, Git/files and existing native inspect; synthetic SSE/credentials/usage; chars not billing' }));
  });

  test('实际Agent ' + tool + ' 外部新增后不用旧正文，仍保留当次结果', async () => {
    const row = await fixture(tool, 'change');
    assert.equal(row.queries, 3); assert.equal(row.fetches, 4);
    assert.equal(row.events[0].cache.hit, false); assert.equal(row.events[1].cache.hit, false);
    assert.notEqual(row.events[0].cache.reference, row.events[1].cache.reference);
    assert.equal(row.stats.freshMatches, 1);
    if (tool === 'find_references') {
      assert.deepEqual(reconstruct(row), row.events.map(event => event.result));
      assert.equal(row.events[1].result.total, row.events[0].result.total + 1);
      assert.equal(row.observed[1].index.files, row.observed[0].index.files + 1);
    } else {
      assert.ok(row.events[1].result.branches.some(branch => branch.name === 'fixture-created-late'));
      assert.equal(row.events[1].result.summary.total_count, 32);
      assert.match(row.finalMessages[1].content, /fixture-created-late/);
    }
  });

  test('实际Agent ' + tool + ' 撤权与停止明示夹具，不回填旧成功或重试', async () => {
    const denied = await fixture(tool, 'revoke');
    assert.equal(denied.queries, 3); assert.equal(denied.events[1].success, false);
    assert.equal(denied.events[1].cache, undefined); assert.equal(denied.stats.freshMatches, 0);
    const stopped = await fixture(tool, 'stop');
    assert.equal(stopped.queries, 2); assert.equal(stopped.fetches, 2);
    assert.equal(stopped.terminal.exitCode, 6);
    assert.equal(stopped.terminal.payload.failureKind, 'stop_unconfirmed');
  });
}

test('实际词法引用同size/mtime编辑后重新查询，不以旧指纹元数据当新鲜度', async () => {
  const row = await fixture('find_references', 'preserve-mtime');
  assert.equal(row.queries, 3); assert.equal(row.events[0].result.total, 26);
  assert.equal(row.events[1].result.total, 0);
  assert.equal(row.events[1].cache.hit, false);
  assert.deepEqual(reconstruct(row), row.events.map(event => event.result));
});

for (const mode of ['head', 'upstream']) {
  test('实际Git仅' + mode + '元数据改变时分支清单不复用旧正文', async () => {
    const row = await fixture('git_list_branches', mode);
    assert.equal(row.queries, 3); assert.equal(row.events[1].cache.hit, false);
    assert.equal(row.events[0].result.summary.total_count, row.events[1].result.summary.total_count);
    assert.notEqual(row.events[0].cache.reference, row.events[1].cache.reference);
    if (mode === 'head') assert.ok(row.events[1].result.branches.find(branch => branch.name === 'fixture-0').current);
    else assert.equal(row.events[1].result.branches.find(branch => branch.name === 'main').upstream, 'fixture-0');
  });
}

test('实际Git元数据目录移除后保持失败，不回填此前分支列表', async () => {
  const row = await fixture('git_list_branches', 'remove');
  assert.equal(row.queries, 3); assert.equal(row.events[0].success, true);
  assert.ok(row.events.slice(1).every(event => !event.success && event.cache === undefined));
  assert.equal(row.stats.entries, 0);
});

