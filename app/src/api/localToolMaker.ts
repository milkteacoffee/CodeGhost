import { invoke } from '@tauri-apps/api/core';
import { workspaceAdmission, type WorkspaceLease } from './workspaceAdmission';
import { localToolProposalRequest, proposeLocalTool } from './localToolProposal';
import { createMeasurementCapture, type MeasurementCapture } from './localToolMeasurementCapture';
import { initialLocalToolContract, type FrozenLocalTool, type LocalToolActivation, type LocalToolContract,
  type LocalToolPreview, type LocalToolProposalRequest, type LocalToolRole, type LocalToolSelection,
  type LocalToolTrial } from './localToolTypes';

export const LOCAL_TOOL_OPEN = 'codeghost:local-tool-maker';
export type MakerBusy = 'opening' | 'selecting' | 'previewing' | 'proposing' | 'freezing' | 'running' | 'activating';
export interface LocalToolMakerState {
  sessionId?: string;
  busy: MakerBusy | null;
  error: string;
  notice: string;
  contract: LocalToolContract;
  notes: string;
  selection: LocalToolSelection;
  preview?: LocalToolPreview;
  request?: LocalToolProposalRequest;
  frozen?: FrozenLocalTool;
  trial?: LocalToolTrial;
  activation?: LocalToolActivation;
}
interface Dependencies {
  invoke: <Result>(command: string, args?: Record<string, unknown>) => Promise<Result>;
  propose: typeof proposeLocalTool;
  measurements: MeasurementCapture;
  acquire: (path: string, readOnly: boolean) => WorkspaceLease;
}
const defaults: Omit<Dependencies, 'measurements'> = { invoke, propose: proposeLocalTool, acquire: workspaceAdmission.acquire };
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function createLocalToolMaker(overrides: Partial<Dependencies> = {}) {
  const dependencies = { ...defaults, ...overrides };
  const measurements = overrides.measurements ?? createMeasurementCapture();
  let state: LocalToolMakerState = { busy: null, error: '', notice: '', contract: initialLocalToolContract(),
    notes: '', selection: { samples: {}, destination: null } };
  const listeners = new Set<() => void>();
  let disposed = false;
  let revision = 0;
  let started = false;
  let invalidation: Promise<void> = Promise.resolve();
  let invalidationError = '';
  let abort: AbortController | undefined;
  const update = (patch: Partial<LocalToolMakerState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const sessionId = () => {
    if (!state.sessionId) throw new Error('制作窗口尚未准备好；此功能需要 Windows 桌面端。');
    return state.sessionId;
  };
  const dirty = (patch: Partial<LocalToolMakerState>) => {
    if (state.activation) return;
    revision += 1;
    abort?.abort();
    update({ frozen: undefined, trial: undefined, request: undefined, error: '',
      notice: '草稿变化后，旧确认和验证已撤销。', ...patch });
    const id = state.sessionId;
    if (!id) return;
    invalidation = invalidation.then(async () => {
      try { await dependencies.invoke('local_tool_invalidate', { sessionId: id }); invalidationError = ''; }
      catch (error) { invalidationError = errorMessage(error); update({ error: '无法撤销旧验证：' + invalidationError }); }
    });
  };
  const perform = async (busy: MakerBusy, action: (current: number) => Promise<void>) => {
    if (disposed || state.busy) return;
    const current = revision;
    update({ busy, error: '', notice: '' });
    abort = new AbortController();
    try {
      await invalidation;
      if (invalidationError) throw new Error(invalidationError);
      if (current !== revision || disposed) return;
      await action(current);
    } catch (error) {
      measurements.action('failure');
      if (current === revision) update({ ...(busy === 'activating' ? { trial: undefined } : {}),
        error: errorMessage(error) + (busy === 'proposing' ? ' 失败或取消也可能产生模型费用，详见用量台账。' : '') });
    } finally { abort = undefined; update({ busy: null }); }
  };
  const live = (current: number) => !disposed && current === revision;
  const run = (activating: boolean) => perform(activating ? 'activating' : 'running', async current => {
    const frozen = state.frozen;
    if (!frozen) throw new Error('请先确认冻结当前合同。');
    if (activating && !state.trial?.passed) throw new Error('当前候选必须通过制作和独立保留样本验证。');
    const verified = state.trial;
    if (!activating) update({ trial: undefined });
    const lease = dependencies.acquire(frozen.frozen.destination.path, false);
    try {
      const result = await dependencies.invoke<LocalToolTrial | LocalToolActivation>('local_tool_run', {
        sessionId: sessionId(), candidateId: frozen.candidateId,
        verificationId: activating ? verified?.verificationId : null,
      });
      if (activating) {
        const activation = result as LocalToolActivation;
        measurements.finish('succeeded', { toolId: activation.toolId, version: activation.version,
          registrationId: activation.artifacts.find(item => item.path === activation.manifestPath)?.sha256 ?? null }, activation.candidateId);
      }
      else if (!(result as LocalToolTrial).passed) measurements.action('failure');
      if (live(current)) update(activating ? { activation: result as LocalToolActivation,
        notice: '首版本已在本地保存；可前往工具库登记并日常使用。此状态不是已通过真人/Provider/跨机验收。' }
        : { trial: result as LocalToolTrial, notice: '试运行完成；请审阅条数、差异和未覆盖范围，再决定是否激活。' });
    } finally { lease.release(); }
  });

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async start() {
      if (started) return;
      started = true;
      await perform('opening', async () => {
        const id = await dependencies.invoke<string>('local_tool_begin');
        if (disposed) { await dependencies.invoke('local_tool_close', { sessionId: id }); return; }
        update({ sessionId: id });
        measurements.start('creation', id, { toolId: state.contract.toolId, registrationId: null, version: null });
      });
    },
    setContract(contract: LocalToolContract) {
      measurements.action('ruleEdit');
      dirty({ contract: structuredClone(contract), ...(contract.delimiter !== state.contract.delimiter ? { preview: undefined } : {}) });
    },
    setNotes(notes: string) { dirty({ notes }); },
    select(role: LocalToolRole) {
      return perform('selecting', async current => {
        await dependencies.invoke('local_tool_invalidate', { sessionId: sessionId() });
        update({ frozen: undefined, trial: undefined, request: undefined, preview: undefined });
        const selection = await dependencies.invoke<LocalToolSelection>('local_tool_pick', { sessionId: sessionId(), role });
        if (live(current)) update({ selection });
      });
    },
    preview() {
      return perform('previewing', async current => {
        update({ preview: undefined, request: undefined });
        const preview = await dependencies.invoke<LocalToolPreview>('local_tool_preview', {
          sessionId: sessionId(), delimiter: state.contract.delimiter,
        });
        if (live(current)) update({ preview });
      });
    },
    usePreviewHeaders() {
      const headers = state.preview?.inputs[0]?.headers;
      if (!headers) { update({ error: '先在本地预览制作样本。' }); return; }
      dirty({ contract: { ...initialLocalToolContract(headers), name: state.contract.name,
        toolId: state.contract.toolId, delimiter: state.contract.delimiter } });
    },
    prepareProposal(target: { providerId: string; model: string }) {
      try {
        if (!state.preview) throw new Error('先选择制作输入和期望，并在本地预览。');
        const request = localToolProposalRequest({ ...target, preview: state.preview, contract: state.contract, notes: state.notes });
        update({ request, error: '' });
      } catch (error) { update({ request: undefined, error: errorMessage(error) }); }
    },
    propose(authorized: boolean) {
      return perform('proposing', async current => {
        const request = state.request;
        if (!authorized || !request) throw new Error('必须先审阅实际请求并明确授权发送；没有调用模型。');
        const signal = abort!.signal;
        const attempt = measurements.attempt();
        const candidate = await dependencies.propose(request, signal, event => measurements.request(attempt, event));
        signal.throwIfAborted();
        const contract = await dependencies.invoke<LocalToolContract>('local_tool_validate', { contract: candidate });
        if (!live(current)) return;
        measurements.action('ruleEdit');
        dirty({ contract, notice: '模型建议只是未确认草稿；请逐项核对规则。' });
      });
    },
    freeze(confirmed: boolean) {
      return perform('freezing', async current => {
        if (!confirmed) throw new Error('请先确认规则、完整预期和本地样本保存范围。');
        update({ frozen: undefined, trial: undefined, request: undefined });
        const frozen = await dependencies.invoke<FrozenLocalTool>('local_tool_freeze', { sessionId: sessionId(), contract: state.contract });
        if (live(current)) update({ frozen, notice: '合同已冻结；任何编辑/重新选择都需重新确认验证。' });
      });
    },
    trial: () => run(false),
    activate(confirmed: boolean) {
      if (!confirmed) { update({ error: '激活前请确认当前候选、两组对照和未覆盖范围。' }); return Promise.resolve(); }
      return run(true);
    },
    async cancel() {
      measurements.action('stopRequested');
      abort?.abort();
      update({ notice: '已请求取消；以原生执行结果为准。' });
      if (!state.sessionId) return;
      try { await dependencies.invoke('local_tool_cancel', { sessionId: state.sessionId }); }
      catch (error) { update({ error: '取消请求失败：' + errorMessage(error) }); }
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      revision += 1;
      abort?.abort();
      listeners.clear();
      measurements.close();
      await measurements.flush();
      if (state.sessionId) await dependencies.invoke('local_tool_close', { sessionId: state.sessionId });
    },
  };
}

export type LocalToolMaker = ReturnType<typeof createLocalToolMaker>;
