import '../src/__tests__/ssr-css-loader.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { installGlobals } from './headless-run.mjs';
const workspace = mkdtempSync(join(tmpdir(), 'codeghost-query-cache-'));
installGlobals(workspace, true);
globalThis.React = React;
const { ToolResultCache, TOOL_CACHE_TTL_MS, TOOL_CACHE_MAX_ENTRIES, TOOL_CACHE_MAX_BYTES, TOOL_CACHE_MAX_ENTRY_BYTES } = await import('../src/api/toolResultCache.ts');
const { createSessionFileCache } = await import('../src/api/sessionFileCache.ts');
const { prepareObservationMemory } = await import('../src/api/taskPObservationMemory.ts');
const { queryCacheScope, probeQuery, observeQueryIdentity } = await import('../src/api/queryCacheIdentity.ts');
const { markStopUnconfirmed } = await import('../src/api/executionFailure.ts');
const { getAgentSettings, saveAgentSettings } = await import('../src/api/agentSettings.ts');
const { FileReadCacheSettings } = await import('../src/components/FileReadCacheSettings.tsx');
const { createToolCacheRunStore } = await import('../src/api/toolCacheRuns.ts');
const call = { name: 'git_status', arguments: {} };
const stamp = (fingerprint = 'a') => ({ workspace, fingerprint: fingerprint.repeat(64), enumerated: false, leases: 3, leaseRevision: 0 });
const value = (text = 'original') => ({ success: true, result: text });
const cache = (probe = async () => stamp(), options = {}) => new ToolResultCache(workspace, undefined, () => 100,
  { enabled: false, executionEnabled: true, queryProbe: probe, ...options });
test.after(() => { assert.ok(workspace.startsWith(join(tmpdir(), 'codeghost-query-cache-'))); rmSync(workspace, { recursive: true, force: true }); });

test('Git/符号/项目查询有严格白名单，精确LSP、刷新和未知参数不复用', () => {
  for (const candidate of [call, { name: 'git_diff', arguments: { staged: true } },
    { name: 'git_list_files', arguments: { limit: 2 } }, { name: 'git_list_branches', arguments: { limit: 2 } },
    { name: 'search_symbols', arguments: { query: 'start' } }, { name: 'find_references', arguments: { symbol: 'start' } },
    { name: 'project_overview', arguments: {} }, { name: 'call_hierarchy', arguments: { symbol: 'start' } },
    { name: 'search_code', arguments: { query: 'start' } }]) assert.ok(queryCacheScope(candidate));
  for (const candidate of [{ name: 'write_file', arguments: {} }, { name: 'list_dir', arguments: { path: '.' } },
    { name: 'find_references', arguments: { symbol: 'start', path: 'a.ts', line: 1, column: 1 } },
    { name: 'search_code', arguments: { query: 'start', refresh: true } },
    { name: 'git_status', arguments: { unknown: true } }]) assert.equal(queryCacheScope(candidate), undefined);
});

test('命中逐次授权探针，克隆完整结果，不伪装为实时索引元数据', async () => {
  let probes = 0; let executions = 0;
  const current = cache(async () => { probes++; return stamp(); });
  const execute = async () => { executions++; return value({ files: ['source.ts'], last_updated_ms: 100 }); };
  await current.execute(call, undefined, execute);
  const hit = await current.execute(call, undefined, execute);
  hit.result.files.push('mutated');
  assert.deepEqual((await current.execute(call, undefined, execute)).result.files, ['source.ts']);
  assert.equal(executions, 1); assert.equal(probes, 4); assert.equal(hit.cache.mode, 'execution');
  const text = current.modelContent(hit, JSON.stringify(hit.result), []);
  assert.match(text, /不是当前扫描元数据/); assert.equal(JSON.parse(text).reused, true);
  assert.equal(current.getStats().executionHits, 2); assert.equal(current.getStats().freshChecks, 0);
});

