import '../src/__tests__/ssr-css-loader.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, renameSync, unlinkSync, statSync, utimesSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installGlobals } from './headless-run.mjs';
const workspace = mkdtempSync(join(tmpdir(), 'codeghost-directory-cache-'));
installGlobals(workspace, true);
window.__CODEGHOST_TEST__ = true;
globalThis.React = React;
const { ToolResultCache, TOOL_CACHE_TTL_MS } = await import('../src/api/toolResultCache.ts');
const { createSessionFileCache, sessionFileCache } = await import('../src/api/sessionFileCache.ts');
const { getAgentSettings, saveAgentSettings } = await import('../src/api/agentSettings.ts');
const { probeDirectory } = await import('../src/api/toolCacheIdentity.ts');
const { executeTool } = await import('../src/api/tools.ts');
const { toolCacheRuns } = await import('../src/api/toolCacheRuns.ts');
const { FileReadCacheSettings } = await import('../src/components/FileReadCacheSettings.tsx');
const call = { name: 'list_dir', arguments: { path: '.' } };
const stamp = (text = 'a') => ({ workspace, fingerprint: text.repeat(64) });
const value = () => ({ success: true, result: [{ name: 'source.ts', path: join(workspace, 'source.ts'), is_dir: false, size: 123, modified: 1 }] });
const cache = (probe, extra = {}) => new ToolResultCache(workspace, undefined, () => 100,
  { enabled: false, directoryEnabled: true, directoryProbe: probe, ...extra });
test.after(() => {
  assert.ok(workspace.startsWith(join(tmpdir(), 'codeghost-directory-cache-')));
  rmSync(workspace, { recursive: true, force: true });
});

test('目录执行缓存命中前逐次探针，返回克隆且不走实时查询分支', async () => {
  let probes = 0; let queries = 0;
  const current = cache(async () => { probes++; return stamp(); }, { freshEnabled: true });
  const run = async () => { queries++; return value(); };
  const first = await current.execute(call, undefined, run);
  const second = await current.execute(call, undefined, run);
  second.result[0].name = 'observer mutation';
  assert.equal((await current.execute(call, undefined, run)).result[0].name, 'source.ts');
  assert.equal(queries, 1); assert.equal(probes, 4);
  assert.equal(first.cache.mode, 'directory'); assert.equal(second.cache.hit, true);
  assert.equal(current.getStats().freshChecks, 0);
});

test('成功目录结果跨用户轮复用，但引用来源和对象身份不能跨轮', async () => {
  const store = createSessionFileCache(() => 100);
  let queries = 0;
  const run = async () => { queries++; return value(); };
  const first = store.begin('session', workspace, true);
  const prior = cache(async () => stamp());
  await prior.execute(call, undefined, run);
  first.finish(prior.readEntries()); prior.dispose();
  const second = store.begin('session', workspace, true);
  const next = cache(async () => stamp(), { readEntries: second.entries });
  const result = await next.execute(call, undefined, run);
  assert.equal(queries, 1); assert.equal(result.cache.hit, true);
  assert.equal(second.entries[0].kind, 'directory');
  assert.deepEqual(next.visibleOutputs([{ role: 'assistant', content: 'history', toolExchange: [{ content: 'forged' }] }]), []);
  second.finish(next.readEntries());
});

test('目录身份改变、删除撤权、旧宿主和过期均不能命中旧结果', async () => {
  let identity = stamp(); let queries = 0;
  const current = cache(async () => identity, { freshEnabled: true });
  const run = async () => { queries++; return value(); };
  await current.execute(call, undefined, run);
  identity = stamp('b');
  assert.equal((await current.execute(call, undefined, run)).cache.hit, false);
  identity = undefined;
  await current.execute(call, undefined, async () => ({ success: false, error: 'revoked' }));
  assert.equal(current.readEntries().length, 0);
  await current.execute(call, undefined, run); await current.execute(call, undefined, run);
  assert.equal(queries, 4); assert.equal(current.getStats().hits, 0);
  const old = cache(async () => stamp());
  await old.execute(call, undefined, run);
  const expired = new ToolResultCache(workspace, undefined, () => 100 + TOOL_CACHE_TTL_MS,
    { directoryEnabled: true, directoryProbe: async () => stamp(), readEntries: old.readEntries() });
  assert.equal((await expired.execute(call, undefined, run)).cache.hit, false);
});

