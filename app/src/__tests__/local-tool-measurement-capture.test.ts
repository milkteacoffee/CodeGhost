import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalToolMaker } from '../api/localToolMaker';
import { createLocalToolLibrary } from '../api/localToolLibrary';
import { createLocalToolMaintenance } from '../api/localToolMaintenance';
import { createMeasurementCapture } from '../api/localToolMeasurementCapture';
import { initialLocalToolContract, type LocalToolPreview } from '../api/localToolTypes';
import type { DailyRunView } from '../api/localToolLibraryTypes';
import type { MaintenanceAction } from '../api/localToolMaintenanceTypes';
import { maintenanceView, deferred } from './local-tool-maintenance.fixture';
import { measurementFixture } from './local-tool-measurement.fixture';

const identity = { toolId: 'stock', registrationId: 'version-one', version: 1 };
const observed = { requestId: 'receipt', providerId: 'PRIVATE_PROVIDER', model: 'PRIVATE_MODEL', probe: false,
  outcome: 'success' as const, durationMs: 30, usage: { inputTokens: 100, outputTokens: 20 },
  budgetPricing: { inputPerMillion: 1, outputPerMillion: 3, multiplier: 2 } };
test('capture starts, closes and finishes only once and links late priced receipt to original identity', async () => {
  const setup = measurementFixture(); const capture = setup.capture;
  assert.equal(capture.attempt(), undefined); capture.action('failure'); capture.finish('failed'); capture.close();
  capture.start('creation', 'session', { ...identity, version: null, registrationId: null });
  const attempt = capture.attempt(); capture.action('ruleEdit'); capture.action('stopRequested');
  setup.fixture.now = 1100; capture.finish('succeeded', identity, 'native-activation');
  capture.request(attempt, observed); capture.request(undefined, observed); capture.finish('failed'); capture.close();
  await capture.flush();
  const events = setup.getJournal().events;
  assert.equal(events.filter(event => event.kind === 'finish').length, 1); assert.equal(capture.active(), false);
  const receipt = events.find(event => event.kind === 'request')!;
  assert.equal(receipt.estimatedCny, 0.00032); assert.equal(receipt.usageSource, 'providerReported');
  assert.equal(JSON.stringify(events).includes('PRIVATE_PROVIDER'), false); assert.equal(setup.fixture.warnings.length, 0);
  capture.start('maintenance', 'second', identity); setup.fixture.now = 1200; capture.start('reuse', 'third', identity);
  capture.close(); await capture.flush(); assert.equal(setup.getJournal().events.filter(event => event.kind === 'close').length, 2);
});
test('failed/cancelled and estimated/missing usage are explicit, persistence errors cannot change execution', async () => {
  for (const outcome of ['failure', 'cancelled', 'success'] as const) {
    const setup = measurementFixture(); setup.capture.start('maintenance', 'session', identity);
    const attempt = setup.capture.attempt(); setup.capture.request(attempt, { ...observed, outcome, usage: undefined });
    setup.capture.action('versionSwitch', { sourceId: 'change', fromId: 'old', toId: 'new' }); setup.capture.close();
    await setup.capture.flush();
    assert.equal(setup.getJournal().events.find(event => event.kind === 'request')!.estimatedCny, null);
  }
  const setup = measurementFixture(); setup.capture.start('creation', 'session', identity);
  setup.capture.request(setup.capture.attempt(), { ...observed, usage: { ...observed.usage, estimated: true } });
  await setup.capture.flush(); assert.equal(setup.getJournal().events.find(event => event.kind === 'request')!.usageSource, 'tokenEstimate');
  setup.fixture.blocked = true; setup.capture.action('failure'); await setup.capture.flush(); assert.equal(setup.fixture.warnings.length, 1);
});
test('maker sends one original accounting observer and records creation completion without business text', async () => {
  const setup = measurementFixture(); const contract = initialLocalToolContract();
  const file = { name: 'PRIVATE_SAMPLE', sha256: 'a', headers: ['sku'], rows: [['PRIVATE_DATA']], totalRows: 1, shownRows: 1, cellCharacterLimit: 80 };
  const preview: LocalToolPreview = { inputs: [file], expected: file, notice: 'fixture' };
  let activation = false; let passing = false;
  const maker = createLocalToolMaker({ measurements: setup.capture,
    acquire: () => ({ release() {}, async bindNative() {} }),
    propose: async (_request, _signal, observer) => { observer?.(observed); return contract; },
    invoke: async <Result>(command: string, args?: Record<string, unknown>) => {
      const values: Record<string, unknown> = { local_tool_begin: 'maker-session', local_tool_preview: preview,
        local_tool_validate: contract, local_tool_freeze: { candidateId: 'candidate', frozen: { contract, destination: { path: 'D:/synthetic' } } },
        local_tool_run: args?.verificationId ? { toolId: contract.toolId, version: 1, candidateId: 'candidate', manifestPath: 'D:/synthetic/version.json',
          artifacts: [{ path: 'D:/synthetic/version.json', sha256: 'manifest' }] } : { passed: passing, verificationId: 'verified' } };
      if (command === 'local_tool_run' && args?.verificationId) activation = true;
      return values[command] as Result;
    } });
  await maker.start(); maker.setContract(contract); await maker.preview(); maker.prepareProposal({ providerId: 'p', model: 'm' });
  await maker.propose(true); await maker.freeze(true); await maker.trial(); passing = true; await maker.trial();
  await maker.activate(true); await maker.dispose();
  assert.equal(activation, true); assert.equal(setup.getJournal().events.filter(event => event.kind === 'request').length, 1);
  const finish = setup.getJournal().events.find(event => event.kind === 'finish')!;
  assert.equal(finish.registrationId, 'manifest'); assert.equal(finish.status, 'succeeded');
  assert.ok(setup.getJournal().events.some(event => event.kind === 'action' && event.action === 'failure'));
  assert.ok(!JSON.stringify(setup.getJournal()).includes('PRIVATE_DATA'));
});
test('daily fixed runs persist native id and cancelled/failed status and a new activity per batch', async () => {
  for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
    const setup = measurementFixture(); const entry = maintenanceView().baseline;
    let preflightFails = true;
    let selection = { registrationId: entry.id, inputs: [{}], destination: { path: 'D:/synthetic', identity: 'dest' }, preflight: { id: 'prepared', passed: true } };
    const library = createLocalToolLibrary({ measurements: setup.capture, acquire: () => ({ release() {}, async bindNative() {} }),
      invoke: async <Result>(command: string) => {
        const values: Record<string, unknown> = { local_tool_library_begin: 'daily-session', local_tool_library_snapshot: { tools: [{ registration: entry }], runs: [] },
          local_tool_library_select: selection, local_tool_library_pick: selection,
          local_tool_library_preflight: { ...selection, preflight: { ...selection.preflight, passed: !preflightFails } },
          local_tool_library_run: { record: { status, id: 'native-run-' + status, toolId: entry.toolId, registrationId: entry.id, version: 1 } } as DailyRunView };
        return structuredClone(values[command]) as Result;
      } });
    await library.start(); await library.selectTool(entry.id); await library.preflight();
    preflightFails = false; await library.preflight(); await library.run(true);
    selection = { ...selection, preflight: { id: 'new', passed: true } };
    await library.pick('inputs'); await library.cancel(); await library.dispose();
    const journal = setup.getJournal(); assert.equal(journal.events.filter(event => event.kind === 'start').length, 2);
    const finish = journal.events.find(event => event.kind === 'finish')!;
    assert.equal(finish.status, status); assert.equal(finish.sourceId, 'native-run-' + status);
    assert.equal(journal.events.some(event => event.kind === 'modelAttempt'), false);
  }
});
test('maintenance records actual switch audit only once and keeps old identity on historic activity', async () => {
  const setup = measurementFixture(); const view = maintenanceView();
  const target = { ...view.baseline, id: 'target', version: 2 };
  const maintenance = createLocalToolMaintenance(view.baseline.id, { measurements: setup.capture,
    invoke: async <Result>(command: string, args?: Record<string, unknown>) => {
      const action = args?.action as MaintenanceAction | undefined;
      if (action?.kind === 'diagnose') throw Error('forced diagnose failure');
      if (action?.kind === 'regress') view.regression = { candidateId: 'candidate', verificationId: 'verification', passed: false, cases: [], uncovered: [] };
      if (action?.kind === 'switch') {
        view.activated = target; view.changes.push({ id: 'native-switch', toolId: target.toolId, fromId: view.baseline.id, toId: target.id, kind: 'switch', reason: 'PRIVATE_REASON', at: 1001 });
      }
      return structuredClone(command.endsWith('_begin') ? { sessionId: 'maintenance-session', view } : view) as Result;
    } });
  await maintenance.start(); maintenance.edit({ contract: view.contract, intent: view.intent });
  await maintenance.action({ kind: 'diagnose' }); await maintenance.action({ kind: 'regress', candidateId: 'candidate' });
  await maintenance.action({ kind: 'switch', reviewId: 'review', reason: 'PRIVATE_REASON', confirmed: true });
  await maintenance.action({ kind: 'snapshot' }); await maintenance.dispose();
  const events = setup.getJournal().events; assert.equal(events.filter(event => event.kind === 'action' && event.action === 'versionSwitch').length, 1);
  assert.equal(events.find(event => event.kind === 'start')!.version, 1); assert.equal(events.find(event => event.kind === 'finish')!.version, 2);
  assert.ok(!JSON.stringify(events).includes('PRIVATE_REASON'));
  assert.equal(events.filter(event => event.kind === 'action' && event.action === 'failure').length, 2);
});
test('late cancelled maker observer is retained, never accepted as successful activation', async () => {
  const setup = measurementFixture(); const wait = deferred<void>();
  setup.capture.start('creation', 'session', identity); const attempt = setup.capture.attempt();
  const late = wait.promise.then(() => setup.capture.request(attempt, { ...observed, outcome: 'cancelled', usage: undefined }));
  setup.capture.action('stopRequested'); setup.capture.close(); wait.resolve(); await late; await setup.capture.flush();
  assert.equal(setup.getJournal().events.some(event => event.kind === 'finish'), false);
  assert.equal(setup.getJournal().events.filter(event => event.kind === 'request').length, 1);
});
test('default clock/ids and headless persistence guard never enqueue browser locks without storage', async () => {
  const capture = createMeasurementCapture();
  capture.start('creation', 'isolated-headless', identity); capture.close(); await capture.flush();
  const setup = measurementFixture(); setup.capture.start('creation', 'session', identity);
  const attempt = setup.capture.attempt();
  setup.capture.request(attempt, observed); setup.fixture.now += 10; setup.capture.request(attempt, observed);
  setup.capture.request(attempt, { ...observed, durationMs: 31 }); await setup.capture.flush();
  assert.equal(setup.getJournal().events.filter(event => event.kind === 'request').length, 1);
  assert.equal(setup.fixture.warnings.length, 1);
  setup.capture.request(setup.capture.attempt(), { ...observed, requestId: undefined, budgetPricing: undefined });
  await setup.capture.flush(); assert.equal(setup.getJournal().events.filter(event => event.kind === 'request').length, 2);
});