test('查询身份开销包含记忆复验，降级与未知开销不能补零', async () => {
  let probes = 0;
  const current = cache(async (_workspace, _call, onProbe) => {
    probes++;
    const details = { enumerated: probes === 1, dependencyCommands: probes === 1 ? 5 : 0 };
    onProbe(details);
    return { ...stamp(), ...details };
  });
  await current.execute(call, undefined, async () => value());
  await prepareObservationMemory({ workspace, entries: current.readEntries(), allowedTools: [call.name], now: () => 100,
    probeExecution: (_workspace, query) => current.probeQueryIdentity(query) });
  await current.execute(call, undefined, async () => assert.fail('重复执行'));
  assert.equal(current.getStats().identityProbes, 4);
  assert.equal(current.getStats().identityEnumerations, 1);
  assert.equal(current.getStats().dependencyCommands, 5);
  assert.equal(current.getStats().unmeasuredIdentityProbes, 0);
  const original = window.__TAURI_INTERNALS__.invoke;
  try {
    window.__TAURI_INTERNALS__.invoke = async () => ({ version: 1, mode: 'live', enumerated: true, dependencyCommands: 5 });
    const fallback = cache(probeQuery);
    await fallback.execute(call, undefined, async () => value());
    assert.equal(fallback.getStats().executionFallbacks, 1);
    assert.equal(fallback.getStats().identityEnumerations, 1);
    assert.equal(fallback.getStats().dependencyCommands, 5);
    assert.equal(fallback.getStats().unmeasuredIdentityProbes, 0);
    window.__TAURI_INTERNALS__.invoke = async () => { throw new Error('no host observation'); };
    await fallback.execute(call, undefined, async () => value());
    assert.equal(fallback.getStats().unmeasuredIdentityProbes, 1);
  } finally { window.__TAURI_INTERNALS__.invoke = original; }
});

test('跨轮索引执行命中保留正文但重新回灌当前完整index，不修改种子', async () => {
  const call = { name: 'search_symbols', arguments: { query: 'alpha' } };
  let metadata = { snapshot_revision: 1, last_updated_ms: 100, changed_files: 2, warnings: ['precision'], scan: { unreadable: 0 }, future_field: 'preserve' };
  let executions = 0;
  const prior = cache(async () => ({ ...stamp(), index: metadata }));
  const execute = async () => { executions++; return value({ items: [{ name: 'alpha' }], index: structuredClone(metadata), total: 1, omitted: 0, note: 'lexical' }); };
  await prior.execute(call, undefined, execute);
  const seeds = prior.readEntries();
  metadata = { ...metadata, last_updated_ms: 200, changed_files: 0, future_field: 'current' };
  const current = cache(async () => ({ ...stamp(), index: metadata }), { readEntries: seeds });
  const hit = await current.execute(call, undefined, execute);
  assert.equal(hit.cache.hit, true); assert.equal(executions, 1);
  assert.deepEqual(hit.result.index, metadata); assert.equal(seeds[0].result.result.index.last_updated_ms, 100);
  assert.deepEqual(hit.result.items, [{ name: 'alpha' }]);
  assert.match(current.modelContent(hit, JSON.stringify(hit.result), []), /本次宿主身份探针回灌/);
});

test('跨工具共享宿主身份但不合并查询结果，跨轮仅同会话复用', async () => {
  const store = createSessionFileCache(() => 100); let executions = 0;
  const perform = async () => { executions++; return value(); };
  const firstRun = store.begin('a', workspace, true); const first = cache();
  await first.execute(call, undefined, perform);
  await first.execute({ name: 'git_diff', arguments: {} }, undefined, perform);
  firstRun.finish(first.readEntries()); first.dispose();
  const nextRun = store.begin('a', workspace, true); const next = cache(undefined, { readEntries: nextRun.entries });
  assert.equal((await next.execute(call, undefined, perform)).cache.hit, true);
  assert.equal((await next.execute({ name: 'git_diff', arguments: {} }, undefined, perform)).cache.hit, true);
  assert.equal(executions, 2);
  assert.equal(store.begin('b', workspace, true).entries.length, 0);
  assert.equal(store.begin('a', workspace + '-other', true).entries.length, 0);
  assert.equal(cache(undefined, { executionEnabled: false, readEntries: nextRun.entries }).readEntries().length, 0);
});

test('外部写入、提交、分支/项目身份变化立即失效，失败后不保留旧结果', async () => {
  let identity = stamp(); let executions = 0;
  const current = cache(async () => identity);
  const perform = async () => { executions++; return value(identity.fingerprint); };
  await current.execute(call, undefined, perform);
  for (const fingerprint of ['b', 'c', 'd']) { identity = stamp(fingerprint); assert.equal((await current.execute(call, undefined, perform)).cache.hit, false); }
  identity = undefined;
  const failure = await current.execute(call, undefined, async () => ({ success: false, error: 'revoked' }));
  assert.equal(failure.success, false); assert.equal(current.readEntries().length, 0); assert.equal(executions, 4);
  assert.equal(current.getStats().executionFallbacks, 1);
});

