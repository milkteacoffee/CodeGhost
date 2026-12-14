import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createLocalToolLibrary } from '../api/localToolLibrary';
import { dailyRunIsSuccess, dailyRunLabel, emptyDailySelection, type DailyRunView, type DailySelection,
  type ToolLibraryView, type ToolRegistration } from '../api/localToolLibraryTypes';
import { activePin, parsePins } from '../api/localToolPins';
import { initialLocalToolContract } from '../api/localToolTypes';

const source = { path: 'D:/synthetic/input.csv', name: 'input.csv', sha256: 'a'.repeat(64), identity: 'input', bytes: 24 };
const entry: ToolRegistration = { id: 'b'.repeat(64), manifest: { ...source, path: 'D:/assets/tool.version.json', identity: 'manifest', sha256: 'b'.repeat(64) },
  root: { path: 'D:/assets', identity: 'root' }, toolId: 'fixed', version: 1, candidateId: 'c'.repeat(64),
  verificationId: 'd'.repeat(64), contract: { ...initialLocalToolContract(), toolId: 'fixed' }, registeredAt: 1 };
const counts = { processed: 2, accepted: 2, rejected: 0, skipped: 0, issuesTotal: 0, issues: [], rules: { select: 2 } };
const sample = { sampledAt: 1, rootPid: 12, processCount: 3, measuredCount: 3, workingSetBytes: 100, privateBytes: 40, complete: true };
export const libraryRun: DailyRunView = { integrity: 'verified', error: null, record: {
  schemaVersion: 1, id: 'run-one', registrationId: entry.id, toolId: 'fixed', toolName: entry.contract.name,
  version: 1, engine: 'csv-rules-v1', candidateId: entry.candidateId, verificationId: entry.verificationId,
  manifest: entry.manifest, inputs: [source], destination: { path: 'D:/result', identity: 'result' }, owner: 'owner',
  status: 'succeeded', startedAt: 1, endedAt: 11, durationMs: 10, counts, error: null,
  outputSha256: 'e'.repeat(64), artifacts: [{ path: 'D:/result/run-one.result.csv', bytes: 32, sha256: 'e'.repeat(64) },
    { path: 'D:/result/run-one.run.json', bytes: 200, sha256: 'f'.repeat(64) }],
  cost: { modelRequests: 0, inputTokens: 0, outputTokens: 0, billingBasis: 'pure-rules-no-provider-request' },
  resourcesBefore: sample, resourcesAfter: sample,
} };
const ready: DailySelection = { registrationId: entry.id, inputs: [source], destination: { path: 'D:/result', identity: 'result' },
  preflight: { id: 'preflight-one', registrationId: entry.id, passed: true, checks: [{ name: 'input.csv', headers: ['sku'],
    missing: [], unexpected: [], orderMatches: true, error: null }], counts, error: null,
    outputSha256: 'e'.repeat(64), outputBytes: 32, durationMs: 4 } };
