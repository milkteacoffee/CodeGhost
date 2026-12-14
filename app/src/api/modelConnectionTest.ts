import { streamUnsavedConfigurationProbe, type UnsavedProbeConfig } from './chat';
import { presentConfigFailure, type ConfigFailurePresentation } from './configFailurePresentation';
import type { ModelOutputType } from './modelOutputTypes';
import { abortable, createRequestDeadline } from './requestDeadline';
import type { ModelProbeEvidence } from './modelProbeEvidence';

export interface ModelConnectionResult {
  status: 'testing' | 'success' | 'failure' | 'cancelled' | 'unsupported';
  durationMs: number;
  failure?: ConfigFailurePresentation;
  evidence?: ModelProbeEvidence;
}

export interface ModelConnectionSnapshot {
  activeModel?: string;
  results: ReadonlyMap<string, ModelConnectionResult>;
}

export class ModelConnectionTester {
  private snapshot: ModelConnectionSnapshot = { results: new Map() };
  private listeners = new Set<() => void>();
  private active?: AbortController;
  private config: UnsavedProbeConfig & { headers: Record<string, string> };
  private probe: typeof streamUnsavedConfigurationProbe;

  constructor(config: UnsavedProbeConfig, probe = streamUnsavedConfigurationProbe) {
    this.config = { ...config, headers: { ...config.headers } };
    this.probe = probe;
  }

  getSnapshot = (): ModelConnectionSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  cancel = (): void => { this.active?.abort(); };

  private publish(model: string, result: ModelConnectionResult): void {
    this.snapshot = { activeModel: this.active ? model : undefined,
      results: new Map(this.snapshot.results).set(model, result) };
    for (const listener of this.listeners) listener();
  }

  async test(model: string, types: readonly ModelOutputType[]): Promise<void> {
    if (this.active) return;
    if (!types.includes('text')) {
      this.publish(model, { status: 'unsupported', durationMs: 0 });
      return;
    }
    const controller = new AbortController();
    this.active = controller;
    const started = performance.now();
    const deadline = createRequestDeadline(30_000, controller.signal,
      new Error('FAILOVER_DEADLINE: 单模型连接测试超过30秒，已停止；可检查网络或接口后手动重试。'));
    this.publish(model, { status: 'testing', durationMs: 0 });
    let result: ModelConnectionResult;
    try {
      if (!model.trim()) throw new Error('INVALID_PROBE_CONFIGURATION: 缺少模型ID');
      const response = await abortable(this.probe(this.config, model, [{ role: 'user', content: 'OK' }], [],
        deadline.signal, { maxOutputTokens: 1 }), deadline.signal);
      deadline.check();
      result = { status: 'success', durationMs: 0, evidence: response.evidence };
    } catch (error) {
      result = controller.signal.aborted ? { status: 'cancelled', durationMs: 0 }
        : { status: 'failure', durationMs: 0, failure: presentConfigFailure(error, 'test',
          [this.config.apiKey, ...Object.values(this.config.headers)], this.config) };
    } finally {
      deadline.dispose();
      this.active = undefined;
    }
    this.publish(model, { ...result, durationMs: Math.max(0, Math.round(performance.now() - started)) });
  }
}
