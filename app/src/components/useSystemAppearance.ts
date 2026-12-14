import { useSyncExternalStore } from 'react';

const DARK_SCHEME = '(prefers-color-scheme: dark)';
function subscribe(listener: () => void): () => void {
  const media = window.matchMedia(DARK_SCHEME);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
const snapshot = () => window.matchMedia(DARK_SCHEME).matches;

/** 只订阅系统配色事件，不轮询，不写入偏好。 */
export function useSystemAppearance(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true);
}