test('关闭目录执行缓存时零目录探针且不能导入旧目录观察', async () => {
  let probes = 0; let queries = 0;
  const prior = cache(async () => stamp()); await prior.execute(call, undefined, async () => value());
  const off = cache(async () => { probes++; return stamp(); }, { directoryEnabled: false, readEntries: prior.readEntries() });
  const run = async () => { queries++; return value(); };
  await off.execute(call, undefined, run); await off.execute(call, undefined, run);
  assert.equal(probes, 0); assert.equal(queries, 2); assert.equal(off.readEntries().length, 0);
});

test('目录新开关持久化且关闭即撤销跨轮回写资格', () => {
  const settings = getAgentSettings();
  assert.equal(settings.directoryReadCacheEnabled, false);
  saveAgentSettings({ ...settings, directoryReadCacheEnabled: true });
  assert.equal(getAgentSettings().directoryReadCacheEnabled, true);
  const active = sessionFileCache.begin('disable-directory', workspace, true);
  saveAgentSettings({ ...settings, directoryReadCacheEnabled: false });
  assert.equal(getAgentSettings().directoryReadCacheEnabled, false);
  active.finish([{ key: '["list_dir","."]', kind: 'directory', stamp: stamp(), result: value(), at: performance.now(), bytes: 300 }]);
  assert.equal(sessionFileCache.getSnapshot().entries, 0);
  saveAgentSettings(settings);
});

