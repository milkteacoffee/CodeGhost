import { open } from '@tauri-apps/plugin-dialog';
import type { Message } from '../../data/types';
import { authorizeWorkspace } from '../workspace';
import { defaultGenerationOutput, executeStudioGeneration, prepareStudioGeneration, studioArtifacts,
  type StudioInput, type StudioReview } from './studio';
import { initialStudioDraft, readStudioCatalog, studioEndpointDefaults, studioKind,
  type StudioCatalog, type StudioKind, type StudioLaunch } from './studioDefaults';
import type { GenerationEndpoint, GenerationResult } from './types';

export interface StudioOutcome {
  id: string; prompt: string; workspacePath: string; result: GenerationResult;
}
export interface StudioState {
  input: StudioInput; kind: StudioKind; catalog: StudioCatalog; origin: StudioLaunch;
  configuration?: GenerationEndpoint; configuring: boolean; automaticPath: boolean;
  review?: StudioReview; activity?: 'picking' | 'generating'; error: string; notice: string;
  outcomes: StudioOutcome[]; pendingLaunch?: StudioLaunch;
}
interface Dependencies {
  catalog: () => StudioCatalog;
  prepare: typeof prepareStudioGeneration;
  execute: typeof executeStudioGeneration;
  pickWorkspace: () => Promise<string | null>;
  onComplete?: (message: Message, origin: StudioLaunch) => void;
}

async function pickStudioWorkspace(): Promise<string | null> {
  const selected = await open({ directory: true, multiple: false, title: '选择生成素材保存目录' });
  return typeof selected === 'string' ? (await authorizeWorkspace(selected)).path : null;
}

