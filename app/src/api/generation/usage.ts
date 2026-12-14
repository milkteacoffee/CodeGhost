import { persistentStorage, reportPersistenceIssue } from '../persistentKv';
import { GENERATION_CHANGED } from './registry';

const USAGE_KEY = 'codeghost.generation-usage.v1';
export interface GenerationUsage {
  at: string;
  endpointId: string;
  model: string;
  status: 'succeeded' | 'failed';
  bytes?: number;
  estimate?: number;
  currency?: string;
  charged: 'possible' | 'not-requested';
  costBasis: 'configured-estimate' | 'unknown';
  operation?: 'audio-transcription';
}

export function listGenerationUsage(): GenerationUsage[] {
  try {
    const parsed = JSON.parse(persistentStorage.getItem(USAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.slice(-100) : [];
  } catch { return []; }
}

export function recordGenerationUsage(usage: Omit<GenerationUsage, 'at'>): void {
  try {
    persistentStorage.setItem(USAGE_KEY, JSON.stringify([...listGenerationUsage(), {
      ...usage, at: new Date().toISOString(),
    }].slice(-100)));
  } catch {
    reportPersistenceIssue(USAGE_KEY, '媒体请求详情未保存；不影响总用量记账，不会自动重试生成');
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(GENERATION_CHANGED));
  }
}
