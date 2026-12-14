import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyWorkbenchTheme } from '../ideWorkbench/WorkbenchTheme';
import { DEFAULT_APPEARANCE, type AppearancePreferences } from '../api/appearance';
import type { Snapshot } from '../ideWorkbench/protocol';

function element() {
  const values = new Map<string, string>();
  return { dataset: {}, style: { setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => values.delete(key) }, values };
}
const snapshot = { ideDark: true, settings: { theme: 'ide', fontSize: 14, accent: '#54a8ef' },
  themeColors: { background: '#2b2d30', foreground: '#eeeeee', accent: '#cc8844' } } as Snapshot;
const base: AppearancePreferences = { themeMode: 'system', themeColor: '', accentColor: '#8b5cf6', appearance: { ...DEFAULT_APPEARANCE } };

test('共享跟随 IDE 时保留宿主颜色；OLED、明暗、高对比与无偏好旧版均有正确回退', () => {
  for (const preferences of [undefined, base, { ...base, appearance: undefined }, { ...base, themeMode: 'oled' as const },
    { ...base, themeMode: 'light' as const }, { ...base, appearance: { ...DEFAULT_APPEARANCE, highContrast: true } }]) {
    for (const ideDark of [true, false]) {
      const root = element(), app = element();
      applyWorkbenchTheme({ ...snapshot, ideDark }, root as unknown as HTMLElement, app as unknown as HTMLElement, preferences);
      if (preferences?.themeMode === 'oled') assert.equal(app.values.get('--canvas'), '#000000');
      else if (!preferences || preferences.themeMode === 'system' && !preferences.appearance?.highContrast) assert.equal(app.values.has('--canvas'), false);
      if (preferences?.appearance?.highContrast) assert.equal(app.values.get('--ink'), ideDark ? '#ffffff' : '#111111');
    }
  }
  const root = element(), app = element();
  applyWorkbenchTheme({ ...snapshot, settings: { ...snapshot.settings, theme: 'dark', accent: 'invalid' }, themeColors: undefined },
    root as unknown as HTMLElement, app as unknown as HTMLElement);
  assert.equal(root.values.get('--accent'), '#54a8ef');
});
