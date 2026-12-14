import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { isTauri } from './keyring';

/** 桌面走插件；QuickJS 宿主的 fetch 已由 Rust 提供，不依赖 WebView 插件 IPC。 */
export function mcpFetch(input: string, init?: RequestInit): Promise<Response> {
  const nativeRuntime = (globalThis as typeof globalThis & { __CODEGHOST_NATIVE_RUNTIME__?: boolean }).__CODEGHOST_NATIVE_RUNTIME__ === true;
  return (isTauri() && !nativeRuntime ? nativeFetch : globalThis.fetch)(input, init);
}
