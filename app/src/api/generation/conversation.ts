import type { Message, Mode } from '../../data/types';
import { initialStudioDraft, readStudioCatalog, type StudioLaunch } from './studioDefaults';
import { executeStudioGeneration, prepareStudioGeneration, studioArtifacts, type StudioReview } from './studio';
import type { GenerationResult } from './types';
import { backgroundWork } from '../backgroundWork';

export interface ConversationGeneration {
  origin: StudioLaunch & { sessionId: string; mode: Mode };
  review: StudioReview; sourceKey: string; sourcePrompt: string; busy: boolean;
}
interface Dependencies {
  catalog: typeof readStudioCatalog;
  prepare: typeof prepareStudioGeneration;
  execute: typeof executeStudioGeneration;
}

export function createConversationGeneration(overrides: Partial<Dependencies> = {}) {
  const dependencies = { catalog: readStudioCatalog, prepare: prepareStudioGeneration, execute: executeStudioGeneration, ...overrides };
  let state: ConversationGeneration | undefined;
  let request: AbortController | undefined;
  let begin: (() => void) | undefined;
  let complete: ((message: Message, origin: ConversationGeneration['origin'], success: boolean) => void) | undefined;
  let disposed = false;
  let viewSequence = 0;
  const listeners = new Set<() => void>();
  const update = (next?: ConversationGeneration) => {
    state = next;
    if (!disposed) { listeners.forEach(listener => listener()); }
  };
  return {
    getSnapshot: () => state,
    attachView() {
      const sequence = ++viewSequence;
      return () => { queueMicrotask(() => {
        if (sequence === viewSequence) { disposed = true; request?.abort(); listeners.clear(); }
      }); };
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prepare(origin: ConversationGeneration['origin'], source: { key: string; prompt: string }, onBegin: () => void,
      onComplete: NonNullable<typeof complete>) {
      if (disposed) { return; }
      if (request) { throw new Error('已有素材正在生成，请等待完成或取消等待'); }
      begin = undefined; complete = undefined; update();
      if ((origin.prompt?.length ?? 0) > 4000) { throw new Error('素材描述最多 4000 字，未截断或发送'); }
      const catalog = dependencies.catalog();
      if (catalog.error) { throw new Error(catalog.error); }
      const draft = initialStudioDraft(origin, catalog);
      if (!draft.input.prompt.trim()) { throw new Error('请在对话输入框填写生成提示词'); }
      if (!draft.input.endpointId) {
        throw new Error(draft.configuring ? '此模型尚未配置已启用的生成协议，请在模型中心配置后重试；输入已保留'
          : '有多个生成协议或没有适用服务，请在模型列表选择已配置的对应模型；不会自动切换密钥分组');
      }
      const review = dependencies.prepare(draft.input);
      begin = onBegin; complete = onComplete;
      update({ origin: structuredClone(origin), review, sourceKey: source.key, sourcePrompt: source.prompt, busy: false });
    },
    dismiss() { if (!request) { begin = undefined; complete = undefined; update(); } },
    async generate() {
      if (disposed || !state || request) { return; }
      const current = state;
      const onBegin = begin;
      const onComplete = complete;
      const controller = new AbortController();
      const finish = backgroundWork.begin({ kind: 'generation', title: '素材生成', workspacePath: current.review.workspacePath,
        mode: current.origin.mode, sessionId: current.origin.sessionId }, () => controller.abort());
      request = controller;
      update({ ...current, busy: true });
      try {
        onBegin?.();
        let result: GenerationResult;
        try { result = await dependencies.execute(current.review, controller.signal); }
        catch { result = { success: false, error: controller.signal.aborted
          ? '已取消本地等待；远端仍可能计费，请核对供应商账单'
          : '生成未完成，请检查生成协议与执行日志；不会自动重试，远端仍可能计费' }; }
        const text = [result.success ? result.result?.summary || '生成完成'
          : `生成未完成：${result.error || result.result?.summary || '请检查执行日志'}。失败或取消仍可能计费。`,
        ...(result.result?.failed ?? []).map(item => `${item.path}：${item.error}`),
        result.result?.manifestPath ? `素材清单：${result.result.manifestPath}` : ''].filter(Boolean).join('\n');
        if (!disposed) {
          try {
            onComplete?.({ id: crypto.randomUUID(), t: 'agent', taskWorkspacePath: current.review.workspacePath, text,
              artifacts: studioArtifacts(result), time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) },
            current.origin, result.success);
          } catch {
            throw new Error(`生成请求已结束，但对话记录写入失败；请检查保存目录 ${current.review.workspacePath} 与执行日志，不要直接重试以免重复计费。`);
          }
        }
      } finally { request = undefined; begin = undefined; complete = undefined; update(); finish(); }
    },
    cancel() { request?.abort(); },
  };
}