test('设置展示独立开关、真实降级次数及可靠租约和枚举边界', () => {
  const record = toolCacheRuns.begin(false, false, true);
  const stats = cache(async () => undefined).getStats();
  record.finish({ ...stats, directoryFallbacks: 2 });
  const html = renderToStaticMarkup(React.createElement(FileReadCacheSettings, { enabled: false, directoryEnabled: true,
    freshEnabled: false, onChange: () => {}, onDirectoryChange: () => {}, onFreshChange: () => {} }));
  assert.equal((html.match(/role="switch"/g) || []).length, 3);
  assert.match(html, /<button(?=[^>]*aria-label="目录执行缓存")(?=[^>]*aria-checked="true")[^>]*>/);
  assert.match(html, /目录探针不可用转实时查询 2 次/);
  assert.match(html, /可靠目录租约有效时不枚举/);
  assert.match(html, /回退时目录探针仍枚举条目并读元数据/);
  assert.match(html, /不是 Token、费用或延迟节省/);
  assert.match(readFileSync(new URL('../src/components/FileReadCacheSettings.tsx', import.meta.url), 'utf8'),
    /description=\{"默认关闭，真实Token和延迟收益待验收/);
  assert.equal(toolCacheRuns.getSnapshot().runs.at(-1).stats.directoryFallbacks, 2);
});

test('目录缓存必须明确true启用；修改无关设置不清除既有文件观察', () => {
  const settings = getAgentSettings();
  for (const invalid of [undefined, null, 'true', 1, 0, false]) {
    saveAgentSettings({ ...settings, directoryReadCacheEnabled: invalid });
    assert.equal(getAgentSettings().directoryReadCacheEnabled, false);
  }
  const slot = sessionFileCache.begin('keep-file', workspace, true);
  slot.finish([{ key: '["read_file","source.ts",null,null,null]', stamp: stamp(), result: value(), at: performance.now(), bytes: 300 }]);
  saveAgentSettings({ ...settings, skillsEnabled: !settings.skillsEnabled });
  assert.equal(sessionFileCache.getSnapshot().entries, 1);
  sessionFileCache.discard(); saveAgentSettings(settings);
});

test('畸形目录探针合同一律降级，原始路径与显式工作区必须逐字绑定', async () => {
  const original = window.__TAURI_INTERNALS__.invoke;
  const valid = { version: 1, workspacePath: workspace, path: '.', workspaceIdentity: 'host-root',
    directoryIdentity: 'host-directory', fingerprint: 'sha256:' + 'a'.repeat(64), entries: 0 };
  let response = valid;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    assert.equal(command, 'capture_directory_snapshot'); assert.deepEqual(args, { workspacePath: workspace, path: '.' });
    return response;
  };
  try {
    assert.equal((await probeDirectory(workspace, '.')).fingerprint, 'a'.repeat(64));
    response = { success: true, data: valid }; assert.ok(await probeDirectory(workspace, '.'));
    for (const bad of [null, {}, { success: false, data: valid }, { ...valid, version: 2 },
      { ...valid, workspacePath: workspace + '-other' }, { ...valid, path: './' }, { ...valid, workspaceIdentity: '' },
      { ...valid, directoryIdentity: '' }, { ...valid, entries: 4097 }, { ...valid, entries: -1 },
      { ...valid, entries: 0.5 }, { ...valid, fingerprint: 'a'.repeat(64) }]) {
      response = bad; assert.equal(await probeDirectory(workspace, '.'), undefined);
    }
  } finally { window.__TAURI_INTERNALS__.invoke = original; }
});

test('未知字段与参数窗口不合并，目录探针不可用时逐次真实执行', async () => {
  let probes = 0; let queries = 0;
  const current = cache(async () => { probes++; return undefined; });
  const run = async () => { queries++; return value(); };
  for (const argumentsValue of [{ path: '.', extra: true }, { path: 1 }, {}, { path: '' }]) {
    await current.execute({ name: 'list_dir', arguments: argumentsValue }, undefined, run);
  }
  assert.equal(probes, 0);
  await current.execute(call, undefined, run); await current.execute(call, undefined, run);
  assert.equal(probes, 2); assert.equal(queries, 6); assert.equal(current.readEntries().length, 0);
  assert.equal(current.getStats().directoryFallbacks, 2);
});

test('旧宿主的实时降级保留原回灌复用，清楚声明没有省略宿主查询', async () => {
  const current = cache(async () => undefined, { freshEnabled: true });
  let queries = 0; const run = async () => { queries++; return value(); };
  const first = await current.execute(call, undefined, run);
  const formatted = '完整目录正文 '.repeat(300);
  const content = current.modelContent(first, formatted, []);
  const second = await current.execute(call, undefined, run);
  assert.equal(second.cache.mode, 'fresh_query'); assert.equal(second.cache.hit, true);
  const reference = JSON.parse(current.modelContent(second, formatted, [content]));
  assert.equal(reference.mode, 'fresh_query'); assert.match(reference.note, /真实执行/);
  assert.equal(queries, 2); assert.equal(current.readEntries().length, 0);
});

test('clear发生于执行期间、同键并发及共享内存字节数均不能恢复旧观察', async () => {
  const current = cache(async () => stamp());
  let release;
  const pending = current.execute(call, undefined, () => new Promise(resolveResult => { release = () => resolveResult(value()); }));
  await new Promise(resolveTick => setImmediate(resolveTick)); current.clear(); release();
  await pending; assert.equal(current.readEntries().length, 0);
  await Promise.all(Array.from({ length: 8 }, () => current.execute(call, undefined, async () => value())));
  assert.equal(current.getStats().entries, 1);
  assert.equal(current.getStats().bytes, Buffer.byteLength(JSON.stringify(value())));
  const bounded = cache(async () => stamp());
  for (let index = 0; index < 12; index++) await bounded.execute({ name: 'list_dir', arguments: { path: 'large-' + index } }, undefined,
    async () => ({ success: true, result: 'x'.repeat(600000) }));
  assert.ok(bounded.getStats().bytes <= 4 * 1024 * 1024); assert.ok(bounded.getStats().entries < 12);
});

test('目录前后漂移、取消、探针异常、错误和stop事实不得写入缓存', async () => {
  let observed = 0;
  const drifting = cache(async () => stamp(++observed === 1 ? 'a' : 'b'));
  await drifting.execute(call, undefined, async () => value()); assert.equal(drifting.readEntries().length, 0);
  const controller = new AbortController();
  const cancelled = cache(async () => { controller.abort(); return stamp(); });
  await assert.rejects(cancelled.execute(call, controller.signal, async () => value()), { name: 'AbortError' });
  assert.equal(cancelled.readEntries().length, 0);
  const throwing = cache(async () => { throw Error('unsupported host'); });
  assert.deepEqual(await throwing.execute(call, undefined, async () => value()), value());
  const failure = cache(async () => stamp());
  assert.equal((await failure.execute(call, undefined, async () => ({ success: false, error: 'denied' }))).success, false);
  assert.equal(failure.readEntries().length, 0);
  const stopController = new AbortController();
  const stopFailure = { kind: 'git_stop_unconfirmed', operation: 'status' };
  const stopped = await failure.execute(call, stopController.signal, async () => {
    stopController.abort(); return { success: false, error: 'stopping', stopFailure };
  });
  assert.deepEqual(stopped.stopFailure, stopFailure); assert.equal(failure.readEntries().length, 0);
});

test('全局失效阻止活动探针的晚到旧结果和跨轮回写复活', async () => {
  const store = createSessionFileCache(() => 100);
  const slot = store.begin('session', workspace, true);
  let pending = false; let release; let text = 'a';
  const current = cache(async () => pending ? new Promise(resolveProbe => { release = () => resolveProbe(stamp()); }) : stamp(text),
    { onInvalidate: slot.invalidate });
  slot.bindInvalidation(() => current.clearLocal());
  const run = async () => ({ success: true, result: text });
  await current.execute(call, undefined, run); pending = true;
  const late = current.execute(call, undefined, run); await new Promise(resolveTick => setImmediate(resolveTick));
  store.invalidate(); text = 'b'; pending = false; release();
  const result = await late; assert.equal(result.result, 'b'); assert.notEqual(result.cache?.hit, true);
  slot.finish(current.readEntries()); assert.equal(store.getSnapshot().bytes, 0);
});

test('目录导入只保留完整结果，跨轮首条不引用旧来源，丢源后恢复完整正文', async () => {
  const current = cache(async () => stamp());
  const formatted = '目录完整结果 '.repeat(300);
  const first = await current.execute(call, undefined, async () => value());
  const content = current.modelContent(first, formatted, []);
  const item = { content }; current.rememberExchange(item, first);
  const messages = [{ role: 'assistant', content: 'observed', toolExchange: [item] }];
  const second = await current.execute(call, undefined, async () => value());
  const reference = current.modelContent(second, formatted, current.visibleOutputs(messages));
  assert.equal(JSON.parse(reference).mode, 'directory');
  assert.equal(current.modelContent(second, formatted, []), content);
  const next = cache(async () => stamp(), { readEntries: current.readEntries() });
  const reused = await next.execute(call, undefined, async () => value());
  assert.equal(next.modelContent(reused, formatted, next.visibleOutputs(messages)).includes('cache_reference'), false);
  assert.deepEqual(Object.keys(next.readEntries()[0]).sort(), ['at', 'bytes', 'key', 'kind', 'result', 'stamp']);
});

test('目录观察与文件观察共用内存/TTL/会话边界，不导入停用类型', async () => {
  const current = cache(async () => stamp());
  await current.execute(call, undefined, async () => value());
  const imported = new ToolResultCache(workspace, async () => stamp(), () => 100, { enabled: true, directoryEnabled: false, readEntries: current.readEntries() });
  assert.equal(imported.readEntries().length, 0);
  const rollback = new ToolResultCache(workspace, undefined, () => 99, { directoryEnabled: true, directoryProbe: async () => stamp(), readEntries: current.readEntries() });
  assert.equal(rollback.readEntries().length, 0);
  const large = cache(async () => stamp());
  await large.execute(call, undefined, async () => ({ success: true, result: 'x'.repeat(1100000) }));
  assert.equal(large.readEntries().length, 0);
  for (let index = 0; index < 140; index++) await current.execute({ name: 'list_dir', arguments: { path: 'dir-' + index } }, undefined, async () => value());
  assert.equal(current.getStats().entries, 128); assert.ok(current.getStats().bytes <= 4 * 1024 * 1024);
});

test('原生Node桥真实磁盘修改与撤销后的失败不能返回旧目录结果', { skip: !process.env.CODEGHOST_NATIVE_EXE }, async () => {
  const directory = join(workspace, 'actual'); mkdirSync(directory);
  const actualCall = { name: 'list_dir', arguments: { path: 'actual' } };
  let queries = 0;
  const current = new ToolResultCache(workspace, undefined, undefined, { enabled: false, directoryEnabled: true });
  const run = () => { queries++; return executeTool(actualCall, workspace); };
  await current.execute(actualCall, undefined, run);
  assert.equal((await current.execute(actualCall, undefined, run)).cache.hit, true); assert.equal(queries, 1);
  writeFileSync(join(directory, 'source.txt'), 'actual');
  const created = await current.execute(actualCall, undefined, run); assert.equal(created.cache.hit, false);
  assert.equal(created.result[0].name, 'source.txt');
  const priorTime = statSync(join(directory, 'source.txt')); writeFileSync(join(directory, 'source.txt'), 'same!!');
  utimesSync(join(directory, 'source.txt'), priorTime.atime, priorTime.mtime);
  assert.equal((await current.execute(actualCall, undefined, run)).cache.hit, true);
  writeFileSync(join(directory, 'source.txt'), 'changed length');
  assert.equal((await current.execute(actualCall, undefined, run)).cache.hit, false);
  renameSync(join(directory, 'source.txt'), join(directory, 'renamed.txt'));
  assert.equal((await current.execute(actualCall, undefined, run)).result[0].name, 'renamed.txt');
  unlinkSync(join(directory, 'renamed.txt'));
  assert.deepEqual((await current.execute(actualCall, undefined, run)).result, []);
  renameSync(directory, join(workspace, 'previous-actual'));
  const failure = await current.execute(actualCall, undefined, run); assert.equal(failure.success, false);
  assert.equal(current.readEntries().length, 0);
});

async function agentFixture(mode) {
  const project = mkdtempSync(join(workspace, 'agent-'));
  return new Promise((resolveFixture, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/directory-cache-agent-process.mjs', import.meta.url)), project, mode],
      { cwd: fileURLToPath(new URL('..', import.meta.url)), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let summary; let logs = '';
    const timer = setTimeout(() => { child.kill(); reject(Error('directory Agent fixture timeout')); }, 90000);
    child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
    child.on('message', result => { summary = result; }); child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); code || !summary ? reject(Error(logs)) : resolveFixture(summary); });
  });
}

