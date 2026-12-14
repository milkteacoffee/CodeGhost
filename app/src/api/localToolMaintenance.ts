import { invoke } from '@tauri-apps/api/core';
import { workspaceAdmission, type WorkspaceLease } from './workspaceAdmission';
import { proposeLocalTool } from './localToolProposal';
import { createMeasurementCapture, type MeasurementCapture } from './localToolMeasurementCapture';
import { maintenanceProposalRequest } from './localToolMaintenanceProposal';
import type { LocalToolProposalRequest } from './localToolTypes';
import type { MaintenanceAction, MaintenanceDraft, MaintenanceState, MaintenanceView } from './localToolMaintenanceTypes';
export const LOCAL_TOOL_MAINTENANCE_OPEN = 'codeghost:local-tool-maintenance';
interface Dependencies {
  invoke: <Result>(command: string, args?: Record<string, unknown>) => Promise<Result>;
  propose: typeof proposeLocalTool;
  measurements: MeasurementCapture;
  acquire: (path: string, readOnly: boolean) => WorkspaceLease;
  estimate: (request: LocalToolProposalRequest) => Promise<string>;
}
const defaults: Omit<Dependencies, 'measurements'> = { invoke, propose: proposeLocalTool, acquire: workspaceAdmission.acquire,
  async estimate(request) {
    const [{ getPricing }, { estimateUsageReservation }] = await Promise.all([import('./providerConfig'), import('./usageReservationPolicy')]);
    try { const result = estimateUsageReservation(request.messages, [], getPricing(request.providerId, request.model), 4096);
      return '按已保存价格与倍率保守预占约 ¥' + result.amount.toFixed(6) + '（非账单承诺；最多 4096 输出 token，实际由用量台账结算）。';
    } catch { return '当前缺少可靠人民币价格或倍率，费用未知，不能当零；有限预算将按现有费用准入规则阻断。'; }
  } };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export function createLocalToolMaintenance(registrationId: string, overrides: Partial<Dependencies> = {}) {
  const dependencies = { ...defaults, ...overrides };
  const measurements = overrides.measurements ?? createMeasurementCapture();
  let state: MaintenanceState = { busy: null, dirty: false, error: '', notice: '', modelRequests: 0 };
  const listeners = new Set<() => void>();
  let disposed = false; let started = false; let revision = 0;
  let abort: AbortController | undefined;
  let invalidation: Promise<void> = Promise.resolve(); let invalidationError = '';
  const update = (patch: Partial<MaintenanceState>) => {
    if (disposed) return;
    state = { ...state, ...patch }; listeners.forEach(listener => listener());
  };
  const live = (current: number) => !disposed && current === revision;
  const sessionId = () => { if (!state.sessionId) throw new Error('维护窗口尚未准备好，需要 Windows 桌面端。'); return state.sessionId; };
  const accept = (view: MaintenanceView, draft = true) => update({ view, ...(draft ? { draft: { contract: view.contract, intent: view.intent }, dirty: false } : {}), request: undefined, notice: view.notice ?? '' });
  const send = (action: MaintenanceAction) => dependencies.invoke<MaintenanceView>('local_tool_maintenance_action', { sessionId: sessionId(), action });
  const perform = async (busy: string, action: (current: number) => Promise<void>) => {
    if (disposed || state.busy) return;
    const current = revision; update({ busy, error: '', notice: '' }); abort = new AbortController();
    try {
      await invalidation;
      if (invalidationError) throw new Error('旧验证撤销失败：' + invalidationError);
      if (live(current)) await action(current);
    } catch (error) {
      measurements.action('failure');
      if (live(current)) {
        update({ error: message(error) + (busy === 'proposing' ? ' 失败/取消也可能计费，请查用量台账。' : '') });
        try { const view = await send({ kind: 'snapshot' }); if (live(current)) accept(view, !state.dirty); }
        catch { update({ view: state.view ? { ...state.view, candidate: null, regression: null, review: null, purgeReview: null } : undefined }); }
      }
    } finally { abort = undefined; if (!disposed) update({ busy: null }); }
  };
  const sync = async (current: number) => {
    if (!state.dirty) return;
    if (!state.draft) throw new Error('缺少本次草稿。');
    const view = await send({ kind: 'update', draft: state.draft }); if (live(current)) accept(view);
  };
  const action = (request: MaintenanceAction) => perform(request.kind, async current => {
    await sync(current); if (!live(current)) return;
    let lease: WorkspaceLease | undefined;
    if (request.kind === 'activate') {
      if (!request.confirmed || !state.view?.regression?.passed || state.view.regression.verificationId !== request.verificationId
        || state.view.candidate?.id !== request.candidateId) throw new Error('确认的完整回归或候选已变化。');
      lease = dependencies.acquire(state.view.candidate.destination.path, false);
    }
    if (request.kind === 'purge') {
      const review = state.view?.purgeReview;
      const target = state.view?.versions.find(version => version.id === review?.targetId);
      if (!request.confirmed || !target || review?.id !== request.reviewId) throw new Error('删除清单未确认或已变化。');
      lease = dependencies.acquire(target.root.path, false);
    }
    try {
      const before = new Set(state.view?.changes.map(change => change.id));
      const view = await send(request);
      if (request.kind === 'regress' && view.regression?.passed === false) measurements.action('failure');
      for (const change of view.changes.filter(change => !before.has(change.id))) {
        if (['activate', 'switch', 'rollback'].includes(change.kind)) measurements.action('versionSwitch',
          { sourceId: change.id, fromId: change.fromId, toId: change.toId });
      }
      if (view.activated) measurements.finish('succeeded', { toolId: view.activated.toolId,
        registrationId: view.activated.id, version: view.activated.version }, view.activated.id);
      if (live(current)) accept(view);
    } finally { lease?.release(); }
  });
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start() {
      if (started || disposed) return Promise.resolve(); started = true;
      return perform('opening', async current => {
        const result = await dependencies.invoke<{ sessionId: string; view: MaintenanceView }>('local_tool_maintenance_begin', { registrationId });
        if (!live(current)) { await dependencies.invoke('local_tool_maintenance_close', { sessionId: result.sessionId }); return; }
        update({ sessionId: result.sessionId }); accept(result.view);
        measurements.start('maintenance', result.sessionId, { toolId: result.view.baseline.toolId,
          registrationId: result.view.baseline.id, version: result.view.baseline.version });
      });
    },
    edit(draft: MaintenanceDraft) {
      if (disposed || state.view?.activated || state.busy && state.busy !== 'proposing') return;
      revision += 1; abort?.abort();
      measurements.action('ruleEdit');
      update({ draft, dirty: true, request: undefined, error: '', notice: '草稿变化，旧候选、回归和授权已撤销。',
        view: state.view ? { ...state.view, candidate: null, regression: null, review: null, preview: null, purgeReview: null } : undefined });
      if (state.sessionId) invalidation = invalidation.then(async () => {
        try { await send({ kind: 'invalidate' }); invalidationError = ''; }
        catch (error) { invalidationError = message(error); update({ error: '无法撤销旧验证：' + invalidationError }); }
      });
    },
    action,
    save() { return perform('saving', sync); },
    prepareProposal(caseIds: string[], providerId: string, model: string) {
      return perform('previewing', async current => {
        update({ request: undefined }); await sync(current);
        const view = await send({ kind: 'preview', caseIds }); if (!live(current)) return;
        accept(view);
        const request = maintenanceProposalRequest(view, { contract: view.contract, intent: view.intent }, providerId, model);
        const costPreview = await dependencies.estimate(request); if (live(current)) update({ request, costPreview });
      });
    },
    propose(confirmed: boolean, request?: LocalToolProposalRequest) {
      return perform('proposing', async current => {
        if (!confirmed || !request || request !== state.request || !state.draft) throw new Error('仅可发送本次已确认的完整请求。');
        const intent = state.draft.intent; update({ request: undefined, modelRequests: state.modelRequests + 1 });
        const attempt = measurements.attempt();
        const contract = await dependencies.propose(request, abort!.signal, event => measurements.request(attempt, event)); abort!.signal.throwIfAborted();
        if (!live(current)) return;
        const view = await dependencies.invoke<MaintenanceView>('local_tool_maintenance_action', { sessionId: sessionId(), action: { kind: 'update', draft: { contract, intent } } });
        measurements.action('ruleEdit');
        if (live(current)) { accept(view); update({ notice: '模型只提出了合同草稿；样本、期望和授权未改。仍需冻结、完整回归与独立切换确认。' }); }
      });
    },
    async cancel() {
      if (disposed) return; abort?.abort();
      measurements.action('stopRequested');
      if (!state.sessionId) return;
      try { await dependencies.invoke('local_tool_maintenance_cancel', { sessionId: state.sessionId }); update({ notice: '已请求停止；删除提交开始后不可中断，已提交版本不会倒称取消。' }); }
      catch (error) { update({ error: '停止请求失败：' + message(error) }); }
    },
    async dispose() {
      if (disposed) return; disposed = true; revision += 1; abort?.abort(); listeners.clear();
      measurements.close(); await measurements.flush();
      if (state.sessionId) await dependencies.invoke('local_tool_maintenance_close', { sessionId: state.sessionId });
    },
  };
}
export type LocalToolMaintenance = ReturnType<typeof createLocalToolMaintenance>;
