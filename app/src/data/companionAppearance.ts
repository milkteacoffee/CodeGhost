import type { ActivityPhase } from '../api/agentActivity';

export const COMPANION_CHARACTERS = [
  { id: 'codeghost-brand', name: '小幽', description: '经典代码幽灵 · 沉着可靠' },
  { id: 'moon', name: '月影', description: '月耳星灵 · 安静专注' },
  { id: 'sprout', name: '芽芽', description: '叶冠森灵 · 温暖有劲' },
] as const;
export type CompanionCharacterId = typeof COMPANION_CHARACTERS[number]['id'];
export const COMPANION_ACCESSORIES = [
  { id: 'none', name: '原装' }, { id: 'scarf', name: '围巾' }, { id: 'glasses', name: '眼镜' },
] as const;
export type CompanionAccessory = typeof COMPANION_ACCESSORIES[number]['id'];
export const COMPANION_APPEARANCE_KEY = 'codeghost.companion.appearance.v1';
export interface CompanionAppearance {
  version: 1;
  character: CompanionCharacterId;
  accessory: CompanionAccessory;
  workMs: number;
  projects: string[];
}
interface AppearanceStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}
export function companionCharacter(value: unknown): CompanionCharacterId {
  return COMPANION_CHARACTERS.find(item => item.id === value)?.id ?? 'codeghost-brand';
}
export function companionAccessory(value: unknown): CompanionAccessory {
  return COMPANION_ACCESSORIES.find(item => item.id === value)?.id ?? 'none';
}
export function readCompanionAppearance(storage: AppearanceStorage): CompanionAppearance {
  let raw: Partial<CompanionAppearance> = {};
  try {
    const parsed = JSON.parse(storage.getItem(COMPANION_APPEARANCE_KEY) || '{}');
    if (parsed && typeof parsed === 'object' && (parsed.version === 1 || parsed.version === undefined)) raw = parsed;
  } catch { raw = {}; }
  return { version: 1, character: companionCharacter(raw.character), accessory: companionAccessory(raw.accessory),
    workMs: typeof raw.workMs === 'number' && Number.isFinite(raw.workMs) ? Math.max(0, Math.min(315360000000, raw.workMs)) : 0,
    projects: Array.isArray(raw.projects) ? [...new Set(raw.projects.filter(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))].slice(0, 512) : [] };
}
export function saveCompanionAppearance(storage: AppearanceStorage, appearance: CompanionAppearance): boolean {
  try { storage.setItem(COMPANION_APPEARANCE_KEY, JSON.stringify(appearance)); return true; } catch { return false; }
}
export function companionWorking(phase: ActivityPhase): boolean {
  return ['thinking', 'reading', 'coding', 'running', 'verifying', 'responding'].includes(phase);
}
export function addCompanionWork(appearance: CompanionAppearance, elapsed: number): CompanionAppearance {
  if (!Number.isFinite(elapsed) || elapsed <= 0 || elapsed > 45000) return appearance;
  return { ...appearance, workMs: Math.min(315360000000, appearance.workMs + elapsed) };
}
export async function companionProjectSignature(projectPath: string): Promise<string> {
  const separator = String.fromCharCode(92);
  const normalized = projectPath.trim().replaceAll('/', separator).split(separator).filter(Boolean).join(separator).toLowerCase();
  if (!normalized) return '';
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
}
export function addCompanionProject(appearance: CompanionAppearance, signature: string): CompanionAppearance {
  if (!/^[a-f0-9]{64}$/.test(signature) || appearance.projects.includes(signature) || appearance.projects.length >= 512) return appearance;
  return { ...appearance, projects: [...appearance.projects, signature] };
}
export function companionGrowth(appearance: CompanionAppearance, completedRuns: number) {
  const score = Math.floor(appearance.workMs / 60000) + Math.min(appearance.projects.length, 20) * 10 + Math.min(completedRuns, 100) * 2;
  const stage = score >= 600 ? 3 : score >= 180 ? 2 : score >= 30 ? 1 : 0;
  return { stage, name: ['初遇', '熟悉', '默契', '并肩伙伴'][stage], minutes: Math.floor(appearance.workMs / 60000) };
}