test('租约不支持/旧宿主/异常可见回退实时查询，不用TTL充当身份', async () => {
  for (const probe of [async () => undefined, async () => { throw Error('unsupported'); }]) {
    let executions = 0; const current = cache(probe, { freshEnabled: true });
    const perform = async () => { executions++; return value(); };
    await current.execute(call, undefined, perform); await current.execute(call, undefined, perform);
    assert.equal(executions, 2); assert.equal(current.getStats().executionHits, 0);
    assert.equal(current.getStats().executionFallbacks, 2); assert.equal(current.getStats().freshChecks, 2);
  }
});

test('失败、停止未确认、执行异常、读取中变化和取消均不写缓存', async () => {
  for (const result of [{ success: false, error: 'failed' }, { success: false, stopFailure: { commandId: 'x' } }]) {
    const current = cache(); assert.equal(await current.execute(call, undefined, async () => result), result); assert.equal(current.readEntries().length, 0);
  }
  const thrown = cache(); await assert.rejects(thrown.execute(call, undefined, async () => { throw Error('failed'); }), /failed/);
  let count = 0; const changed = cache(async () => stamp(count++ ? 'b' : 'a'));
  await changed.execute(call, undefined, async () => value()); assert.equal(changed.readEntries().length, 0);
  const controller = new AbortController();
  const cancelled = cache(async () => { controller.abort(); return stamp(); });
  await assert.rejects(cancelled.execute(call, controller.signal, async () => value())); assert.equal(cancelled.readEntries().length, 0);
  const after = new AbortController(); const afterCache = cache();
  await assert.rejects(afterCache.execute(call, after.signal, async () => { after.abort(); return value(); }));
  assert.equal(afterCache.readEntries().length, 0);
});

test('缺失外部依赖重建租约不误用执行中的结果，稳定状态仍可跨轮命中', async () => {
  let revision = 0; let executions = 0;
  const current = cache(async () => ({ ...stamp(), leaseRevision: revision }));
  await current.execute(call, undefined, async () => { executions++; revision++; return value('interrupted'); });
  assert.equal(current.readEntries().length, 0);
  await current.execute(call, undefined, async () => { executions++; return value('stable'); });
  revision++;
  const hit = await current.execute(call, undefined, async () => { executions++; return value('unexpected'); });
  assert.equal(hit.result, 'stable'); assert.equal(hit.cache.mode, 'execution'); assert.equal(executions, 2);
});

test('并发清理与迟到执行不能复活条目，同键并发不重复计内存', async () => {
  const current = cache(); let release;
  const pending = current.execute(call, undefined, () => new Promise(resolve => { release = resolve; }));
  await new Promise(resolve => setImmediate(resolve)); current.clear(); release(value()); await pending;
  assert.equal(current.readEntries().length, 0);
  const concurrent = cache(); await Promise.all(Array.from({ length: 8 }, () => concurrent.execute(call, undefined, async () => value())));
  assert.equal(concurrent.getStats().entries, 1); assert.equal(concurrent.getStats().bytes, Buffer.byteLength(JSON.stringify(value())));
});

test('TTL到期、时钟倒退与大输出不复用，内存按总预算有界', async () => {
  let now = 100; let executions = 0;
  const current = new ToolResultCache(workspace, undefined, () => now, { executionEnabled: true, queryProbe: async () => stamp() });
  const perform = async () => { executions++; return value(); };
  await current.execute(call, undefined, perform); now += TOOL_CACHE_TTL_MS; await current.execute(call, undefined, perform);
  now--; await current.execute(call, undefined, perform); assert.equal(executions, 3);
  await current.execute({ name: 'git_diff', arguments: {} }, undefined, async () => value('x'.repeat(TOOL_CACHE_MAX_ENTRY_BYTES)));
  assert.equal(current.readEntries().length, 1);
  for (let index = 0; index < TOOL_CACHE_MAX_ENTRIES + 5; index++) await current.execute({ name: 'search_symbols', arguments: { query: String(index) } }, undefined, async () => value('x'.repeat(40000)));
  assert.ok(current.getStats().entries <= TOOL_CACHE_MAX_ENTRIES); assert.ok(current.getStats().bytes <= TOOL_CACHE_MAX_BYTES);
});

