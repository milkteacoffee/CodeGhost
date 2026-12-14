import type { ProviderConfiguration, Snapshot } from './protocol';

export function selectedModel(configuration?: ProviderConfiguration, snapshot?: Pick<Snapshot, 'providerId' | 'model'>) {
  const providerId = snapshot?.providerId || configuration?.current?.providerId;
  const modelId = snapshot?.providerId ? snapshot.model : configuration?.current?.model;
  const provider = configuration?.providers.find(item => item.id === providerId && item.enabled);
  const model = provider?.models.find(item => item.id === modelId);
  return provider && model ? { providerId: provider.id, model: model.id, routeRevision: model.routeRevision, capability: model } : undefined;
}

/** 供应商与模型共同决定选项身份，同名模型不能互相覆盖。 */
export const modelOptionValue = (providerId: string, model: string) => JSON.stringify([providerId, model]);

/** 切换与发送串行收口；失败仍阻止本次发送，不会回退到旧模型。 */
export class ModelSelectionBarrier {
  private pending: Promise<unknown> = Promise.resolve();
  change<T>(action: () => Promise<T>): Promise<T> {
    const next = this.pending.catch(() => undefined).then(action);
    this.pending = next;
    return next;
  }
  async settled(): Promise<void> {
    let pending: Promise<unknown>;
    do { pending = this.pending; await pending; } while (pending !== this.pending);
  }
}