export function createGenerationStudio(launch: StudioLaunch, overrides: Partial<Dependencies> = {}) {
  const dependencies: Dependencies = { catalog: readStudioCatalog, prepare: prepareStudioGeneration,
    execute: executeStudioGeneration, pickWorkspace: pickStudioWorkspace, ...overrides };
  const catalog = dependencies.catalog();
  let state: StudioState = { ...initialStudioDraft(launch, catalog), catalog, origin: launch,
    automaticPath: true, outcomes: [], error: '', notice: '' };
  let disposed = false;
  let viewSequence = 0;
  let request: AbortController | undefined;
  const listeners = new Set<() => void>();
  const dispose = () => { disposed = true; request?.abort(); listeners.clear(); };
  const update = (patch: Partial<StudioState>) => {
    if (disposed) { return; }
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  };
  const prepare = () => {
    if (disposed || state.activity || state.configuring) { return; }
    update({ error: '', notice: '', review: undefined });
    try {
      const endpoint = state.catalog.endpoints.find(entry => entry.id === state.input.endpointId);
      const input = state.automaticPath && endpoint
        ? { ...state.input, path: defaultGenerationOutput(endpoint) } : state.input;
      const review = dependencies.prepare(input);
      update({ input, review });
    } catch (error) {
      update({ error: error instanceof Error ? error.message : String(error) });
    }
  };
  const prepareLaunch = (next: StudioLaunch) => {
    if (next.requestReview && state.input.endpointId && state.input.workspacePath && state.input.prompt.trim()) { prepare(); }
  };
  const change = (patch: Partial<StudioInput>) => {
    if (disposed || state.activity) { return; }
    update({ input: { ...state.input, ...patch }, review: undefined, error: '', notice: '',
      ...(patch.path !== undefined ? { automaticPath: false } : {}) });
  };
  const selectEndpoint = (id: string) => {
    if (disposed || state.activity) { return; }
    const endpoint = state.catalog.endpoints.find(entry => entry.id === id);
    const target = state.origin.initialTarget;
    const selectedModel = endpoint && target && target.providerId === endpoint.providerId && target.model && endpoint.models.includes(target.model)
      ? target.model : undefined;
    update({ input: { ...state.input, ...studioEndpointDefaults(endpoint), ...(selectedModel ? { model: selectedModel } : {}) },
      kind: endpoint ? studioKind(endpoint) : state.kind, review: undefined, automaticPath: true, error: '', notice: '' });
  };
  const applyLaunch = (next: StudioLaunch) => {
    const currentCatalog = dependencies.catalog();
    update({ ...initialStudioDraft(next, currentCatalog), catalog: currentCatalog, origin: next,
      pendingLaunch: undefined, automaticPath: true, review: undefined, error: '', notice: '' });
    prepareLaunch(next);
  };
  const reportOutcome = (result: GenerationResult, review: StudioReview, origin: StudioLaunch) => {
    const outcome = { id: crypto.randomUUID(), prompt: review.plan.items[0].request.prompt,
      workspacePath: review.workspacePath, result };
    update({ outcomes: [...state.outcomes, outcome] });
    dependencies.onComplete?.({ id: crypto.randomUUID(), t: 'agent', taskWorkspacePath: review.workspacePath,
      text: `素材生成：${result.error || result.result?.summary || '请求已结束'}。直接调用生成端点，未调用聊天模型。${result.result?.manifestPath ? `素材清单：${result.result.manifestPath}。` : ''}失败或取消仍可能计费，请核对供应商账单。`,
      artifacts: studioArtifacts(result), time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }, origin);
  };
  prepareLaunch(launch);
  return {
    getSnapshot: () => state,
    attachView() {
      const sequence = ++viewSequence;
      return () => { queueMicrotask(() => { if (sequence === viewSequence) { dispose(); } }); };
    },
    setOnComplete(handler: Dependencies['onComplete']) { dependencies.onComplete = handler; },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    change,
    selectEndpoint,
    selectKind(kind: StudioKind) {
      if (disposed || state.activity || state.kind === kind) { return; }
      const candidates = state.catalog.endpoints.filter(endpoint => studioKind(endpoint) === kind);
      update({ kind });
      selectEndpoint(candidates.length === 1 ? candidates[0].id : '');
    },
    refresh() {
      if (disposed) { return; }
      const currentCatalog = dependencies.catalog();
      const previous = state.catalog.saved.find(endpoint => endpoint.id === state.input.endpointId);
      const current = currentCatalog.saved.find(endpoint => endpoint.id === state.input.endpointId);
      const changed = JSON.stringify(previous) !== JSON.stringify(current);
      update({ catalog: currentCatalog, ...(changed ? { review: undefined,
        notice: '生成服务配置已变化；发送前请重新核对服务、模型和费用。' } : {}) });
    },
    configure(configuring: boolean) {
      if (disposed || state.activity || state.review) { return; }
      const prior = state.configuration && studioKind(state.configuration) === state.kind ? state.configuration : undefined;
      update({ configuring, configuration: state.catalog.saved.find(endpoint => endpoint.id === state.input.endpointId)
        || prior, error: '', notice: '' });
    },
    saved(endpoint: GenerationEndpoint) {
      if (disposed || state.activity) { return; }
      update({ catalog: dependencies.catalog(), configuration: endpoint });
      selectEndpoint(endpoint.enabled ? endpoint.id : '');
      update({ configuring: false, notice: endpoint.enabled ? '生成服务已保存。输入描述即可开始，发送前仍会确认费用。'
        : '配置已保存但尚未启用；启用后才能生成素材。' });
    },
    async chooseWorkspace() {
      if (disposed || state.activity) { return; }
      update({ activity: 'picking', error: '', review: undefined });
      try {
        const workspacePath = await dependencies.pickWorkspace();
        if (workspacePath) { update({ input: { ...state.input, workspacePath } }); }
      } catch {
        update({ error: '保存目录选择或授权失败，请重新选择；未发送生成请求' });
      } finally { update({ activity: undefined }); }
    },
    useAutomaticPath() {
      if (disposed || state.activity) { return; }
      update({ automaticPath: true, review: undefined, error: '' });
    },
    prepare,
    revise() { if (!disposed && !state.activity) { update({ review: undefined }); } },
    async generate() {
      if (disposed || request || state.activity || !state.review) { return; }
      const review = state.review;
      const origin = state.origin;
      const controller = new AbortController();
      request = controller;
      update({ activity: 'generating', error: '', notice: '' });
      let result: GenerationResult;
      try { result = await dependencies.execute(review, controller.signal); }
      catch {
        result = { success: false, error: controller.signal.aborted
          ? '已取消本地等待；远端任务仍可能计费，请核对供应商账单'
          : '生成没有完成，请检查端点配置与费用记录；不会自动重试' };
      }
      if (!disposed) {
        try { reportOutcome(result, review, origin); }
        catch { update({ error: '请求已结束，但原会话记录写入失败；请以下方素材结果和供应商账单为准。' }); }
      }
      request = undefined;
      update({ activity: undefined, review: undefined });
    },
    cancel() { request?.abort(); },
    offerLaunch(next: StudioLaunch) {
      if (disposed) { return; }
      if (state.activity || state.review || state.input.prompt.trim() || state.outcomes.length || state.configuring) {
        update({ pendingLaunch: next });
      } else { applyLaunch(next); }
    },
    resolveLaunch(accept: boolean) {
      if (disposed || state.activity || !state.pendingLaunch) { return; }
      if (accept) { applyLaunch(state.pendingLaunch); }
      else { update({ pendingLaunch: undefined }); }
    },
    dispose,
  };
}
export type GenerationStudioController = ReturnType<typeof createGenerationStudio>;
