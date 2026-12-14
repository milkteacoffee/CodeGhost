import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalToolMaker } from '../api/localToolMaker';
import { describeLocalTool, initialLocalToolContract, type FrozenLocalTool,
  type LocalToolContract, type LocalToolPreview, type LocalToolTrial } from '../api/localToolTypes';
import { localToolProposalRequest, parseLocalToolProposal } from '../api/localToolProposal';

const preview: LocalToolPreview = { inputs: [{ name: 'a.csv', sha256: 'a'.repeat(64), headers: ['sku'],
  rows: [['0007']], totalRows: 1, shownRows: 1, cellCharacterLimit: 80 }],
  expected: { name: 'expected.csv', sha256: 'b'.repeat(64), headers: ['sku'], rows: [['0007']],
    totalRows: 1, shownRows: 1, cellCharacterLimit: 80 }, notice: 'local preview' };
const verified = { passed: true, counts: { processed: 1, accepted: 1, rejected: 0, skipped: 0,
  issuesTotal: 0, issues: [], rules: { select: 1 } }, differenceCount: 0, differences: [], uncovered: ['finite samples'], outputSha256: 'out' };
const trial: LocalToolTrial = { candidateId: 'candidate', verificationId: 'proof', training: verified, holdout: verified,
  passed: true, artifacts: [] };
function deferred<Result>() {
  let resolve!: (value: Result) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Result>((done, fail) => { resolve = done; reject = fail; });
  return { resolve, reject, promise };
}

function fixture(options: { fail?: string; delayed?: string; gate?: ReturnType<typeof deferred<unknown>>;
  proposed?: unknown; proposeGate?: ReturnType<typeof deferred<unknown>>; refused?: boolean; failOnActivate?: boolean } = {}) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let modelCalls = 0; let releases = 0; let acquisitions = 0;
  const selection = { samples: { inputs: [{ path: 'D:/private/a.csv', identity: 'input', sha256: 'a', name: 'a.csv', bytes: 12 }],
    holdout: [{ path: 'D:/private/held.csv', identity: 'held', sha256: 'h', name: 'HOLDOUT_SECRET.csv', bytes: 12 }] },
  destination: { path: 'D:/output', identity: 'directory' } };
  const maker = createLocalToolMaker({
    invoke: async <Result>(command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === options.fail) throw new Error('synthetic native failure');
      if (command === 'local_tool_run' && args?.verificationId && options.failOnActivate) throw new Error('artifact changed');
      if (command === options.delayed) return await options.gate!.promise as Result;
      const contract = args?.contract as LocalToolContract ?? initialLocalToolContract();
      const results: Record<string, unknown> = { local_tool_begin: 'session', local_tool_pick: selection,
        local_tool_preview: preview, local_tool_validate: contract,
        local_tool_freeze: { candidateId: 'candidate', frozen: { contract, destination: selection.destination } } as FrozenLocalTool,
        local_tool_run: args?.verificationId ? { version: 1, toolId: 'tool', candidateId: 'candidate',
          verificationId: 'proof', manifestPath: 'D:/output/tool.version.json', artifacts: [] } : trial,
        local_tool_cancel: true };
      return results[command] as Result;
    },
    propose: async (_request, signal) => {
      modelCalls++;
      if (options.proposeGate) return options.proposeGate.promise;
      signal.throwIfAborted();
      return options.proposed ?? initialLocalToolContract(['sku']);
    },
    acquire: (path, readOnly) => {
      assert.equal(path, 'D:/output'); assert.equal(readOnly, false); acquisitions++;
      if (options.refused) throw new Error('workspace conflict');
      return { bindNative: async () => { throw new Error('Native run owns its own registry lease'); }, release: () => { releases++; } };
    },
  });
  return { maker, calls, modelCalls: () => modelCalls, releases: () => releases, acquisitions: () => acquisitions };
}

test('纯规则完整制作闭环无需模型，确认前不能运行/激活', async () => {
  const value = fixture(); const { maker } = value; const events: unknown[] = [];
  const unsubscribe = maker.subscribe(() => events.push(maker.getSnapshot().busy));
  await maker.start(); await maker.start(); assert.equal(value.calls.filter(item => item.command === 'local_tool_begin').length, 1);
  await maker.trial(); assert.match(maker.getSnapshot().error, /确认冻结/);
  await maker.activate(true); assert.equal(maker.getSnapshot().activation, undefined);
  await maker.select('inputs'); await maker.preview(); maker.usePreviewHeaders();
  assert.deepEqual(maker.getSnapshot().contract.fields.map(item => item.name), ['sku']);
  await maker.freeze(false); assert.equal(maker.getSnapshot().frozen, undefined);
  await maker.freeze(true); await maker.trial(); assert.equal(maker.getSnapshot().trial?.passed, true);
  await maker.activate(false); assert.equal(maker.getSnapshot().activation, undefined);
  await maker.activate(true); assert.equal(maker.getSnapshot().activation?.version, 1);
  assert.equal(value.modelCalls(), 0); assert.equal(value.acquisitions(), 2); assert.equal(value.releases(), 2);
  assert(events.includes('running')); assert.equal(maker.getSnapshot().busy, null);
  const previous = maker.getSnapshot().contract; maker.setContract(initialLocalToolContract());
  assert.equal(maker.getSnapshot().contract, previous);
  unsubscribe(); await maker.dispose();
});

