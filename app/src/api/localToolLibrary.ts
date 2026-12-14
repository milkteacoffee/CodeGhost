import { invoke } from '@tauri-apps/api/core';
import { workspaceAdmission, type WorkspaceLease } from './workspaceAdmission';
import { createMeasurementCapture, type MeasurementCapture } from './localToolMeasurementCapture';
import { emptyDailySelection, type DailyRunView, type DailySelection, type LibraryCleanup,
  type ToolLibraryView, type ToolRegistration } from './localToolLibraryTypes';

export const LOCAL_TOOL_LIBRARY_OPEN = 'codeghost:local-tool-library';
export type LibraryBusy = 'opening' | 'refreshing' | 'registering' | 'selecting' | 'preflight' | 'running' | 'inspecting' | 'cleaning';
export interface LocalToolLibraryState {
  sessionId?: string; busy: LibraryBusy | null; error: string; notice: string;
  view?: ToolLibraryView; selection: DailySelection; result?: DailyRunView; cleanup?: LibraryCleanup;
}
interface Dependencies {
  invoke: <Result>(command: string, args?: Record<string, unknown>) => Promise<Result>;
  acquire: (path: string, readOnly: boolean) => WorkspaceLease;
  measurements: MeasurementCapture;
}
const defaults: Omit<Dependencies, 'measurements'> = { invoke, acquire: workspaceAdmission.acquire };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function createLocalToolLibrary(overrides: Partial<Dependencies> = {}) {
  const dependencies = { ...defaults, ...overrides };
  const measurements = overrides.measurements ?? createMeasurementCapture();
  let state: LocalToolLibraryState = { busy: null, error: '', notice: '', selection: emptyDailySelection() };
  const listeners = new Set<() => void>();
  let disposed = false; let started = false; let revision = 0;
  const update = (patch: Partial<LocalToolLibraryState>) => {
    if (disposed) return;
    state = { ...state, ...patch }; listeners.forEach(listener => listener());
  };
  const sessionId = () => {
    if (!state.sessionId) throw new Error('工具库尚未准备好；请关闭后重新打开。');
    return state.sessionId;
  };
  const live = (current: number) => !disposed && current === revision;
  const reload = async (current: number) => {
    const view = await dependencies.invoke<ToolLibraryView>('local_tool_library_snapshot');
    if (live(current)) update({ view });
  };
  const perform = async (busy: LibraryBusy, action: (current: number) => Promise<void>) => {
    if (disposed || state.busy) return;
    const current = ++revision;
    update({ busy, error: '', notice: '' });
    try { await action(current); }
    catch (error) {
      measurements.action('failure');
      if (live(current)) update({ error: message(error) });
      if (busy === 'running' && live(current)) {
        try { await reload(current); }
        catch (refreshError) { update({ error: message(error) + '；读取运行记录也失败：' + message(refreshError) }); }
      }
    } finally { if (live(current)) update({ busy: null }); }
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async start() {
      if (started || disposed) return;
      started = true;
      await perform('opening', async current => {
        const id = await dependencies.invoke<string>('local_tool_library_begin');
        if (!live(current)) { await dependencies.invoke('local_tool_library_close', { sessionId: id }); return; }
        update({ sessionId: id }); await reload(current);
      });
    },
    refresh() {
      return perform('refreshing', async current => {
        update({ result: undefined, cleanup: undefined, selection: { ...state.selection, preflight: null } });
        await reload(current);
        if (live(current) && !state.view?.tools.some(tool => tool.registration.id === state.selection.registrationId && !tool.error)) {
          update({ selection: emptyDailySelection() });
        }
      });
    },
    register(confirmed: boolean) {
      return perform('registering', async current => {
        if (!confirmed) throw new Error('先确认仅在本地读取所选清单及其列出的样本/期望，不会发送模型。');
        const entry = await dependencies.invoke<ToolRegistration | null>('local_tool_library_register', { sessionId: sessionId(), confirmed });
        await reload(current);
        if (live(current)) update({ notice: entry ? '已登记「' + entry.contract.name + '」v' + entry.version + '；使用前选择本批新输入与空目录。' : '已取消登记，没有读取新工具。' });
      });
    },
    selectTool(registrationId: string) {
      return perform('selecting', async current => {
        update({ selection: emptyDailySelection(), result: undefined, cleanup: undefined });
        const tool = state.view?.tools.find(item => item.registration.id === registrationId);
        if (!tool || tool.error) throw new Error(tool?.error || '该登记已不存在；请刷新。');
        const selection = await dependencies.invoke<DailySelection>('local_tool_library_select', { sessionId: sessionId(), registrationId });
        measurements.start('reuse', sessionId(), { toolId: tool.registration.toolId, registrationId, version: tool.registration.version });
        if (live(current)) update({ selection });
      });
    },
    pick(role: 'inputs' | 'destination') {
      return perform('selecting', async current => {
        if (!measurements.active()) {
          const entry = state.view?.tools.find(tool => tool.registration.id === state.selection.registrationId)?.registration;
          if (entry) measurements.start('reuse', sessionId(), { toolId: entry.toolId, registrationId: entry.id, version: entry.version });
        }
        update({ result: undefined, selection: { ...state.selection, preflight: null } });
        if (!state.selection.registrationId) throw new Error('先选择工具及固定版本。');
        const selection = await dependencies.invoke<DailySelection>('local_tool_library_pick', { sessionId: sessionId(), role });
        if (live(current)) update({ selection });
      });
    },
    preflight() {
      return perform('preflight', async current => {
        update({ result: undefined, selection: { ...state.selection, preflight: null } });
        if (!state.selection.registrationId || !state.selection.inputs.length || !state.selection.destination) {
          throw new Error('先选择固定工具、本批输入和新的空成果目录。');
        }
        const selection = await dependencies.invoke<DailySelection>('local_tool_library_preflight', { sessionId: sessionId() });
        if (!selection.preflight?.passed) measurements.action('failure');
        if (live(current)) update({ selection, notice: selection.preflight?.passed ? '预检通过，但尚未运行或写成果；请单独确认本批。' : '预检停止；修正输入，或显式进入制作确认新的规则需求。没有调用模型。' });
      });
    },
    run(confirmed: boolean) {
      return perform('running', async current => {
        const selection = state.selection;
        const prepared = selection.preflight;
        if (!confirmed || !prepared?.passed || !selection.destination) throw new Error('必须审阅并确认当前通过的预检；没有执行。');
        update({ result: undefined, cleanup: undefined, selection: { ...selection, preflight: null } });
        const lease = dependencies.acquire(selection.destination.path, false);
        try {
          const result = await dependencies.invoke<DailyRunView>('local_tool_library_run', {
            sessionId: sessionId(), preflightId: prepared.id,
          });
          measurements.finish(result.record.status === 'succeeded' ? 'succeeded'
            : result.record.status === 'cancelled' ? 'cancelled' : 'failed',
            { toolId: result.record.toolId, registrationId: result.record.registrationId, version: result.record.version }, result.record.id);
          if (live(current)) update({ result, selection: { ...emptyDailySelection(), registrationId: selection.registrationId },
            notice: '本批已经结束；原文件和旧成果不变。下一批需重新选择输入和空目录。' });
          await reload(current);
        } finally { lease.release(); }
      });
    },
    inspect(runId: string) {
      return perform('inspecting', async current => {
        update({ result: undefined });
        const result = await dependencies.invoke<DailyRunView>('local_tool_library_inspect', { sessionId: sessionId(), runId });
        if (live(current)) update({ result });
      });
    },
    prepareCleanup(request: Omit<LibraryCleanup, 'revision'>) {
      if (disposed || state.busy || !state.view) return;
      update({ cleanup: { ...request, revision: state.view.revision }, error: '' });
    },
    dismissCleanup() { if (!state.busy) update({ cleanup: undefined }); },
    cleanup(confirmed: boolean) {
      return perform('cleaning', async current => {
        const pending = state.cleanup;
        if (!confirmed || !pending || pending.revision !== state.view?.revision) throw new Error('请重新审阅并确认准确清理范围。');
        const { label: _label, ...request } = pending;
        await dependencies.invoke('local_tool_library_cleanup', { sessionId: sessionId(), request: { ...request, confirmed } });
        if (live(current)) update({ cleanup: undefined, result: undefined, selection: emptyDailySelection(),
          notice: '只清理了确认的本地登记/记录；原文件、版本资产及成果均未删除。' });
        await reload(current);
      });
    },
    async cancel() {
      if (!state.sessionId || disposed) return;
      measurements.action('stopRequested');
      update({ notice: '已请求停止，以原生最终记录为准；已提交的成果不会倒称取消。' });
      try { await dependencies.invoke('local_tool_library_cancel', { sessionId: state.sessionId }); }
      catch (error) { update({ error: '停止请求失败：' + message(error) }); }
    },
    async dispose() {
      if (disposed) return;
      disposed = true; revision += 1; listeners.clear();
      measurements.close(); await measurements.flush();
      if (state.sessionId) await dependencies.invoke('local_tool_library_close', { sessionId: state.sessionId });
    },
  };
}
export type LocalToolLibrary = ReturnType<typeof createLocalToolLibrary>;
