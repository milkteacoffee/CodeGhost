import { setApiKey } from '../keyring';
import { saveProviderOverride, removeCustomRelay, getProviderOverride, getEffectiveEndpoint, buildModelEndpoint } from '../providerConfig';
import { flushPersistentKv, readPersistentItem, compareExchangePersistentItem } from '../persistentKv';
import { verifiedPasteProof, type VerifiedPasteConfig } from './verify';

const applying = new WeakSet<VerifiedPasteConfig>();
const applied = new WeakMap<VerifiedPasteConfig, { providerId: string; model: string }>();
const routingKey = 'codeghost.model-routing.v1';

export class PasteConfigRecoveryError extends Error {
  constructor() {
    super('连接已保存，但取消后的路由恢复未完成，请在模型中心检查省钱模型设置。');
    this.name = 'PasteConfigRecoveryError';
  }
}

function routingRecord(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_ROUTING_CONFIG');
  return value as Record<string, unknown>;
}

/** Merge only our two routing fields against the latest committed value. */
async function installEconomyRoute(providerId: string, model: string, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 4; attempt++) {
    signal?.throwIfAborted();
    const raw = await readPersistentItem(routingKey);
    const previous = routingRecord(raw);
    const next = JSON.stringify({ ...previous, cheapModel: { providerId, model }, readOnlyEconomyEnabled: true,
      updatedAt: new Date().toISOString() });
    signal?.throwIfAborted();
    const saved = await compareExchangePersistentItem(routingKey, raw, next);
    if (saved.swapped) return previous;
  }
  throw new Error('ROUTING_UPDATE_CONFLICT');
}

async function restoreEconomyRoute(providerId: string, model: string, previous: Record<string, unknown>) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const raw = await readPersistentItem(routingKey);
    const current = routingRecord(raw);
    const target = current.cheapModel as { providerId?: string; model?: string } | undefined;
    // A different target was selected meanwhile; it is no longer our change to undo.
    if (target?.providerId !== providerId || target.model !== model) return;
    const next = { ...current };
    const oldTarget = previous.cheapModel as { providerId?: string } | undefined;
    await readPersistentItem('codeghost.provider-config.v1');
    // Another cancelled save may have removed the connection captured in our snapshot.
    const oldTargetRemoved = oldTarget?.providerId?.startsWith('oneapi-')
      && getProviderOverride(oldTarget.providerId).enabled !== true;
    if (!oldTargetRemoved && Object.hasOwn(previous, 'cheapModel')) next.cheapModel = previous.cheapModel;
    else delete next.cheapModel;
    // Preserve a switch that the user turned off while this operation was in flight.
    if (current.readOnlyEconomyEnabled === true) {
      if (oldTargetRemoved) next.readOnlyEconomyEnabled = false;
      else if (Object.hasOwn(previous, 'readOnlyEconomyEnabled')) next.readOnlyEconomyEnabled = previous.readOnlyEconomyEnabled;
      else delete next.readOnlyEconomyEnabled;
    }
    const hasSettings = Object.keys(next).some(key => key !== 'updatedAt');
    next.updatedAt = new Date().toISOString();
    if ((await compareExchangePersistentItem(routingKey, raw, hasSettings ? JSON.stringify(next) : null)).swapped) return;
  }
  throw new Error('ROUTING_ROLLBACK_CONFLICT');
}

/** Save a new independent connection. Existing connections and the current selection are preserved.
 * The caller selects the returned target only after this promise succeeds.
 */
export async function applyPasteConfig(result: VerifiedPasteConfig, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const proof = verifiedPasteProof(result);
  const previous = applied.get(result);
  if (previous) {
    const saved = getProviderOverride(previous.providerId);
    if (saved.enabled && saved.flagshipModel === proof.result.codingModel
      && saved.protocol === proof.config.protocol
      && getEffectiveEndpoint(previous.providerId) === buildModelEndpoint(proof.config.baseUrl, proof.config.protocol)) return { ...previous };
    throw new Error('已保存的连接发生变化，请重新测试后再保存。');
  }
  if (applying.has(result)) throw new Error('正在保存这个连接，请稍等。');
  applying.add(result);
  // A standalone entry prevents inherited gateway URLs and headers from overriding the tested address.
  const providerId = `oneapi-${crypto.randomUUID()}`;
  let previousRouting: Record<string, unknown> | undefined;
  try {
    await setApiKey(providerId, proof.config.apiKey);
    signal?.throwIfAborted();
    const catalogCapabilities = Object.fromEntries(proof.catalog.map(entry => [entry.id, entry.capabilities]));
    saveProviderOverride(providerId, {
      displayName: proof.config.providerName,
      baseUrl: proof.config.baseUrl,
      protocol: proof.config.protocol,
      protocolBaseUrls: { [proof.config.protocol]: proof.config.baseUrl },
      headers: {}, models: proof.result.models, flagshipModel: proof.result.codingModel,
      catalogCapabilities,
      modelCapabilities: { [proof.result.codingModel]: { tools: true } },
      enabled: false,
    });
    await flushPersistentKv();
    signal?.throwIfAborted();
    saveProviderOverride(providerId, { enabled: true });
    await flushPersistentKv();
    signal?.throwIfAborted();
    if (proof.result.economyModel) {
      previousRouting = await installEconomyRoute(providerId, proof.result.economyModel, signal);
      signal?.throwIfAborted();
    }
    const target = { providerId, model: proof.result.codingModel };
    applied.set(result, target);
    return { ...target };
  } catch {
    if (previousRouting) {
      try { await restoreEconomyRoute(providerId, proof.result.economyModel!, previousRouting); }
      catch {
        // Keep the committed connection usable if storage cannot restore its route.
        // Removing it here would leave a route pointing at a missing connection.
        throw new PasteConfigRecoveryError();
      }
    }
    // Remove only this new entry; a failure before the first config write must not create an empty relay.
    try { removeCustomRelay(providerId); await flushPersistentKv(); } catch { /* Existing persistence warnings remain visible. */ }
    // Do not echo native credential-service errors or leave credentials after an unsuccessful apply.
    try { await setApiKey(providerId, ''); } catch { /* The unique failed entry remains disabled. */ }
    if (signal?.aborted) throw signal.reason;
    throw new Error('连接未保存成功，已有连接保持原样。请检查系统凭据与存储后重试。');
  } finally { applying.delete(result); }
}
