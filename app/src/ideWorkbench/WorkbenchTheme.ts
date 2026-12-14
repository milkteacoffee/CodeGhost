import type { Snapshot } from './protocol';
import { colorContrast, normalizeAppearanceOptions, resolveAppearance, type AppearancePreferences } from '../api/appearance';

const HOST_THEME_TOKENS = {
  background: '--ide-background', editorBackground: '--ide-editor-background', foreground: '--ide-foreground',
  muted: '--ide-muted', border: '--ide-border', inputBackground: '--ide-input-background',
  selection: '--ide-selection', accent: '--ide-accent',
} as const;

/** 仅接受宿主提供的颜色值，旧宿主缺省时使用 CSS 主题回退；切换主题时清除上轮值。 */
export function applyWorkbenchTheme(snapshot: Snapshot, root: HTMLElement, app: HTMLElement, preferences?: AppearancePreferences) {
  const mode = preferences ? preferences.themeMode === 'system' ? 'ide' : preferences.themeMode : snapshot.settings.theme;
  const theme = mode === 'ide' ? snapshot.ideDark ? 'dark' : 'light' : mode === 'oled' ? 'dark' : mode;
  if (preferences) {
    const hostColors = new Set(['--canvas', '--ink', '--ink-2', '--ink-3', '--ink-4', '--surface-1', '--surface-2',
      '--surface-control', '--hairline', '--hairline-2', '--content-strong', '--content-link', '--content-code']);
    const tokens = resolveAppearance(preferences, snapshot.ideDark);
    for (const [key, value] of Object.entries(tokens)) {
      if (mode === 'ide' && hostColors.has(key) && !preferences.appearance?.highContrast) app.style.removeProperty(key);
      else app.style.setProperty(key, value);
    }
    root.style.fontSize = tokens['--text-body'];
    app.style.backgroundColor = 'var(--canvas)'; app.style.color = 'var(--ink)';
  }
  const options = normalizeAppearanceOptions(preferences?.appearance);
  app.dataset.reducedMotion = String(options.reducedMotion); app.dataset.acrylic = String(options.acrylic);
  root.dataset.theme = theme; app.dataset.theme = theme; root.dataset.themeSource = mode;
  if (!preferences) root.style.fontSize = snapshot.settings.fontSize + 'px';
  for (const [key, token] of Object.entries(HOST_THEME_TOKENS)) {
    const color = snapshot.themeColors?.[key as keyof typeof HOST_THEME_TOKENS];
    if (mode === 'ide' && color && /^#[a-f\d]{6}$/i.test(color)) root.style.setProperty(token, color);
    else root.style.removeProperty(token);
  }
  const accent = preferences?.accentColor ?? (mode === 'ide' && /^#[a-f\d]{6}$/i.test(snapshot.themeColors?.accent ?? '')
    ? snapshot.themeColors!.accent : snapshot.settings.accent);
  const solid = /^#[a-f\d]{6}$/i.test(accent) ? accent : '#54a8ef';
  root.style.setProperty('--accent', solid);
  root.style.setProperty('--accent-solid', solid);
  root.style.setProperty('--accent-on', colorContrast(solid, '#102033') >= 4.5 ? '#102033'
    : colorContrast(solid, '#ffffff') >= 4.5 ? '#ffffff' : '#000000');
}
