import { invoke } from '@tauri-apps/api/core';
import { createMeasurementStore, type MeasurementStore } from './localToolMeasurementStore';
import { exportMeasurements } from './localToolMeasurementExport';
import { summarizeMeasurements } from './localToolMeasurementSummary';
import { validateMeasurementAnnotation } from './localToolMeasurementPolicy';
import type { MeasurementAnnotationValue, MeasurementJournal, MeasurementPeriod, MeasurementSummary } from './localToolMeasurementTypes';

interface MeasurementState {
  busy: boolean; error: string; notice: string; journal: MeasurementJournal;
  period: MeasurementPeriod; summary?: MeasurementSummary; exportReview?: string;
}
interface Dependencies {
  store: MeasurementStore; now: () => number; id: () => string;
  invoke: <Result>(command: string, args: Record<string, unknown>) => Promise<Result>;
}
export function createLocalToolMeasurements(overrides: Partial<Dependencies> = {}) {
  const dependencies = { store: createMeasurementStore(), now: Date.now, id: () => crypto.randomUUID(), invoke, ...overrides };
  let state: MeasurementState = { busy: false, error: '', notice: '', journal: { schemaVersion: 1, events: [] },
    period: { from: 0, to: dependencies.now() + 1 } };
  let disposed = false;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<MeasurementState>) => {
    if (disposed) return;
    state = { ...state, ...patch }; listeners.forEach(listener => listener());
  };
  const reload = async () => {
    const journal = await dependencies.store.read();
    update({ journal, summary: summarizeMeasurements(journal, state.period), exportReview: undefined });
  };
  const perform = async (action: () => Promise<void>) => {
    if (disposed || state.busy) return;
    update({ busy: true, error: '', notice: '' });
    try { await action(); }
    catch (error) { update({ error: error instanceof Error ? error.message : String(error), exportReview: undefined, summary: undefined }); }
    finally { update({ busy: false }); }
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh: () => perform(reload),
    setPeriod(period: MeasurementPeriod) {
      if (disposed || state.busy) return;
      try { const summary = summarizeMeasurements(state.journal, period); update({ period: { ...period }, summary, error: '', exportReview: undefined }); }
      catch (error) { update({ error: String(error), exportReview: undefined }); }
    },
    annotate(activityId: string, value: MeasurementAnnotationValue, supersedes: string | null) {
      return perform(async () => {
        validateMeasurementAnnotation(value);
        const journal = await dependencies.store.read();
        const at = journal.events.filter(event => event.activityId === activityId)
          .reduce((latest, event) => Math.max(latest, event.at), dependencies.now());
        await dependencies.store.append({ ...structuredClone(value), id: dependencies.id(), activityId,
          at, kind: 'annotation', supersedes });
        await reload(); update({ notice: '已追加人工标注；旧值与来源保留，未改写运行或原账本。' });
      });
    },
    reviewExport() {
      return perform(async () => {
        await reload(); update({ exportReview: exportMeasurements(state.journal, state.period, dependencies.now()) });
      });
    },
    export(confirmedReview: string | undefined, confirmed: boolean) {
      return perform(async () => {
        if (!confirmed || !confirmedReview || confirmedReview !== state.exportReview) throw new Error('先审阅并确认当前完整脱敏内容。');
        const artifact = await dependencies.invoke<{ sha256: string; bytes: number } | null>('local_tool_measurements_export',
          { content: confirmedReview, confirmed });
        update({ exportReview: undefined, notice: artifact ? '已写入所选新空目录并读回核对 SHA-256：' + artifact.sha256
          + '（' + artifact.bytes + ' 字节）。仅本机导出，未上传。' : '已取消导出，未写文件。' });
      });
    },
    dispose() { disposed = true; listeners.clear(); },
  };
}
export type LocalToolMeasurements = ReturnType<typeof createLocalToolMeasurements>;
