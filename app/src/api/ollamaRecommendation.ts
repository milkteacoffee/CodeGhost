import { OLLAMA_PRESETS, type InstalledOllamaModel, type OllamaPreset } from './localOllama';
import type { LocalModelEnvironment } from './systemResources';

const gib = 1024 ** 3;
const gb = 1000 ** 3;

export type OllamaRecommendation =
  | { kind: 'installed'; model: InstalledOllamaModel; preset?: OllamaPreset }
  | { kind: 'download'; preset: OllamaPreset; diskEstimated: boolean }
  | { kind: 'unavailable'; reason: 'memory-unknown' | 'memory-low' | 'disk-low' | 'catalog' };

function installedParameters(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*([bm])$/i.exec(value.trim());
  return match ? Number(match[1]) / (match[2].toLowerCase() === 'm' ? 1000 : 1) : 0;
}

function modelSizeLimit(environment: LocalModelEnvironment, memoryGiB: number): number {
  const processors = environment.logicalProcessors ?? 0;
  const dedicatedGiB = (environment.dedicatedVideoMemoryBytes ?? 0) / gib;
  // Dedicated capacity and shared RAM are separate. The RAM estimate remains a
  // requirement even when the driver can offload model layers to another device.
  if (environment.unifiedMemory || dedicatedGiB >= 8 || (processors >= 12 && memoryGiB >= 16)) return 10;
  if (dedicatedGiB >= 6 || processors >= 8) return 8;
  if (dedicatedGiB >= 2 || processors >= 4) return 4;
  return 2;
}

export async function recommendOllamaModel(
  environment: LocalModelEnvironment | null,
  installed: readonly InstalledOllamaModel[],
  inspect: (id: string) => Promise<boolean | undefined>,
): Promise<OllamaRecommendation> {
  if (!environment || environment.availableMemoryBytes == null || !Number.isFinite(environment.availableMemoryBytes)) {
    return { kind: 'unavailable', reason: 'memory-unknown' };
  }
  const memoryGiB = environment.availableMemoryBytes / gib;
  const maxParameters = modelSizeLimit(environment, memoryGiB);
  const fits = (parametersB: number, requiredGiB: number) => parametersB > 0
    && parametersB <= maxParameters && requiredGiB <= memoryGiB;
  const candidates = installed.map(model => {
    const preset = OLLAMA_PRESETS.find(item => item.id === model.id.toLowerCase());
    const parametersB = preset?.parametersB ?? installedParameters(model.parameters);
    const estimatedMemoryGiB = model.size / gib * 1.2 + 1.5;
    const requiredGiB = Math.max(preset?.memoryGiB ?? 0, estimatedMemoryGiB);
    return { model, preset, parametersB, requiredGiB };
  }).filter(candidate => fits(candidate.parametersB, candidate.requiredGiB))
    .sort((a, b) => b.parametersB - a.parametersB || a.model.size - b.model.size);
  // Read only metadata for the best three matches. A custom model can be an
  // embedding model, so it must declare completion support before recommendation.
  const inspected = await Promise.all(candidates.slice(0, 3).map(async candidate => {
    try {
      const completion = await inspect(candidate.model.id);
      return completion === true || (completion === undefined && candidate.preset) ? candidate : undefined;
    } catch {
      return undefined;
    }
  }));
  const reusable = inspected.find(Boolean);
  if (reusable) return { kind: 'installed', model: reusable.model, preset: reusable.preset };

  const compatible = OLLAMA_PRESETS.filter(model => fits(model.parametersB, model.memoryGiB))
    .sort((a, b) => b.parametersB - a.parametersB || a.diskGB - b.diskGB);
  if (!compatible.length) return { kind: 'unavailable', reason: 'memory-low' };
  const installedIds = new Set(installed.map(model => model.id.toLowerCase()));
  const downloadable = compatible.filter(model => !installedIds.has(model.id));
  if (!downloadable.length) return { kind: 'unavailable', reason: 'catalog' };

  const freeBytes = environment.modelDiskAvailableBytes;
  const preset = downloadable.find(model => freeBytes == null
    || freeBytes >= model.diskGB * gb + Math.max(0.5, model.diskGB * 0.1) * gb);
  return preset ? { kind: 'download', preset, diskEstimated: freeBytes != null }
    : { kind: 'unavailable', reason: 'disk-low' };
}