test('公开探针协议拒绝不可靠/畸形观察，独立设置默认关闭且可保存', async () => {
  const original = window.__TAURI_INTERNALS__.invoke;
  const observation = { version: 1, workspace, fingerprint: 'a'.repeat(64), mode: 'lease', enumerated: true, handles: 3, leaseRevision: 0 };
  try {
    for (const invalid of [{ ...observation, version: 2 }, { ...observation, mode: 'live' }, { ...observation, fingerprint: null },
      { ...observation, handles: 2049 }, { ...observation, handles: -1 }, { ...observation, workspace: '' }]) {
      window.__TAURI_INTERNALS__.invoke = async () => invalid; assert.equal(await probeQuery(workspace, call), undefined);
    }
    window.__TAURI_INTERNALS__.invoke = async (command, args) => { assert.equal(command, 'capture_tool_identity'); assert.equal(args.request.repoPath, '.'); return observation; };
    assert.equal((await probeQuery(workspace, call)).enumerated, true);
    assert.equal(await probeQuery(workspace, { name: 'write_file', arguments: {} }), undefined);
  } finally { window.__TAURI_INTERNALS__.invoke = original; }
  assert.equal(getAgentSettings().queryExecutionCacheEnabled, false);
  saveAgentSettings({ ...getAgentSettings(), queryExecutionCacheEnabled: true }); assert.equal(getAgentSettings().queryExecutionCacheEnabled, true);
  saveAgentSettings({ ...getAgentSettings(), queryExecutionCacheEnabled: false });
});