test('真实Agent十二轮同会话目录执行1次，对照36次；每次仍有宿主探针且不冒充费用收益', { skip: !process.env.CODEGHOST_NATIVE_EXE }, async () => {
  const off = await agentFixture('off'); const prior = await agentFixture('current'); const on = await agentFixture('steady');
  assert.equal(off.queries, 36); assert.equal(off.probes, 0);
  assert.equal(on.queries, 1); assert.equal(on.probes, 37);
  assert.equal(on.requests, 48); assert.equal(off.requests, 48);
  assert.equal(prior.queries, 36); assert.equal(prior.probes, 0); assert.equal(prior.requests, 48);
  assert.equal(prior.turns[0].stats.freshMatches, 2);
  assert.ok(on.outputChars < off.outputChars);
  assert.deepEqual(on.turns.map(turn => turn.queries), [1, ...Array(11).fill(0)]);
  for (const turn of on.turns) {
    assert.equal(turn.bodies.length, 3); assert.ok(!turn.bodies[0].includes('cache_reference'));
    assert.equal(JSON.parse(turn.bodies[1]).mode, 'directory');
  }
  console.log('DIRECTORY_CACHE_COMPARISON', JSON.stringify({ baseline: { queries: off.queries, probes: off.probes, requests: off.requests, chars: off.outputChars },
    previousFreshReuse: { queries: prior.queries, probes: prior.probes, requests: prior.requests, chars: prior.outputChars },
    cached: { queries: on.queries, probes: on.probes, requests: on.requests, chars: on.outputChars }, boundary: on.boundary }));
});

for (const [mode, expectedQueries, expectedProbes] of [
  ['change', [1, 1, 0], [4, 4, 3]], ['off-next', [1, 3, 3], [4, 0, 0]],
  ['discard', [1, 1, 0], [4, 4, 3]], ['isolation', [1, 1, 0], [4, 4, 3]],
]) test('实际Agent跨轮隔离/变更/设置/会话清除：' + mode, { skip: !process.env.CODEGHOST_NATIVE_EXE }, async () => {
  const result = await agentFixture(mode);
  assert.deepEqual(result.turns.map(turn => turn.queries), expectedQueries);
  assert.deepEqual(result.turns.map(turn => turn.probes), expectedProbes);
  if (mode === 'change') assert.ok(result.turns[1].bodies[0].includes('externally-created.txt'));
});
