import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { appendMeasurementEvent, parseMeasurementJournal } from './localToolMeasurementPolicy';
import { MEASUREMENT_KEY, type MeasurementEvent } from './localToolMeasurementTypes';

interface MeasurementStorage {
  read: (key: string) => Promise<string | null>;
  exchange: typeof compareExchangePersistentItem;
}
export function createMeasurementStore(overrides: Partial<MeasurementStorage> = {}) {
  const storage = { read: (key: string) => typeof window === 'undefined'
    ? Promise.reject(new Error('本地度量默认存储需要桌面/浏览器环境；headless 请明确提供隔离存储。'))
    : readPersistentItem(key), exchange: compareExchangePersistentItem, ...overrides };
  return {
    async read() { return parseMeasurementJournal(await storage.read(MEASUREMENT_KEY)); },
    async append(event: MeasurementEvent) {
      const snapshot = structuredClone(event);
      let raw = await storage.read(MEASUREMENT_KEY);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const next = appendMeasurementEvent(raw, snapshot);
        if (next === raw) return;
        const result = await storage.exchange(MEASUREMENT_KEY, raw, next);
        if (result.swapped) return;
        raw = result.currentValue;
      }
      throw new Error('度量并发冲突，四次比较交换仍未保存；原记录未覆盖，请刷新核对。');
    },
  };
}
export type MeasurementStore = ReturnType<typeof createMeasurementStore>;
