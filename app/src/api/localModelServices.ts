import { ollamaOrigin, isLocalOllamaModel } from './ollamaEndpoint';

/** 服务只是协议预设，不安装、不启动模型服务，也不自动下载模型。 */
export const LOCAL_MODEL_SERVICES = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', managed: true },
  { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', managed: false },
  { id: 'llamacpp', name: 'llama.cpp', baseUrl: 'http://127.0.0.1:9931/v1', managed: false },
  { id: 'vllm', name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1', managed: false },
  { id: 'local-openai', name: '自定义兼容服务', baseUrl: '', managed: false },
] as const;

export function isLocalModelProvider(id: string): boolean {
  return LOCAL_MODEL_SERVICES.some(service => service.id === id);
}

/** 本地直连严格限定回环地址，远程服务器应使用第三方供应商入口。 */
export function localModelBaseUrl(id: string, value: string): string {
  if (!isLocalModelProvider(id)) return '';
  if (id === 'ollama') {
    const origin = ollamaOrigin(value);
    return origin ? origin + '/v1' : '';
  }
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) return '';
    const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$|\/models$/, '');
    return url.origin + (path || '/v1');
  } catch { return ''; }
}

export function isLocalServiceModel(id: string, model: string): boolean {
  return id === 'ollama' ? isLocalOllamaModel(model)
    : typeof model === 'string' && model.trim().length > 0 && model.length <= 256
      && !Array.from(model).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}
