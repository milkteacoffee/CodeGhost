import { redactCredentialText } from './credentialRedaction';

export const TRACE_BODY_LIMIT = 4 * 1024 * 1024;
const privateField = /^(?:key|token|authorization|proxy.authorization|cookie|set.cookie|api.?key|access.?token|refresh.?token|auth.?token|password|passwd|pwd|secret|client.?secret|private.?key|credential|x.api.key|x.goog.api.key)$/i;
const reasoningField = /^(?:reasoning_content|reasoning_details|encrypted_content|signature|thoughtSignature)$/i;
const mediaField = /^(?:image_url|input_audio|audio|video_url|inline_data|inlineData|file_data|fileData)$/;

export function traceSecrets(input: string, headers?: HeadersInit): string[] {
  const values: string[] = [];
  new Headers(headers).forEach((value, key) => {
    if (!['content-type', 'accept', 'user-agent', 'anthropic-version', 'openai-beta'].includes(key.toLowerCase())) {
      values.push(value);
      const token = value.match(/^(?:Bearer|Basic|Token)\s+(.+)$/i)?.[1];
      if (token) values.push(token);
    }
  });
  try {
    const url = new URL(input);
    if (url.username) values.push(url.username);
    if (url.password) values.push(url.password);
    url.searchParams.forEach((value, key) => { if (privateField.test(key)) values.push(value); });
  } catch {}
  return [...new Set(values.filter(Boolean))].sort((left, right) => right.length - left.length);
}

export function traceText(value: string, secrets: readonly string[] = []): string {
  return redactCredentialText(secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value));
}

function requestParameters(parsed: unknown, secrets: readonly string[]): Record<string, unknown> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const parameters: Record<string, unknown> = {};
  const primitive = (value: unknown) => typeof value === 'string' ? traceText(value, secrets).slice(0, 200)
    : typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  for (const key of ['model', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'stream', 'reasoning_effort']) {
    const value = primitive(record[key]);
    if (value !== undefined) parameters[key] = value;
  }
  const nestedFields = { reasoning: ['effort', 'summary'], thinking: ['type', 'budget_tokens'], output_config: ['effort'] };
  for (const [key, fields] of Object.entries(nestedFields)) {
    const source = record[key];
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    parameters[key] = Object.fromEntries(fields.flatMap(field => {
      const value = primitive((source as Record<string, unknown>)[field]);
      return value === undefined ? [] : [[field, value]];
    }));
  }
  return parameters;
}

function redactBody(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (depth > 40) return '[OMITTED_DEPTH_LIMIT]';
  if (typeof value === 'string') {
    if (/^data:/i.test(value)) return '[OMITTED_INLINE_MEDIA]';
    return traceText(value, secrets);
  }
  if (Array.isArray(value)) return value.map(item => redactBody(item, secrets, depth + 1));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.thought===true) return {thought:true,content:'[OMITTED_NATIVE_REASONING]'};
    if (['reasoning', 'thinking', 'redacted_thinking'].includes(String(record.type))) return { type: record.type, content: '[OMITTED_NATIVE_REASONING]' };
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, privateField.test(key) ? '[REDACTED]'
      : reasoningField.test(key) ? '[OMITTED_NATIVE_REASONING]'
        : mediaField.test(key) ? '[OMITTED_MEDIA]' : redactBody(item, secrets, depth + 1)]));
  }
  return value;
}

export function traceRequestBody(body: BodyInit | null | undefined, includeContent: boolean, secrets: readonly string[]) {
  if (typeof body !== 'string') return { bodyState: includeContent ? body == null ? 'empty' : 'omitted-non-json' : 'metadata-only' };
  if (new TextEncoder().encode(body).byteLength > TRACE_BODY_LIMIT) return { bodyState: 'omitted-size-limit' };
  try {
    const parsed = JSON.parse(body);
    const parameters = requestParameters(parsed, secrets);
    return includeContent ? { bodyState: 'redacted-json', requestParameters: parameters, requestBody: redactBody(parsed, secrets) }
      : { bodyState: 'metadata-only', requestParameters: parameters };
  } catch { return { bodyState: includeContent ? 'omitted-non-json' : 'metadata-only' }; }
}

export function traceEndpoint(input: string): { endpoint: string; operation: string } {
  try {
    const url = new URL(input);
    const operations = ['chat/completions', 'responses', 'messages', 'images/generations', 'images/edits', 'audio/speech', 'audio/transcriptions'];
    return { endpoint: url.origin, operation: operations.find(route => url.pathname.endsWith('/' + route)) ?? 'model-request' };
  } catch { return { endpoint: 'unknown', operation: 'model-request' }; }
}
