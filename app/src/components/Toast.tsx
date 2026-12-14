import { useAppState } from '../store/store';

export function Toast() {
  const state = useAppState(['toast']);
  if (!state.toast) return null;
  return <div id="toast" role="status" aria-live="polite" style={{ display: 'block' }}>{state.toast}</div>;
}
