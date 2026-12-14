import { persistentStorage } from './persistentKv';
import type { ToolRegistration, ToolLibraryView } from './localToolLibraryTypes';

export interface ToolPin { id: string; name: string; version: number }
const key = 'codeghost.tool-pins.v1';
const limit = 12;

export function parsePins(raw: string | null): ToolPin[] {
  if (!raw || raw.length > 8192) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const pins = new Map<string, ToolPin>();
    for (const pin of list) {
      if (!pin || typeof pin.id !== 'string' || !/^[a-f0-9]{64}$/.test(pin.id) ||
        typeof pin.name !== 'string' || !pin.name.trim() || pin.name.length > 120 ||
        !Number.isSafeInteger(pin.version) || pin.version < 1) continue;
      pins.set(pin.id, { id: pin.id, name: pin.name, version: pin.version });
      if (pins.size === limit) break;
    }
    return [...pins.values()];
  } catch { return []; }
}

export function readToolPins() {
  return parsePins(persistentStorage.getItem(key));
}

export function updateToolPin(entry: ToolRegistration | string, pinned: boolean) {
  const id = typeof entry === 'string' ? entry : entry.id;
  const list = readToolPins().filter(pin => pin.id !== id);
  if (pinned && typeof entry !== 'string') {
    if (list.length >= limit) throw Error('最多固定 12 个工具，请先取消一个。');
    list.unshift({ id, version: entry.version, name: entry.contract.name.slice(0,120) });
  }
  const raw = JSON.stringify(list);
  if (parsePins(raw).length !== list.length) throw Error('无法保存此工具标识。');
  persistentStorage.setItem(key, raw);
  return list;
}

// Pins only navigate. Selection, preflight and explicit batch approval remain with the library.
export function activePin(view: ToolLibraryView | undefined, pin: ToolPin) {
  return !view?.error && view?.tools.some(tool => !tool.error && tool.active === true &&
    tool.registration.id === pin.id && tool.registration.version === pin.version &&
    tool.registration.contract.name.slice(0,120) === pin.name);
}