test('旧候选经编辑立即失效，重选和重新冻结也清除旧验证', async () => {
  const { maker, calls } = fixture(); await maker.start(); await maker.freeze(true); await maker.trial();
  maker.setContract({ ...maker.getSnapshot().contract, name: 'changed' });
  assert.equal(maker.getSnapshot().trial, undefined); assert.equal(maker.getSnapshot().frozen, undefined);
  await maker.activate(true); assert.equal(maker.getSnapshot().activation, undefined);
  await maker.freeze(true); await maker.trial(); await maker.select('holdout');
  assert.equal(maker.getSnapshot().trial, undefined); assert.equal(maker.getSnapshot().frozen, undefined);
  assert(calls.some(item => item.command === 'local_tool_invalidate'));
  await maker.freeze(true); await maker.trial(); await maker.freeze(true);
  assert.equal(maker.getSnapshot().trial, undefined);
});

test('修改白话规则后撤销旧发送授权和验证', async () => {
  const { maker } = fixture(); await maker.start(); await maker.preview();
  maker.prepareProposal({ providerId: 'synthetic', model: 'model' }); assert(maker.getSnapshot().request);
  maker.setNotes('不要删除零库存'); assert.equal(maker.getSnapshot().request, undefined);
  assert.equal(maker.getSnapshot().notes, '不要删除零库存');
});

test('模型发送须逐次授权，预览仅包含制作数据，没有本地路径/保留样本', async () => {
  const value = fixture(); const { maker } = value; await maker.start(); await maker.select('inputs'); await maker.preview();
  maker.prepareProposal({ providerId: 'synthetic', model: '' }); assert.match(maker.getSnapshot().error, /选择模型/);
  maker.prepareProposal({ providerId: 'synthetic', model: 'model' });
  const request = maker.getSnapshot().request!;
  assert(!JSON.stringify(request).includes('HOLDOUT_SECRET')); assert(!JSON.stringify(request).includes('D:/private'));
  assert(JSON.stringify(request).includes('0007'));
  await maker.propose(false); assert.equal(value.modelCalls(), 0);
  await maker.propose(true); assert.equal(value.modelCalls(), 1);
  assert.equal(maker.getSnapshot().request, undefined); assert.equal(maker.getSnapshot().frozen, undefined);
  assert(value.calls.some(item => item.command === 'local_tool_validate'));
  assert.equal(maker.getSnapshot().contract.fields[0].name, 'sku');
});

test('未预览不能构造模型请求，未配置模型不影响手工合同', async () => {
  const { maker } = fixture(); maker.usePreviewHeaders(); assert.match(maker.getSnapshot().error, /预览/);
  maker.prepareProposal({ providerId: 'p', model: 'm' }); assert.equal(maker.getSnapshot().request, undefined);
  maker.setContract(initialLocalToolContract(['id'])); assert.equal(maker.getSnapshot().contract.fields[0].name, 'id');
  await maker.start(); await maker.propose(true); assert.match(maker.getSnapshot().error, /授权/);
});

test('模型无效权限草稿被原生合同校验拒绝，不覆盖原规则', async () => {
  const value = fixture({ fail: 'local_tool_validate', proposed: { command: 'bad' } }); const { maker } = value;
  await maker.start(); await maker.preview(); maker.prepareProposal({ providerId: 'p', model: 'm' });
  const before = maker.getSnapshot().contract; await maker.propose(true);
  assert.equal(maker.getSnapshot().contract, before); assert.equal(maker.getSnapshot().frozen, undefined);
  assert.match(maker.getSnapshot().error, /失败或取消也可能产生模型费用/);
});

test('模型取消后即使迟到返回也不能采用草稿', async () => {
  const gate = deferred<unknown>(); const value = fixture({ proposeGate: gate }); const { maker } = value;
  await maker.start(); await maker.preview(); maker.prepareProposal({ providerId: 'p', model: 'm' });
  const before = maker.getSnapshot().contract; const pending = maker.propose(true);
  await new Promise(resolve => setImmediate(resolve)); await maker.cancel();
  gate.resolve(initialLocalToolContract(['late'])); await pending;
  assert.equal(maker.getSnapshot().contract, before); assert.equal(maker.getSnapshot().busy, null);
});

test('任务失败仍释放锁，冲突时根本不调用原生执行', async () => {
  for (const options of [{ fail: 'local_tool_run' }, { refused: true }]) {
    const value = fixture(options); await value.maker.start(); await value.maker.freeze(true); await value.maker.trial();
    assert.equal(value.maker.getSnapshot().trial, undefined); assert.equal(value.maker.getSnapshot().activation, undefined);
    assert.equal(value.maker.getSnapshot().busy, null);
    assert.equal(value.releases(), options.refused ? 0 : 1);
    if (options.refused) assert(!value.calls.some(item => item.command === 'local_tool_run'));
  }
});

