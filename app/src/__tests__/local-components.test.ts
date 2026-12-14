import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAgentSettings, type AgentSettings } from '../api/agentSettings';
import { createLocalComponentService, localComponentContext, localComponentTaskContext } from '../api/localComponents';
import type { LocalComponentReport } from '../api/localComponentConfiguration';

const report = (workspacePath = 'D:/project'): LocalComponentReport => ({ workspacePath, warnings: [], checkedDirectories: 1, omittedDirectories: 0,
  components: [{ id: 'gopls', name: 'Go LSP', kind: 'languageServer', command: 'C:/tools/gopls.exe', args: [], extensions: ['.go'], source: 'local' }] });
function fixture(discover: (workspacePath: string) => Promise<LocalComponentReport> = async workspacePath => report(workspacePath)) {
  let settings: AgentSettings = { ...structuredClone(getAgentSettings()), languageServers: [], autoDetectLocalComponents: true, ignoredLocalComponents: [] };
  let now = 100;
  let saves = 0;
  let scans = 0;
  const service = createLocalComponentService({ discover: path => { scans++; return discover(path); },
    read: () => settings, save: next => { settings = next; saves++; }, now: () => now, timeoutMs: 25 });
  return { service, read: () => settings, set: (patch: Partial<AgentSettings>) => { settings = { ...settings, ...patch }; },
    advance: (amount: number) => { now += amount; }, counts: () => ({ scans, saves }) };
}

test('自动发现并持久配置，规范化工作区缓存一分钟，重复不写设置', async () => {
  const setup = fixture();
  assert.equal((await setup.service('D:/project')).status, 'ready');
  assert.equal((await setup.service('d:\\PROJECT')).status, 'ready');
  assert.deepEqual(setup.counts(), { scans: 1, saves: 1 });
  setup.advance(60_000);
  await setup.service('D:/project');
  assert.deepEqual(setup.counts(), { scans: 2, saves: 1 });
  await setup.service('D:/project', true);
  assert.equal(setup.counts().scans, 3);
});

test('并发含强制刷新只共享一次探测，不重复写配置', async () => {
  let release!: (value: LocalComponentReport) => void;
  const setup = fixture(() => new Promise(resolve => { release = resolve; }));
  const first = setup.service('D:/project');
  const second = setup.service('D:/project', true);
  release(report());
  assert.deepEqual(await first, await second);
  assert.deepEqual(setup.counts(), { scans: 1, saves: 1 });
});

test('异步期间手动改设置不被旧快照覆盖，关闭开关不应用迟到结果', async () => {
  let release!: (value: LocalComponentReport) => void;
  const setup = fixture(() => new Promise(resolve => { release = resolve; }));
  const pending = setup.service('D:/project');
  setup.set({ autoVerifyAfterEdits: false, ignoredLocalComponents: ['gopls'] });
  release(report());
  await pending;
  assert.equal(setup.read().languageServers.length, 0);
  assert.equal(setup.read().autoVerifyAfterEdits, false);
  const late = setup.service('D:/project', true);
  setup.set({ autoDetectLocalComponents: false });
  release(report());
  assert.equal((await late).status, 'disabled');
  assert.equal(setup.counts().saves, 0);
});

test('切换项目会拒绝旧结果，失败不能污染新项目配置', async () => {
  const releases = new Map<string, (value: LocalComponentReport) => void>();
  const setup = fixture(workspace => new Promise(resolve => { releases.set(workspace, resolve); }));
  const old = setup.service('D:/old');
  const current = setup.service('D:/new');
  releases.get('D:/new')!(report('D:/new'));
  assert.equal((await current).status, 'ready');
  releases.get('D:/old')!(report('D:/old'));
  assert.match((await old).error!, /旧识别结果未应用/);
  assert.equal(setup.counts().saves, 1);
});

test('快速切回同一项目会启动新识别，旧请求不能删除新在途状态', async () => {
  const releases: Array<(value: LocalComponentReport) => void> = [];
  const setup = fixture(() => new Promise(resolve => { releases.push(resolve); }));
  const old = setup.service('D:/one');
  const other = setup.service('D:/two');
  const current = setup.service('D:/one');
  releases[0](report('D:/one'));
  assert.equal((await old).status, 'error');
  const shared = setup.service('D:/one');
  releases[2](report('D:/one'));
  assert.deepEqual(await current, await shared);
  releases[1](report('D:/two'));
  assert.equal((await other).status, 'error');
  assert.equal(setup.counts().scans, 3);
});

