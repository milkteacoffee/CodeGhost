import type { AudioFormat } from '../audioAttachments';

export type GenerationKind = 'image' | 'image-edit' | 'audio-speech' | 'audio-sfx' | 'video';
export type GenerationEndpointKind = GenerationKind | 'audio-transcription';
export type GenerationShape = 'openai-images' | 'openai-speech' | 'openai-transcription' | 'openai-chat-image' | 'openai-responses-image' | 'openai-chat-audio' | 'gemini-image' | 'gemini-content-image' | 'openrouter-image' | 'qwen-wanx' | 'qwen-speech' | 'qwen-video' | 'volc-visual' | 'custom';
export interface GenerationPolling {
  taskIdField: string;
  route: string;
  statusField: string;
  pending: string[];
  succeeded: string[];
  failed: string[];
  intervalMs: number;
  maxPolls: number;
}
export interface GenerationEndpoint {
  id: string;
  providerId?: string;
  managedByModel?: boolean;
  kind: GenerationEndpointKind;
  label: string;
  baseUrl: string;
  insecureHttpOrigin?: string;
  shape: GenerationShape;
  models: string[];
  enabled: boolean;
  verified: false;
  downloadHosts?: string[];
  limits?: { sizes?: string[]; voices?: string[]; maxSeconds?: number; maxBatch?: number; audioFormats?: AudioFormat[] };
  pricing?: import('../modelPricing').MediaPricing;
  modelPricing?: import('../modelPricing').ModelPrice;
  custom?: {
    route: string;
    auth: 'bearer' | 'x-api-key' | 'x-goog-api-key';
    body: Record<string, unknown>;
    output: { encoding: 'base64' | 'url' | 'binary' | 'text'; field?: string };
    reference?: boolean;
    transparent?: boolean;
    polling?: GenerationPolling;
  };
}
export interface GenerationRequest {
  path: string;
  prompt: string;
  endpoint_id?: string;
  model?: string;
  size?: string;
  transparent?: boolean;
  reference_path?: string;
  mode?: 'speech' | 'sfx';
  voice?: string;
  seconds?: number;
}
export interface GeneratedArtifact {
  path: string;
  manifestPath?: string;
  kind: GenerationKind;
  bytes: number;
  sha256: string;
  mime: string;
  dimensions?: { width: number; height: number };
  durationMs?: number;
  endpointId: string;
  model: string;
  prompt: string;
  cost?: number;
  referencePath?: string;
  promptOmittedCharacters?: number;
  currency?: 'CNY' | 'USD';
  costBasis: 'configured-estimate' | 'unknown';
}
export interface PreparedGenerationItem {
  cachedContent?: string;
  request: GenerationRequest;
  endpoint: GenerationEndpoint;
  kind: GenerationKind;
  estimatedCost?: number;
}
export interface GenerationPlan {
  callJson: string;
  items: PreparedGenerationItem[];
  manifestPath: string;
  style: string;
  summary: string;
  referenceImage?: string;
  notice: string;
}
export interface GenerationContext { workspacePath?: string; signal?: AbortSignal; approval?: GenerationPlan; sessionId?: string }
export interface GenerationFailure { path: string; error: string; charged: 'possible' | 'not-requested' }
export interface GenerationResult {
  success: boolean;
  result?: { artifact?: GeneratedArtifact; succeeded: GeneratedArtifact[]; failed: GenerationFailure[]; summary: string; manifestPath?: string; notice: string };
  error?: string;
}
