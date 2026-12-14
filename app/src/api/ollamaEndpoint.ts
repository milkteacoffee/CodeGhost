export const OLLAMA_PROVIDER = 'ollama';
export const DEFAULT_OLLAMA_ADDRESS = 'http://127.0.0.1:11434';

export function ollamaOrigin(value: string): string {
  try {
    const url = new URL(value.trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const root = ['', '/', '/v1', '/v1/'].includes(url.pathname);
    return local && url.protocol === 'http:' && root && !url.username && !url.password && !url.search && !url.hash
      ? url.origin : '';
  } catch {
    return '';
  }
}

export function isLocalOllamaModel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256
    && /^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(value)
    && !/(?:^|[:/_-])cloud(?:$|[:/_-])/i.test(value);
}
