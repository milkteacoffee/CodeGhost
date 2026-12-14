import { createLocalToolMaintenance } from '../api/localToolMaintenance';
import { initialLocalToolContract } from '../api/localToolTypes';
import type { MaintenanceAction, MaintenanceView } from '../api/localToolMaintenanceTypes';
export function maintenanceView(): MaintenanceView {
  const contract = { ...initialLocalToolContract(), toolId: 'stock', name: '库存整理' };
  const manifest = { path: 'D:/synthetic/v1/tool.version.json', name: 'tool.version.json', identity: 'manifest', bytes: 500, sha256: 'a'.repeat(64) };
  const entry = { id: manifest.sha256, manifest, root: { path: 'D:/synthetic/v1', identity: 'v1' }, toolId: 'stock', version: 1,
    candidateId: 'b'.repeat(64), verificationId: 'c'.repeat(64), contract, registeredAt: 1 };
  const source = { path: 'D:/synthetic/input.csv', name: 'input.csv', identity: 'source', bytes: 40, sha256: 'd'.repeat(64) };
  return { baseline: entry, catalogRevision: 'r1', versions: [entry], contract, intent: { category: 'businessRule', notes: '', allowed: [], compatibility: 'preserve' },
    cases: [{ id: 'initial', label: '受保护的旧案例', role: 'protected', inherited: true, originVersion: entry.id, inputs: [source],
      expected: { kind: 'output', source: { ...source, path: 'D:/synthetic/expected.csv', identity: 'expected' } }, revisions: [], privacy: 'approvedLocal' }],
    destination: null, candidate: null, regression: null, review: null, activated: null, trials: 0, changes: [], preview: null, purgeReview: null, notice: null,
    artifacts: [], diagnoses: [] };
}
export function maintenanceFixture() {
  const fixture = { view: maintenanceView(), calls: [] as Array<{ command: string; args?: Record<string, unknown> }>,
    proposals: 0, acquisitions: 0, releases: 0, fail: '', snapshotFails: false, acquireFails: false, proposalFails: false,
    wait: undefined as Promise<unknown> | undefined, delay: '', failRegression: false, caseSequence: 0 };
  const controller = createLocalToolMaintenance(fixture.view.baseline.id, {
    acquire() { fixture.acquisitions += 1; if (fixture.acquireFails) throw new Error('workspace busy'); return { release() { fixture.releases += 1; }, async bindNative() {} }; },
    estimate: async () => '测试价格预览 ¥0.001，不是真实费用',
    propose: async (_request, signal) => { fixture.proposals += 1; if (fixture.wait) await fixture.wait; signal.throwIfAborted(); if (fixture.proposalFails) throw new Error('provider rejected'); return { ...fixture.view.contract, name: 'AI 建议名称' }; },
    invoke: async <Result>(command: string, args?: Record<string, unknown>): Promise<Result> => {
      fixture.calls.push({ command, args });
      const action = args?.action as MaintenanceAction | undefined;
      if (command === fixture.fail || action?.kind === fixture.fail || action?.kind === 'snapshot' && fixture.snapshotFails) throw new Error('fixture rejected ' + fixture.fail);
      if ((command === fixture.delay || action?.kind === fixture.delay) && fixture.wait) return await fixture.wait as Result;
      let result: unknown;
      if (command === 'local_tool_maintenance_begin') result = { sessionId: 'session', view: fixture.view };
      if (command === 'local_tool_maintenance_action' && action) {
        const view = fixture.view;
        const invalidate = () => { view.candidate = null; view.regression = null; view.review = null; view.preview = null; view.purgeReview = null; };
        if (action.kind === 'invalidate') invalidate();
        if (action.kind === 'update') { invalidate(); view.contract = action.draft.contract; view.intent = action.draft.intent; }
        if (action.kind === 'destination') { invalidate(); view.destination = { path: 'D:/synthetic/v2', identity: 'v2' }; }
        if (action.kind === 'addCase') {
          invalidate(); fixture.caseSequence += 1; const request = action.request;
          view.cases.push({ ...structuredClone(view.cases[0]), id: 'case-' + fixture.caseSequence, label: request.label,
            role: request.role, inherited: false, originVersion: '', privacy: request.privacy, expected: request.expectReject ? { kind: 'reject' } : structuredClone(view.cases[0].expected) });
        }
        if (action.kind === 'removeCase') { invalidate(); view.cases = view.cases.filter(item => item.id !== action.id); }
        if (action.kind === 'diagnose') view.diagnoses = view.cases.map(item => ({ caseId: item.id, category: 'businessRule', matchesExpected: false, evidence: '旧规则与独立预期有差异；不是维护授权' }));
        if (action.kind === 'revise') {
          invalidate(); const item = view.cases.find(item => item.id === action.id)!;
          item.revisions.push({ previous: item.expected, reason: action.reason, at: 2 }); item.expected = { kind: 'reject' };
        }
        if (action.kind === 'preview') view.preview = { cases: action.caseIds.map(id => ({ id, rows: [['用户选中的制作数据']] })), notice: '不含继承和保留样本' };
        if (action.kind === 'freeze') view.candidate = { id: 'e'.repeat(64), baselineId: view.baseline.id, baselineVersion: 1, catalogRevision: view.catalogRevision,
          version: 2, contract: view.contract, baselineContract: view.baseline.contract, intent: view.intent, cases: view.cases, destination: view.destination!,
          differences: [{ scope: 'name', before: view.baseline.contract.name, after: view.contract.name }] };
        if (action.kind === 'regress') {
          view.trials += 1;
          view.regression = { candidateId: action.candidateId, verificationId: 'f'.repeat(64), passed: !fixture.failRegression,
            cases: view.cases.map(item => ({ id: item.id, label: item.label, role: item.role, passed: !fixture.failRegression, diagnostic: 'businessRule',
              baselinePassed: true, error: fixture.failRegression ? '候选与原预期不符' : null, verification: null, outputSha256: null })), uncovered: ['真实 Tauri/Provider 与跨机验收尚未运行。'] };
        }
        if (action.kind === 'activate') {
          const entry = { ...view.baseline, id: '2'.repeat(64), version: 2, contract: view.contract };
          view.activated = entry; view.versions.push(entry); view.notice = '新版本已事务切换，旧版本保留';
        }
        if (action.kind === 'reviewVersion') {
          const target = { ...view.baseline, id: '3'.repeat(64), version: 2 };
          view.versions = [view.baseline, target]; view.review = { id: 'review', baselineId: view.baseline.id, target, catalogRevision: view.catalogRevision, caseCount: 5, warning: '回退不会撤销旧成果' };
        }
        if (action.kind === 'switch') { view.activated = view.review!.target; view.notice = '版本已切换，旧成果不撤销'; }
        if (action.kind === 'reviewPurge') {
          const target = { ...view.baseline, id: action.id, version: 2 }; view.versions = [view.baseline, target];
          view.purgeReview = { id: 'purge-review', targetId: target.id, catalogRevision: view.catalogRevision,
            sources: [view.cases[0].inputs[0]], warning: '仅删除自产 CSV 副本，旧版本将无法重验，不删除原文件' };
        }
        if (action.kind === 'purge') { invalidate(); view.notice = '已删除 1/1 个自产副本，原始文件未删除'; }
        if (action.kind === 'clearAudit') { invalidate(); view.changes = view.changes.filter(item => item.id !== action.id); }
        result = view;
      }
      return structuredClone(result) as Result;
    },
  });
  return { fixture, controller };
}
export function deferred<Result>() {
  let resolve!: (result: Result) => void;
  const promise = new Promise<Result>(done => { resolve = done; }); return { promise, resolve };
}