test('运行统计保存新身份计数，界面默认关闭且不作成本收益保证', () => {
  const store = createToolCacheRunStore(); const run = store.begin(false);
  run.update({ hits: 1, misses: 0, invalidations: 0, entries: 1, bytes: 10, references: 0, avoidedChars: 0, freshChecks: 0, freshMatches: 0, executionHits: 1, executionFallbacks: 2, identityProbes: 3, identityEnumerations: 1 });
  assert.equal(store.getSnapshot().runs[0].stats.executionHits, 1);
  const html = renderToStaticMarkup(React.createElement(FileReadCacheSettings, { enabled: true, onChange() {}, onExecutionChange() {} }));
  assert.match(html, /Git与索引执行缓存/);
  // SettingTip descriptions mount in a portal only after interaction, not in closed SSR markup.
  assert.match(readFileSync(new URL('../src/components/FileReadCacheSettings.tsx', import.meta.url), 'utf8'),
    /label="Git与索引执行缓存" description=\{"默认关闭，真实成本收益待验收/);
  assert.match(html, /<button(?=[^>]*aria-label="Git与索引执行缓存")(?=[^>]*aria-checked="false")[^>]*>/);
  assert.match(html, /发生重建或依赖复核的探针/); assert.match(html, /不是完整遍历次数/);
  assert.doesNotMatch(html, /完整身份遍历/);
});

test('一次有界重建重试的10条依赖命令可记录，越界开销保持未知', async () => {
  const original = window.__TAURI_INTERNALS__.invoke;
  const reports = [];
  try {
    for (const dependencyCommands of [10, 11]) {
      window.__TAURI_INTERNALS__.invoke = async () => ({ version: 1, workspace, fingerprint: 'a'.repeat(64),
        mode: 'lease', enumerated: true, handles: 3, leaseRevision: 0, dependencyCommands });
      await observeQueryIdentity(probeQuery, workspace, call, undefined, report => reports.push(report));
    }
    assert.deepEqual(reports, [{ enumerated: true, dependencyCommands: 10 }, undefined]);
  } finally { window.__TAURI_INTERNALS__.invoke = original; }
});

test('探针计费观察覆盖实时降级、未知成本、停止与取消，不把失败默认为零', async () => {
  const reports = [];
  const account = report => reports.push(report);
  const observed = { ...stamp(), enumerated: false, dependencyCommands: 0 };
  assert.deepEqual(await observeQueryIdentity(async () => observed, workspace, call, undefined, account), observed);
  assert.deepEqual(reports.pop(), { enumerated: false, dependencyCommands: 0 });
  assert.equal(await observeQueryIdentity(async (_root, _call, report) => { report({ enumerated: true, dependencyCommands: 5 }); return undefined; }, workspace, call, undefined, account), undefined);
  assert.deepEqual(reports.pop(), { enumerated: true, dependencyCommands: 5 });
  assert.equal(await observeQueryIdentity(async () => { throw Error('probe unavailable'); }, workspace, call, undefined, account), undefined);
  assert.equal(reports.pop(), undefined);
  const controller = new AbortController();
  await assert.rejects(observeQueryIdentity(async () => { controller.abort(); throw Error('cancelled'); }, workspace, call, controller.signal, account));
  const stopped = markStopUnconfirmed(Error('stop unconfirmed'), { kind: 'git_stop_unconfirmed', operation: 'probe', cleanup_timeout_ms: 1,
    process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: '' });
  await assert.rejects(observeQueryIdentity(async () => { throw stopped; }, workspace, call, undefined, account), error => error === stopped);
});

test('宿主包装协议、索引元数据与租约代次严格校验，完整计数单独回传', async () => {
  const original = window.__TAURI_INTERNALS__.invoke;
  const observation = { version: 1, workspace, fingerprint: 'a'.repeat(64), mode: 'lease', enumerated: false, handles: 3, leaseRevision: 4,
    dependencyCommands: 0, index: { snapshot_revision: 2, warnings: [] } };
  const symbolic = { name: 'search_symbols', arguments: { query: 'alpha' } };
  const reports = [];
  try {
    for (const invalid of [null, { success: false, data: observation }, { ...observation, leaseRevision: undefined },
      { ...observation, leaseRevision: -1 }, { ...observation, leaseRevision: 1.5 }, { ...observation, index: [] },
      { ...observation, index: null }, { ...observation, index: { snapshot_revision: -0.5, warnings: [] } },
      { ...observation, index: { snapshot_revision: 1, warnings: null } }]) {
      window.__TAURI_INTERNALS__.invoke = async () => invalid;
      assert.equal(await probeQuery(workspace, symbolic, stats => reports.push(stats)), undefined);
    }
    window.__TAURI_INTERNALS__.invoke = async () => ({ success: true, data: observation });
    const valid = await probeQuery(workspace, symbolic, stats => reports.push(stats));
    assert.equal(valid.leaseRevision, 4); assert.equal(valid.index.snapshot_revision, 2);
    assert.deepEqual(reports.at(-1), { enumerated: false, dependencyCommands: 0 });
    const current = cache(async () => ({ ...stamp(), leaseRevision: 4, index: observation.index }));
    await current.execute(symbolic, undefined, async () => value({ items: [{ name: 'alpha' }], index: observation.index }));
    const { prepareObservationMemory } = await import('../src/api/taskPObservationMemory.ts');
    const memory = await prepareObservationMemory({ workspace, entries: current.readEntries(), allowedTools: ['search_symbols'] });
    assert.equal(memory.valid.length, 1); assert.match(memory.message.content, /session_observations/);
  } finally { window.__TAURI_INTERNALS__.invoke = original; }
});

test('十二轮关闭/原回灌/执行缓存对照明确区分工具执行与身份探针', async () => {
  const calls = [call, { name: 'git_diff', arguments: {} }, { name: 'search_symbols', arguments: { query: 'alpha' } }, { name: 'project_overview', arguments: {} }];
  const results = [];
  for (const mode of ['off', 'fresh', 'execution']) {
    const store = createSessionFileCache(() => 100); let executions = 0; let probes = 0; let identity = stamp();
    for (let turn = 0; turn < 12; turn++) {
      if (turn === 6) identity = stamp('b');
      const run = store.begin('comparison', workspace, mode === 'execution');
      const current = cache(async () => { probes++; return identity; },
        { executionEnabled: mode === 'execution', freshEnabled: mode !== 'off', readEntries: run.entries });
      for (let repeat = 0; repeat < 3; repeat++) for (const candidate of calls) {
        const observed = await current.execute(candidate, undefined, async () => { executions++; return value(identity.fingerprint); });
        assert.equal(observed.result, identity.fingerprint);
      }
      run.finish(current.readEntries()); current.dispose();
    }
    results.push({ mode, toolExecutions: executions, identityProbes: probes, turns: 12 });
  }
  assert.deepEqual(results.map(row => row.toolExecutions), [144, 144, 8]);
  assert.deepEqual(results.map(row => row.identityProbes), [0, 0, 152]);
  console.log('EVIDENCE ' + JSON.stringify({ results, boundary: '合成宿主身份与工具结果，仅证明执行调度；无真实Provider/Token/账单/端到端收益结论' }));
});
