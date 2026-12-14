// ══════════════════════════════════════════════════
// 中文文化增强 · 独立持久化配置
//
// 与 agentSettings 同一套 persistentStorage 约定，但使用**独立存储键**，
// 不混入其它设置对象，便于单独读取、重置与单元测试。
//
// 关键边界：save 前先 normalize（剔除非法项），但调用方（设置页）应先用
// auditLocaleEnhancementConfig 把被丢弃项显式告知用户，再只持久化规范化后的配置，
// 绝不「一边丢弃一边声称配置已保留」。
// ══════════════════════════════════════════════════
import { persistentStorage, subscribePersistence } from './persistentKv';
import {
  DEFAULT_LOCALE_ENHANCEMENT_CONFIG,
  normalizeLocaleEnhancementConfig,
  type LocaleEnhancementConfig,
} from './localeEnhancement';

const STORAGE_KEY = 'codeghost.locale-enhancement.v1';
const listeners = new Set<() => void>();

/** 读配置；损坏或缺失时回退到默认，不抛错、不写回（避免覆盖磁盘上的原数据）。 */
export function getLocaleEnhancementConfig(): LocaleEnhancementConfig {
  try {
    const raw = persistentStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LOCALE_ENHANCEMENT_CONFIG };
    return normalizeLocaleEnhancementConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_LOCALE_ENHANCEMENT_CONFIG };
  }
}

/** 写配置；落盘前先规范化，保证磁盘上永远是合法、可反序列化的结构。 */
export function saveLocaleEnhancementConfig(config: LocaleEnhancementConfig): void {
  persistentStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeLocaleEnhancementConfig(config)));
  for (const listener of listeners) { listener(); }
}

/** 重置为默认配置。 */
export function resetLocaleEnhancementConfig(): void {
  persistentStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_LOCALE_ENHANCEMENT_CONFIG));
  for (const listener of listeners) { listener(); }
}

/** 订阅持久化变化（跨组件/跨窗口同步）。 */
export function subscribeLocaleEnhancementConfig(listener: () => void): () => void {
  let previous = persistentStorage.getItem(STORAGE_KEY);
  const sync = () => {
    const next = persistentStorage.getItem(STORAGE_KEY);
    if (previous === next) { return; }
    previous = next;
    listener();
  };
  const unsubscribe = subscribePersistence(sync);
  listeners.add(sync);
  const onStorage = (event: StorageEvent) => { if (event.key === STORAGE_KEY || event.key === null) { sync(); } };
  if (typeof window !== 'undefined') { window.addEventListener?.('storage', onStorage); }
  return () => {
    unsubscribe(); listeners.delete(sync);
    if (typeof window !== 'undefined') { window.removeEventListener?.('storage', onStorage); }
  };
}