test('错误项目或无效报告不应用；失败缓存十秒后可重试', async () => {
  for (const bad of [report('D:/wrong'), null, { ...report(), components: {} },
    { ...report(), warnings: [1] }, { ...report(), components: [{ ...report().components[0], args: [1] }] }]) {
    const setup = fixture(async () => bad as LocalComponentReport);
    const state = await setup.service('D:/project');
    assert.equal(state.status, 'error');
    assert.match(state.error!, /报告无效/);
    await setup.service('D:/project');
    assert.equal(setup.counts().scans, 1);
    setup.advance(10_000);
    await setup.service('D:/project');
    assert.equal(setup.counts().scans, 2);
    assert.equal(setup.counts().saves, 0);
  }
});

test('发现失败、配置写入失败与缓存重应用失败均可见，不冒称成功', async () => {
  const failed = fixture(async () => { throw Error('fixture failure'); });
  assert.match((await failed.service()).error!, /fixture failure/);
  let shouldFail = true;
  let current: AgentSettings = { ...getAgentSettings(), languageServers: [] };
  const service = createLocalComponentService({ discover: async path => report(path), read: () => current,
    save: next => { if (shouldFail) throw Error('disk failure'); current = next; }, now: () => 0, timeoutMs: 100 });
  assert.match((await service()).error!, /disk failure/);
  shouldFail = false;
  assert.equal((await service('', true)).status, 'ready');
  current = { ...current, languageServers: [] }; shouldFail = true;
  assert.match((await service()).error!, /disk failure/);
});

test('超时不会应用后来返回的结果，强制刷新可以恢复', async () => {
  let release!: (value: LocalComponentReport) => void;
  const setup = fixture(() => new Promise(resolve => { release = resolve; }));
  const pending = setup.service('D:/project');
  assert.match((await pending).error!, /超时/);
  release(report());
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(setup.counts().saves, 0);
  const retry = setup.service('D:/project', true);
  release(report());
  assert.equal((await retry).status, 'ready');
});

test('关闭时完全不探测；无项目不偷偷使用默认工作区', async () => {
  const setup = fixture();
  setup.set({ autoDetectLocalComponents: false });
  assert.equal((await setup.service()).status, 'disabled');
  assert.equal(setup.counts().scans, 0);
  setup.set({ autoDetectLocalComponents: true });
  const result = await setup.service();
  assert.equal(result.report?.workspacePath, '');
});

test('缓存命中仍尊重刚删除的忽略列表，超过八个工作区淘汰旧缓存', async () => {
  const setup = fixture();
  await setup.service('D:/project');
  setup.set({ languageServers: [], ignoredLocalComponents: ['gopls'] });
  await setup.service('D:/project');
  assert.equal(setup.read().languageServers.length, 0);
  for (let index = 0; index < 9; index++) await setup.service('D:/fixture-' + index);
  const count = setup.counts().scans;
  await setup.service('D:/project');
  assert.equal(setup.counts().scans, count + 1);
});

test('任务上下文只提供发现事实并声明未验证和授权，不宣称组件已运行', () => {
  const text = localComponentContext({ status: 'ready', report: report() });
  assert.match(text, /gopls/);
  assert.ok(!text.includes('C:/tools/gopls.exe'));
  assert.match(text, /不代表版本、SDK、LSP握手或项目验证通过/);
  assert.match(text, /执行仍遵守审批/);
  assert.match(text, /不得静默安装/);
  assert.match(localComponentContext({ status: 'error', error: 'do not leak detail' }), /识别失败/);
  assert.match(localComponentContext({ status: 'disabled' }), /已关闭/);
  assert.match(localComponentContext({ status: 'ready' }), /\[\]/);
});

test('任务环境准备支持取消，不等待本机扫描完成，完成后释放监听器', async () => {
  const controller = new AbortController();
  const pending = localComponentTaskContext('D:/project', controller.signal, () => new Promise(() => undefined));
  controller.abort(new Error('fixture stopped'));
  await assert.rejects(pending, /fixture stopped/);
  await assert.rejects(localComponentTaskContext('D:/project', controller.signal), /fixture stopped/);
  const active = new AbortController();
  const setup = fixture();
  assert.match(await localComponentTaskContext('D:/project', active.signal, setup.service), /Go LSP/);
  assert.match(await localComponentTaskContext('D:/project', undefined, setup.service), /Go LSP/);
  active.abort();
});