function deferred<Result>() {
  let resolve!: (result: Result) => void;
  const promise = new Promise<Result>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(options: { fail?: string; delayed?: string; wait?: ReturnType<typeof deferred<unknown>>;
  refused?: boolean; preflightFailed?: boolean; brokenTool?: boolean; corruptedIndex?: boolean } = {}) {
  let selection = emptyDailySelection(); let releases = 0; let acquisitions = 0; let revision = 0;
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const view: ToolLibraryView = { revision: 'r0', tools: [{ registration: entry, error: options.brokenTool ? 'missing manifest' : null }],
    runs: [], quarantined: [], error: options.corruptedIndex ? 'index broken' : null, maxTools: 50, maxRuns: 200 };
  const controller = createLocalToolLibrary({
    acquire() {
      acquisitions += 1;
      if (options.refused) throw new Error('workspace conflict');
      return { release() { releases += 1; }, async bindNative() {} };
    },
    invoke: async <Result>(command: string, args?: Record<string, unknown>): Promise<Result> => {
      calls.push({ command, args });
      if (command === options.fail) throw new Error('fixture failure: ' + command);
      if (command === options.delayed && options.wait) return await options.wait.promise as Result;
      let result: unknown;
      if (command === 'local_tool_library_begin') result = 'session';
      if (command === 'local_tool_library_snapshot') { view.revision = 'r' + (++revision); result = view; }
      if (command === 'local_tool_library_register') result = entry;
      if (command === 'local_tool_library_select') { selection = { ...emptyDailySelection(), registrationId: entry.id }; result = selection; }
      if (command === 'local_tool_library_pick') {
        selection = { ...selection, preflight: null, ...(args?.role === 'inputs' ? { inputs: [source] } : { destination: ready.destination }) }; result = selection;
      }
      if (command === 'local_tool_library_preflight') {
        selection = structuredClone(ready);
        if (options.preflightFailed) selection.preflight = { ...selection.preflight!, passed: false, error: 'missing column' };
        result = selection;
      }
      if (command === 'local_tool_library_run') { view.runs.push(libraryRun); result = libraryRun; }
      if (command === 'local_tool_library_inspect') result = libraryRun;
      return structuredClone(result) as Result;
    },
  });
  return { controller, calls, entry, view, counts, get releases() { return releases; }, get acquisitions() { return acquisitions; } };
}
test('固定入口只还原展示信息，失效、缺少活动身份和历史版本不允许自动选取', () => {
  const pin = { id: entry.id, name: entry.contract.name, version: entry.version };
  const pins = parsePins(JSON.stringify([{ ...pin, inputs: [source], destination: 'secret', approved: true }, pin]));
  assert.deepEqual(pins, [pin]);
  assert.deepEqual(parsePins('broken'), []);
  assert.deepEqual(parsePins('[{}]'), []);
  const { view } = fixture();
  assert.ok(!activePin(view, pin));
  view.tools[0].active = true;
  assert.ok(activePin(view,pin));
  assert.ok(!activePin(view,{...pin,version:2}));
  assert.ok(!activePin(view,{...pin,id:'a'.repeat(64)}));
  view.tools[0].active = false;
  assert.ok(!activePin(view,pin));
  view.tools[0].active = true;
  view.tools[0].error = '资产变化';
  assert.ok(!activePin(view,pin));
});

async function prepare(fixture: ReturnType<typeof fixture>) {
  await fixture.controller.start(); await fixture.controller.selectTool(entry.id);
  await fixture.controller.pick('inputs'); await fixture.controller.pick('destination'); await fixture.controller.preflight();
}

test('无模型配置的完整工具库路径，登记后连续三批且每次重新授权', async () => {
  const setup = fixture(); await setup.controller.start(); await setup.controller.register(true);
  for (let index = 0; index < 3; index += 1) {
    await setup.controller.selectTool(entry.id); await setup.controller.pick('inputs'); await setup.controller.pick('destination');
    await setup.controller.preflight(); await setup.controller.run(true);
    assert.equal(dailyRunIsSuccess(setup.controller.getSnapshot().result!), true);
    assert.equal(setup.controller.getSnapshot().selection.inputs.length, 0);
    assert.equal(setup.controller.getSnapshot().selection.destination, null);
    assert.equal(setup.controller.getSnapshot().selection.preflight, null);
  }
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_run').length, 3);
  assert.equal(setup.releases, 3); assert.equal(setup.acquisitions, 3);
  assert.ok(setup.calls.every(call => call.command.startsWith('local_tool_library_')));
});
test('未授权登记、未选工具/文件、未通过预检、未确认均不调用运行接口', async () => {
  const setup = fixture(); await setup.controller.start(); await setup.controller.register(false);
  assert.ok(setup.controller.getSnapshot().error); await setup.controller.pick('inputs');
  await setup.controller.preflight(); await setup.controller.run(true);
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_register' || call.command === 'local_tool_library_run').length, 0);
  await prepare(setup); await setup.controller.run(false);
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_run').length, 0);
  const failed = fixture({ preflightFailed: true }); await prepare(failed); await failed.controller.run(true);
  assert.equal(failed.calls.filter(call => call.command === 'local_tool_library_run').length, 0);
});
test('新选择、重新预检、刷新和运行消耗旧预检，不得双击重复运行', async () => {
  const setup = fixture(); await prepare(setup);
  const old = setup.controller.getSnapshot().selection.preflight;
  await setup.controller.pick('inputs'); assert.equal(setup.controller.getSnapshot().selection.preflight, null);
  await setup.controller.preflight(); assert.notEqual(setup.controller.getSnapshot().selection.preflight, old);
  await setup.controller.refresh(); assert.equal(setup.controller.getSnapshot().selection.preflight, null);
  await setup.controller.preflight(); await Promise.all([setup.controller.run(true), setup.controller.run(true)]);
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_run').length, 1);
  await setup.controller.run(true); assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_run').length, 1);
});
test('工作区冲突不调用原生运行，原生失败释放锁并刷新未完成记录', async () => {
  const refused = fixture({ refused: true }); await prepare(refused); await refused.controller.run(true);
  assert.match(refused.controller.getSnapshot().error, /workspace conflict/);
  assert.equal(refused.calls.filter(call => call.command === 'local_tool_library_run').length, 0);
  const failed = fixture({ fail: 'local_tool_library_run' }); await prepare(failed); await failed.controller.run(true);
  assert.equal(failed.releases, 1); assert.ok(failed.controller.getSnapshot().error);
  assert.ok(failed.calls.filter(call => call.command === 'local_tool_library_snapshot').length >= 2);
});
test('清理绑定准确对象与索引修订，只确认后才执行，取消不修改', async () => {
  const setup = fixture(); await setup.controller.start();
  setup.controller.prepareCleanup({ scope: 'tool', key: entry.id, label: entry.contract.name });
  await setup.controller.cleanup(false); assert.ok(setup.controller.getSnapshot().error);
  setup.controller.dismissCleanup(); assert.equal(setup.controller.getSnapshot().cleanup, undefined);
  setup.controller.prepareCleanup({ scope: 'tool', key: entry.id, label: entry.contract.name });
  await setup.controller.cleanup(true);
  const request = setup.calls.find(call => call.command === 'local_tool_library_cleanup')?.args?.request;
  assert.deepEqual(request, { scope: 'tool', key: entry.id, revision: 'r1', confirmed: true });
  assert.equal(setup.controller.getSnapshot().cleanup, undefined);
});
test('损坏登记不可选择，失败后旧批次和成功结果不能冒用', async () => {
  const setup = fixture({ brokenTool: true }); await setup.controller.start(); await setup.controller.selectTool(entry.id);
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_select').length, 0);
  assert.match(setup.controller.getSnapshot().error, /missing manifest/);
  await setup.controller.selectTool('not-found'); assert.equal(setup.controller.getSnapshot().selection.registrationId, null);
  const failed = fixture({ fail: 'local_tool_library_pick' }); await prepare(failed);
  assert.equal(failed.controller.getSnapshot().selection.preflight, null);
});
test('运行期间停止不伪造取消，关闭后迟到结果不再覆盖状态', async () => {
  const wait = deferred<unknown>(); const setup = fixture({ delayed: 'local_tool_library_run', wait }); await prepare(setup);
  const running = setup.controller.run(true); await Promise.resolve(); await setup.controller.cancel();
  assert.equal(setup.controller.getSnapshot().busy, 'running'); assert.equal(setup.controller.getSnapshot().result, undefined);
  await setup.controller.dispose(); wait.resolve(libraryRun); await running;
  assert.equal(setup.controller.getSnapshot().result, undefined); assert.equal(setup.releases, 1);
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_close').length, 1);
});
test('StrictMode 重复 start 与重复 dispose 幂等，迟到创建会话及时关闭', async () => {
  const wait = deferred<unknown>(); const setup = fixture({ delayed: 'local_tool_library_begin', wait });
  const start = setup.controller.start(); await setup.controller.start(); await setup.controller.dispose();
  wait.resolve('late-session'); await start; await setup.controller.dispose();
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_begin').length, 1);
  assert.equal(setup.calls.filter(call => call.command === 'local_tool_library_close').length, 1);
  assert.equal(setup.controller.getSnapshot().sessionId, undefined);
});
test('历史重新读取须显式复核，未核对/损坏/中断不标绿色成功', async () => {
  const setup = fixture(); await setup.controller.start(); await setup.controller.inspect('run-one');
  assert.equal(dailyRunIsSuccess(setup.controller.getSnapshot().result!), true);
  const pending = { ...libraryRun, integrity: 'notChecked' as const };
  assert.equal(dailyRunIsSuccess(pending), false); assert.match(dailyRunLabel(pending), /待复核/);
  assert.equal(dailyRunIsSuccess({ ...libraryRun, integrity: 'invalid', error: 'missing' }), false);
  assert.match(dailyRunLabel({ ...libraryRun, integrity: 'invalid' }), /不可用/);
  for (const status of ['running', 'failed', 'cancelled', 'interrupted'] as const) {
    const view = { ...libraryRun, record: { ...libraryRun.record, status } };
    assert.equal(dailyRunIsSuccess(view), false); assert.ok(dailyRunLabel(view));
  }
});
test('打开/刷新/登记/预检/清理/复核/取消失败均可见并保持非成功', async () => {
  for (const command of ['local_tool_library_begin', 'local_tool_library_snapshot', 'local_tool_library_register',
    'local_tool_library_select', 'local_tool_library_preflight', 'local_tool_library_cleanup', 'local_tool_library_inspect',
    'local_tool_library_cancel']) {
    const setup = fixture({ fail: command }); await setup.controller.start();
    if (command === 'local_tool_library_register') await setup.controller.register(true);
    if (command === 'local_tool_library_select') await setup.controller.selectTool(entry.id);
    if (command === 'local_tool_library_preflight') await prepare(setup);
    if (command === 'local_tool_library_cleanup') { setup.controller.prepareCleanup({ scope: 'tool', key: entry.id, label: 'tool' }); await setup.controller.cleanup(true); }
    if (command === 'local_tool_library_inspect') await setup.controller.inspect('run-one');
    if (command === 'local_tool_library_cancel') await setup.controller.cancel();
    assert.ok(setup.controller.getSnapshot().error, command); assert.equal(setup.controller.getSnapshot().result, undefined);
    assert.equal(setup.controller.getSnapshot().busy, null);
  }
});
test('日常编排依赖图不引入模型、普通命令通道、网络或凭据配置', () => {
  for (const name of ['localToolLibrary.ts', 'localToolLibraryTypes.ts']) {
    const source = readFileSync(new URL('../api/' + name, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from ['"].*(?:chat|provider|localToolProposal|keyring|prefs|config)['"]/i);
    assert.doesNotMatch(source, /(?:streamChat|fetch\(|exec_command|apiKey|authorization)/);
  }
});
