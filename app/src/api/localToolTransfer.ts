import { invoke } from '@tauri-apps/api/core';
import { workspaceAdmission, type WorkspaceLease } from './workspaceAdmission';
import type { TransferAction, TransferState, TransferView } from './localToolTransferTypes';
interface Dependencies { invoke: <Result>(command: string, args?: Record<string, unknown>) => Promise<Result>; acquire: (path: string, readOnly: boolean) => WorkspaceLease }
const defaults: Dependencies = { invoke, acquire: workspaceAdmission.acquire };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export function createLocalToolTransfer(registrationId?: string, overrides: Partial<Dependencies> = {}) {
  const dependencies = { ...defaults, ...overrides }; let state: TransferState = { busy: null, error: '' };
  const listeners = new Set<() => void>(); let disposed = false; let started = false;
  const update = (patch: Partial<TransferState>) => { if (disposed) return; state = { ...state, ...patch }; listeners.forEach(listener => listener()); };
  const sessionId = () => { if (!state.sessionId) throw new Error('资产窗口尚未准备好，需要 Windows 桌面端。'); return state.sessionId; };
  const send = (action: TransferAction) => dependencies.invoke<TransferView>('local_tool_transfer_action',{ sessionId: sessionId(), action });
  const perform = async (kind: string, action: () => Promise<void>) => {
    if (disposed || state.busy) return; update({ busy: kind, error: '' });
    try { await action(); }
    catch (error) { update({ error: message(error) }); if (state.sessionId) {
      try { update({ view: await send({ kind: 'snapshot' }) }); }
      catch { update({ view: state.view ? { ...state.view, verificationId: null, review: null } : undefined }); }
    } }
    finally { update({ busy: null }); }
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    start() { if (started || disposed) return Promise.resolve(); started = true;
      return perform('opening',async () => {
        const result = await dependencies.invoke<{ sessionId: string; view: TransferView }>('local_tool_transfer_begin',{ registrationId: registrationId ?? null });
        if (disposed) { await dependencies.invoke('local_tool_transfer_close',{ sessionId: result.sessionId }); return; }
        update({ sessionId: result.sessionId, view: result.view });
      });
    },
    action(request: TransferAction) { return perform(request.kind, async () => {
      if (state.view?.completed && request.kind !== 'snapshot') throw new Error('本次资产任务已完成，请关闭后重新打开。');
      if (request.kind === 'export' && (!request.confirmed || request.reviewId !== state.view?.review?.id)) throw new Error('只能导出本次已独立确认的预览。');
      if (request.kind === 'activate' && (!request.confirmed || !request.verificationId || request.verificationId !== state.view?.verificationId)) throw new Error('只能确认本次本机验证通过的新副本。');
      let lease: WorkspaceLease | undefined;
      if (request.kind === 'export' || request.kind === 'activate') {
        if (!state.view?.destination) throw new Error('先选择本次授权的新空目录。'); lease = dependencies.acquire(state.view.destination.path,false);
      }
      try { update({ view: await send(request) }); } finally { lease?.release(); }
    }); },
    async cancel() { if (disposed || !state.sessionId) return;
      try { await dependencies.invoke('local_tool_transfer_cancel',{ sessionId: state.sessionId }); }
      catch (error) { update({ error: '停止请求失败：' + message(error) }); }
    },
    async dispose() { if (disposed) return; disposed = true; listeners.clear(); if (state.sessionId) await dependencies.invoke('local_tool_transfer_close',{ sessionId: state.sessionId }); },
  };
}
export type LocalToolTransfer = ReturnType<typeof createLocalToolTransfer>;