test('重复点击只运行一次；编辑后迟到的验证不得恢复成功', async () => {
  const gate = deferred<unknown>(); const { maker, calls } = fixture({ delayed: 'local_tool_run', gate });
  await maker.start(); await maker.freeze(true); const pending = maker.trial();
  await new Promise(resolve => setImmediate(resolve)); await maker.trial();
  assert.equal(calls.filter(item => item.command === 'local_tool_run').length, 1);
  maker.setContract({ ...maker.getSnapshot().contract, name: 'new' }); gate.resolve(trial); await pending;
  assert.equal(maker.getSnapshot().trial, undefined); assert.equal(maker.getSnapshot().busy, null);
});

test('撤销旧验证失败时 fail closed，不能继续冻结/执行', async () => {
  const value = fixture({ fail: 'local_tool_invalidate' }); await value.maker.start();
  value.maker.setNotes('changed'); await value.maker.freeze(true);
  assert.equal(value.maker.getSnapshot().frozen, undefined);
  assert(!value.calls.some(item => item.command === 'local_tool_freeze'));
});

test('关闭期间迟到的原生会话及时释放，重复 dispose 不重复关闭', async () => {
  const gate = deferred<unknown>(); const value = fixture({ delayed: 'local_tool_begin', gate });
  const pending = value.maker.start(); await new Promise(resolve => setImmediate(resolve));
  await value.maker.dispose(); gate.resolve('late-session'); await pending; await value.maker.dispose();
  assert.equal(value.calls.filter(item => item.command === 'local_tool_close').length, 1);
  assert.equal(value.maker.getSnapshot().sessionId, undefined);
});

test('打开/预览/选择/取消失败可见且不变成可用状态', async () => {
  for (const command of ['local_tool_begin', 'local_tool_preview', 'local_tool_pick', 'local_tool_cancel']) {
    const value = fixture({ fail: command }); await value.maker.start();
    if (command === 'local_tool_preview') await value.maker.preview();
    if (command === 'local_tool_pick') await value.maker.select('expected');
    if (command === 'local_tool_cancel') await value.maker.cancel();
    assert(value.maker.getSnapshot().error); assert.equal(value.maker.getSnapshot().activation, undefined);
    assert.equal(value.maker.getSnapshot().busy, null);
  }
});

test('请求和模型 JSON 有界，非 JSON/多余文字不能伪造合同', () => {
  const input = { providerId: 'p', model: 'm', preview, contract: initialLocalToolContract(), notes: '' };
  assert.equal(localToolProposalRequest(input).messages.length, 2);
  assert.throws(() => localToolProposalRequest({ ...input, notes: 'x'.repeat(4001) }), /4000/);
  const large = { ...preview, notice: 'x'.repeat(25 * 1024) };
  assert.throws(() => localToolProposalRequest({ ...input, preview: large }), /24 KiB/);
  assert.deepEqual(parseLocalToolProposal('{"schemaVersion":1}'), { schemaVersion: 1 });
  const fence = String.fromCharCode(96).repeat(3);
  assert.deepEqual(parseLocalToolProposal(fence + 'json\n{"schemaVersion":1}\n' + fence), { schemaVersion: 1 });
  assert.throws(() => parseLocalToolProposal('done {"x":1}'), /JSON/);
  assert.throws(() => parseLocalToolProposal('x'.repeat(64 * 1024 + 1)), /64 KiB/);
});

test('白话规则披露类型、过滤、重复政策、公式限制与编码', () => {
  const contract = initialLocalToolContract(); contract.fields[2].kind = 'nonNegativeInteger';
  contract.fields[0].required = false; contract.uniqueKey = ['sku', 'warehouse'];
  contract.filters = [{ field: 'quantity', op: 'gt', value: '0' }];
  const text = describeLocalTool(contract).join('\n');
  for (const word of ['前导零', '0 有效', '可空', 'sku + warehouse', '大于', '公式', '整批失败', 'UTF-8 BOM', 'CRLF']) assert(text.includes(word));
});

test('分隔符改变撤销旧预览，激活被拒绝后清除旧通过结果', async () => {
  const value = fixture(); await value.maker.start(); await value.maker.preview();
  value.maker.setContract({ ...value.maker.getSnapshot().contract, delimiter: 'semicolon' });
  assert.equal(value.maker.getSnapshot().preview, undefined);
  await value.maker.freeze(true); await value.maker.trial();
  const failed = fixture({ failOnActivate: true });
  await failed.maker.start(); await failed.maker.freeze(true); await failed.maker.trial();
  assert(failed.maker.getSnapshot().trial?.passed);
  await failed.maker.activate(true);
  assert.equal(failed.maker.getSnapshot().trial, undefined);
});
