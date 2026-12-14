import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createLocalToolMaintenance } from '../api/localToolMaintenance';
import { maintenanceProposalRequest } from '../api/localToolMaintenanceProposal';
import { deferred, maintenanceFixture, maintenanceView } from './local-tool-maintenance.fixture';
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
async function prepared() {
  const result = maintenanceFixture(); const { controller } = result; await controller.start();
  const view = controller.getSnapshot().view!;
  controller.edit({ contract: { ...view.contract, name: '维护后的名称' }, intent: { ...view.intent, notes: '明确改变名称', allowed: ['name'] } });
  await controller.save(); return result;
}
async function verified() {
  const result = await prepared(); const { controller } = result;
  await controller.action({ kind: 'destination' }); await controller.action({ kind: 'freeze', confirmed: true });
  await controller.action({ kind: 'regress', candidateId: controller.getSnapshot().view!.candidate!.id }); return result;
}
async function requestReady() {
  const result = await prepared(); await result.controller.prepareProposal(['new'], 'provider', 'model'); return result;
}
test('start is idempotent and disposal closes exactly once', async () => {
  const { fixture, controller } = maintenanceFixture(); let notifications = 0; const unsubscribe = controller.subscribe(() => { notifications += 1; });
  await controller.start(); await controller.start(); assert.equal(fixture.calls.filter(call => call.command.endsWith('_begin')).length, 1);
  assert.equal(controller.getSnapshot().view!.baseline.version, 1); assert.ok(notifications); unsubscribe();
  await controller.dispose(); await controller.dispose(); await controller.start(); await controller.action({ kind: 'snapshot' });
  assert.equal(fixture.calls.filter(call => call.command.endsWith('_close')).length, 1);
});
test('late opening response is closed rather than leaking after disposal', async () => {
  const { fixture, controller } = maintenanceFixture(); const wait = deferred<unknown>(); fixture.delay = 'local_tool_maintenance_begin'; fixture.wait = wait.promise;
  const opening = controller.start(); await tick(); await controller.dispose(); wait.resolve({ sessionId: 'late', view: fixture.view }); await opening;
  assert.ok(fixture.calls.some(call => call.command.endsWith('_close') && call.args?.sessionId === 'late')); assert.equal(controller.getSnapshot().sessionId, undefined);
});
test('opening error and premature actions fail without fabricated view', async () => {
  const { fixture, controller } = maintenanceFixture(); fixture.fail = 'local_tool_maintenance_begin'; await controller.start();
  assert.match(controller.getSnapshot().error, /fixture rejected/); assert.equal(controller.getSnapshot().view, undefined);
  await controller.save(); await controller.action({ kind: 'diagnose' }); assert.match(controller.getSnapshot().error, /尚未准备/);
  await controller.cancel(); await controller.dispose();
});
test('dirty edits withdraw native evidence before next action and preserve draft on failure', async () => {
  const { fixture, controller } = await verified(); const state = controller.getSnapshot();
  controller.edit({ contract: { ...state.draft!.contract, name: '再次改名' }, intent: state.draft!.intent });
  assert.equal(controller.getSnapshot().view!.candidate, null); assert.equal(controller.getSnapshot().view!.regression, null);
  fixture.fail = 'update'; await controller.save(); assert.equal(controller.getSnapshot().dirty, true); assert.equal(controller.getSnapshot().draft!.contract.name, '再次改名');
  fixture.fail = ''; await controller.save(); assert.equal(controller.getSnapshot().dirty, false);
  const actions = fixture.calls.map(call => (call.args?.action as { kind?: string })?.kind); assert.ok(actions.includes('invalidate'));
  await controller.dispose();
});
test('failed native invalidation blocks all later mutation instead of reusing old checks', async () => {
  const { fixture, controller } = await prepared(); fixture.fail = 'invalidate'; controller.edit(controller.getSnapshot().draft!); await tick();
  const before = fixture.calls.length; await controller.action({ kind: 'freeze', confirmed: true }); assert.match(controller.getSnapshot().error, /撤销失败/);
  assert.ok(!fixture.calls.slice(before).some(call => (call.args?.action as { kind?: string })?.kind === 'freeze')); await controller.dispose();
});
test('serial operations and edits during non-model work do not race', async () => {
  const { fixture, controller } = await prepared(); const wait = deferred<unknown>(); fixture.delay = 'diagnose'; fixture.wait = wait.promise;
  const running = controller.action({ kind: 'diagnose' }); await tick(); const before = fixture.calls.length;
  await controller.action({ kind: 'freeze', confirmed: true }); controller.edit(controller.getSnapshot().draft!); assert.equal(fixture.calls.length, before);
  wait.resolve(fixture.view); await running; await controller.dispose();
});
test('complete regression confirmation is exact and activation releases workspace lease', async () => {
  const { fixture, controller } = await verified(); const report = controller.getSnapshot().view!.regression!;
  await controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: report.verificationId, confirmed: false });
  assert.match(controller.getSnapshot().error, /已变化/); assert.equal(fixture.acquisitions, 0);
  await controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: 'wrong', confirmed: true }); assert.equal(fixture.acquisitions, 0);
  await controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: report.verificationId, confirmed: true });
  assert.equal(controller.getSnapshot().view!.activated!.version, 2); assert.equal(fixture.acquisitions, 1); assert.equal(fixture.releases, 1);
  controller.edit(controller.getSnapshot().draft!); assert.equal(controller.getSnapshot().dirty, false); await controller.dispose();
});
test('failed regression cannot activate and native failure releases lease', async () => {
  const { fixture, controller } = await verified(); const report = controller.getSnapshot().view!.regression!;
  fixture.view.regression!.passed = false; await controller.action({ kind: 'snapshot' });
  await controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: report.verificationId, confirmed: true }); assert.equal(fixture.acquisitions, 0);
  fixture.view.regression!.passed = true; await controller.action({ kind: 'snapshot' }); fixture.fail = 'activate'; fixture.snapshotFails = true;
  await controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: report.verificationId, confirmed: true });
  assert.equal(fixture.releases, 1); assert.equal(controller.getSnapshot().view!.regression, null); await controller.dispose();
});
test('workspace conflict prevents mutation before native activation', async () => {
  const { fixture, controller } = await verified(); fixture.acquireFails = true; const report = controller.getSnapshot().view!.regression!;
  await controller.action({ kind: 'activate', candidateId: report.candidateId, verificationId: report.verificationId, confirmed: true });
  assert.match(controller.getSnapshot().error, /workspace busy/); assert.equal(fixture.releases, 0); assert.equal(controller.getSnapshot().view!.activated, null); await controller.dispose();
});
test('preview is separate from paid send and uses request object identity', async () => {
  const { fixture, controller } = await requestReady(); const request = controller.getSnapshot().request!;
  assert.equal(fixture.proposals, 0); assert.match(controller.getSnapshot().costPreview!, /价格/);
  await controller.propose(false, request); assert.equal(fixture.proposals, 0);
  await controller.prepareProposal(['new'], 'provider', 'model'); const exact = controller.getSnapshot().request!;
  await controller.propose(true, structuredClone(exact)); assert.equal(fixture.proposals, 0);
  await controller.prepareProposal(['new'], 'provider', 'model'); await controller.propose(true, controller.getSnapshot().request);
  assert.equal(fixture.proposals, 1); assert.equal(controller.getSnapshot().draft!.contract.name, 'AI 建议名称');
  assert.equal(controller.getSnapshot().view!.cases[0].revisions.length, 0); assert.equal(controller.getSnapshot().request, undefined); await controller.dispose();
});
test('paid failure is counted once with no hidden retry', async () => {
  const { fixture, controller } = await requestReady(); fixture.proposalFails = true; await controller.propose(true, controller.getSnapshot().request);
  assert.equal(fixture.proposals, 1); assert.equal(controller.getSnapshot().modelRequests, 1); assert.match(controller.getSnapshot().error, /计费/); await controller.dispose();
});
test('editing during model request aborts stale reply and withdrawals are serialized', async () => {
  const { fixture, controller } = await requestReady(); const wait = deferred<unknown>(); fixture.wait = wait.promise;
  const proposing = controller.propose(true, controller.getSnapshot().request); await tick();
  const draft = controller.getSnapshot().draft!; controller.edit({ ...draft, contract: { ...draft.contract, name: '用户新草稿' } });
  wait.resolve(undefined); await proposing; assert.equal(controller.getSnapshot().draft!.contract.name, '用户新草稿'); assert.equal(controller.getSnapshot().request, undefined);
  await controller.save(); await controller.dispose();
});
test('stop aborts model and native request; close during model work suppresses late update', async () => {
  const { fixture, controller } = await requestReady(); const wait = deferred<unknown>(); fixture.wait = wait.promise;
  const proposing = controller.propose(true, controller.getSnapshot().request); await tick(); await controller.cancel(); wait.resolve(undefined); await proposing;
  assert.ok(fixture.calls.some(call => call.command.endsWith('_cancel'))); assert.equal(controller.getSnapshot().draft!.contract.name, '维护后的名称');
  fixture.wait = undefined; fixture.fail = 'local_tool_maintenance_cancel'; await controller.cancel(); assert.match(controller.getSnapshot().error, /停止请求失败/);
  fixture.fail = ''; await controller.prepareProposal(['new'], 'provider', 'model'); const wait2 = deferred<unknown>(); fixture.wait = wait2.promise;
  const late = controller.propose(true, controller.getSnapshot().request); await tick(); await controller.dispose(); wait2.resolve(undefined); await late; await controller.cancel();
  assert.equal(fixture.proposals, 2);
});
test('remove, diagnose, explicit revise and rollback are routed without model use', async () => {
  const { fixture, controller } = await prepared();
  await controller.action({ kind: 'addCase', request: { role: 'historyError', label: '历史例外', expectReject: true, privacy: 'sanitizedByUser', confirmed: true } });
  await controller.action({ kind: 'diagnose' }); assert.equal(controller.getSnapshot().view!.diagnoses.length, 2);
  await controller.action({ kind: 'revise', id: 'case-1', reject: true, reason: '独立修订', confirmed: true });
  await controller.action({ kind: 'removeCase', id: 'case-1' });
  await controller.action({ kind: 'reviewVersion', id: 'other' }); await controller.action({ kind: 'switch', reviewId: 'review', reason: '恢复', confirmed: true });
  assert.ok(controller.getSnapshot().view!.activated); assert.equal(fixture.proposals, 0); await controller.dispose();
});
test('purge requires exact review and lease, and audit cleanup is explicit', async () => {
  const { fixture, controller } = await prepared(); await controller.action({ kind: 'purge', reviewId: 'missing', confirmed: true }); assert.equal(fixture.acquisitions, 0);
  await controller.action({ kind: 'reviewPurge', id: 'inactive' });
  await controller.action({ kind: 'purge', reviewId: 'purge-review', confirmed: false }); assert.equal(fixture.acquisitions, 0);
  await controller.action({ kind: 'purge', reviewId: 'purge-review', confirmed: true }); assert.equal(fixture.acquisitions, 1); assert.equal(fixture.releases, 1); assert.match(controller.getSnapshot().notice, /原始文件未删除/);
  await controller.action({ kind: 'clearAudit', id: 'one', revision: 'r1', confirmed: true }); await controller.dispose();
});
test('failed native action recovers snapshot while keeping original error', async () => {
  const { fixture, controller } = await prepared(); fixture.fail = 'diagnose'; await controller.action({ kind: 'diagnose' });
  assert.match(controller.getSnapshot().error, /diagnose/); assert.ok(fixture.calls.some(call => (call.args?.action as { kind: string })?.kind === 'snapshot')); await controller.dispose();
});
test('proposal builder rejects missing model, missing preview, goal and byte overruns', () => {
  const view = maintenanceView(); const draft = { contract: view.contract, intent: { ...view.intent, notes: 'change', allowed: ['name' as const] } };
  assert.throws(() => maintenanceProposalRequest(view, draft, '', 'model'), /选择模型/);
  assert.throws(() => maintenanceProposalRequest(view, draft, 'provider', ''), /选择模型/);
  assert.throws(() => maintenanceProposalRequest(view, draft, 'provider', 'model'), /预览/); view.preview = { rows: [['safe']] };
  assert.throws(() => maintenanceProposalRequest(view, { ...draft, intent: view.intent }, 'provider', 'model'), /修改目标/);
  assert.throws(() => maintenanceProposalRequest(view, { ...draft, intent: { ...draft.intent, notes: 'x'.repeat(4001) } }, 'provider', 'model'), /修改目标/);
  const request = maintenanceProposalRequest(view, draft, 'provider', 'model'); assert.match(request.messages[0].content as string, /禁止/);
  const sent = JSON.parse(request.messages[1].content as string); assert.equal(sent.baseline.toolId, view.baseline.toolId); assert.equal(sent.allowedScopes[0], 'name'); assert.ok(!JSON.stringify(sent).includes('D:/'));
  view.preview = { text: '中'.repeat(10000) }; assert.throws(() => maintenanceProposalRequest(view, draft, 'provider', 'model'), /24 KiB/);
});
test('defaults reuse existing proposal executor, budget estimate, accounting and single provider boundaries', () => {
  const controller = readFileSync(new URL('../api/localToolMaintenance.ts', import.meta.url), 'utf8');
  const executor = readFileSync(new URL('../api/localToolProposal.ts', import.meta.url), 'utf8');
  assert.match(controller, /propose: proposeLocalTool/); assert.match(controller, /estimateUsageReservation/);
  assert.match(executor, /singleProvider: true, maxAttempts: 1/); assert.match(executor, /accountRequestUsage/);
  assert.match(executor, /result.toolCalls.length/); assert.ok(!controller.includes('fetch('));
});
test('default estimate uses only isolated synthetic pricing and distinguishes unknown from zero', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } } });
  try {
    const view = maintenanceView(); view.preview = { rows: [['synthetic']] }; view.intent = { ...view.intent, notes: '只改名称', allowed: ['name'] };
    const controller = createLocalToolMaintenance(view.baseline.id, { invoke: async <Result>(command: string) => structuredClone(command.endsWith('_begin') ? { sessionId: 'isolated', view } : view) as Result });
    await controller.start(); await controller.prepareProposal(['new'], 'synthetic', 'model'); assert.match(controller.getSnapshot().costPreview!, /费用未知/);
    storage.set('codeghost.provider-config.v1', JSON.stringify({ providers: { synthetic: { pricing: { model: { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 3, multiplier: 1.5 } } } } }));
    await controller.prepareProposal(['new'], 'synthetic', 'model'); assert.match(controller.getSnapshot().costPreview!, /保守预占约 ¥/); await controller.dispose();
  } finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else Reflect.deleteProperty(globalThis, 'localStorage'); }
});
