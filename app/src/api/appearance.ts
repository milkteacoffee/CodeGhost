export type ThemeMode = 'dark' | 'light' | 'system' | 'oled';

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'system' || value === 'oled' ? value : 'dark';
}

/** 旧自定义模式回到受控深色；跟随系统只影响显示，不覆盖用户保存的模式。 */
export function resolveThemeMode(value: unknown, systemDark: boolean): 'dark' | 'light' {
  const mode = normalizeThemeMode(value);
  return mode === 'system' ? systemDark ? 'dark' : 'light' : mode === 'oled' ? 'dark' : mode;
}

export interface AppearanceOptions {
  density: 'compact' | 'standard' | 'comfortable';
  uiFont: 'system' | 'inter' | 'pingfang';
  codeFont: 'system' | 'jetbrains' | 'fira' | 'cascadia';
  codeTheme: 'github' | 'one-dark' | 'dracula';
  textScale: 'small' | 'standard' | 'large' | 'extra-large';
  lineHeight: 'compact' | 'standard' | 'comfortable';
  radius: 'square' | 'small' | 'large';
  scrollbars: 'standard' | 'thin' | 'hidden';
  acrylic: boolean;
  reducedMotion: boolean;
  highContrast: boolean;
}

export const DEFAULT_APPEARANCE: Readonly<AppearanceOptions> = {
  density: 'compact', uiFont: 'system', codeFont: 'system', codeTheme: 'github', textScale: 'standard',
  lineHeight: 'standard', radius: 'small', scrollbars: 'thin', acrylic: false,
  reducedMotion: false, highContrast: false,
};

/** 持久化数据与旧客户端输入不直接进入 CSS；只接收白名单值。 */
export function normalizeAppearanceOptions(value: unknown): AppearanceOptions {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const result = { ...DEFAULT_APPEARANCE };
  const choices = {
    density: ['compact', 'standard', 'comfortable'], uiFont: ['system', 'inter', 'pingfang'],
    codeFont: ['system', 'jetbrains', 'fira', 'cascadia'], codeTheme: ['github', 'one-dark', 'dracula'],
    textScale: ['small', 'standard', 'large', 'extra-large'], lineHeight: ['compact', 'standard', 'comfortable'],
    radius: ['square', 'small', 'large'], scrollbars: ['standard', 'thin', 'hidden'],
  };
  for (const [key, values] of Object.entries(choices)) {
    if (typeof record[key] === 'string' && values.includes(record[key] as string)) Object.assign(result, { [key]: record[key] });
  }
  for (const key of ['acrylic', 'reducedMotion', 'highContrast'] as const) result[key] = record[key] === true;
  return result;
}

export interface AppearancePreferences {
  themeMode: ThemeMode;
  themeColor: string;
  accentColor: string;
  textSize?: 'standard' | 'large';
  appearance?: AppearanceOptions;
}
export type AppearancePatch = Omit<Partial<AppearancePreferences>, 'appearance'> & { appearance?: Partial<AppearanceOptions> };

export function appearanceLayoutTokens(input?: AppearanceOptions): Record<string, string> {
  const value = normalizeAppearanceOptions(input);
  const density = { compact: [12, 6, 48], standard: [16, 10, 56], comfortable: [24, 14, 64] }[value.density];
  const codeThemes = {
    github: ['#0d1117', '#e6edf3', '#ff7b72', '#a5e6ad', '#79c0ff', '#8b949e'],
    'one-dark': ['#282c34', '#abb2bf', '#c678dd', '#98c379', '#d19a66', '#7f848e'],
    dracula: ['#282a36', '#f8f8f2', '#ff79c6', '#f1fa8c', '#bd93f9', '#a0a8cc'],
  }[value.codeTheme];
  const uiFonts = { system: 'system-ui, -apple-system, "Segoe UI", sans-serif', inter: 'Inter, system-ui, sans-serif',
    pingfang: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif' };
  const codeFonts = { system: 'ui-monospace, "Cascadia Code", Consolas, monospace',
    jetbrains: '"JetBrains Mono", ui-monospace, Consolas, monospace', fira: '"Fira Code", ui-monospace, Consolas, monospace',
    cascadia: '"Cascadia Code", ui-monospace, Consolas, monospace' };
  return {
    '--appearance-section-gap': density[0] + 'px', '--appearance-row-y': density[1] + 'px',
    '--appearance-row-height': density[2] + 'px', '--settings-card-padding': density[0] + 'px',
    '--font-ui': uiFonts[value.uiFont], '--font-code': codeFonts[value.codeFont],
    '--reading-line-height': String({ compact: 1.55, standard: 1.75, comfortable: 1.95 }[value.lineHeight]),
    '--component-radius': { square: '2px', small: '8px', large: '14px' }[value.radius],
    '--r-xs': 'var(--component-radius)', '--r-sm': 'var(--component-radius)', '--r-md': 'var(--component-radius)',
    '--r-lg': 'var(--component-radius)', '--radius-md': 'var(--component-radius)', '--radius-lg': 'var(--component-radius)',
    '--scrollbar-width': { standard: 'auto', thin: 'thin', hidden: 'none' }[value.scrollbars],
    '--scrollbar-size': { standard: '12px', thin: '6px', hidden: '0px' }[value.scrollbars],
    '--material-blur': value.acrylic ? 'blur(14px)' : 'none',
    '--material-background': value.acrylic ? 'color-mix(in srgb, var(--surface-shell) 84%, transparent)' : 'var(--surface-shell)',
    '--motion-duration': value.reducedMotion ? '0s' : '160ms',
    '--code-background': codeThemes[0], '--code-foreground': codeThemes[1], '--code-keyword': codeThemes[2],
    '--code-string': codeThemes[3], '--code-number': codeThemes[4], '--code-comment': codeThemes[5],
    '--code-key': { github: '#79c0ff', 'one-dark': '#61afef', dracula: '#bd93f9' }[value.codeTheme],
    '--code-meta': { github: '#d2a8ff', 'one-dark': '#e5c07b', dracula: '#50fa7b' }[value.codeTheme],
    '--code-punctuation': codeThemes[1],
  };
}

const DEFAULT_ACCENT = '#3ec6ff';
const DARK = { canvas: '#09090b', surfaces: ['#18181b', '#242427', '#303035', '#121212', '#18181b'],
  ink: ['#eceef2', '#c5cad3', '#a4adbb', '#9ba5b4'], lines: ['#27272a', '#52525b'] };
const LIGHT = { canvas: '#fafafa', surfaces: ['#ffffff', '#f4f4f5', '#e9e9ed', '#ffffff', '#f4f4f5'],
  ink: ['#20242c', '#414955', '#616b7a', '#687384'], lines: ['#e4e4e7', '#b4b4bf'] };

function hexColor(value: string, fallback: string): string {
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

function channels(color: string): number[] {
  return [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16));
}

function mix(first: string, second: string, amount: number): string {
  const target = channels(second);
  return '#' + channels(first).map((value, index) => Math.round(value * (1 - amount) + target[index] * amount)
    .toString(16).padStart(2, '0')).join('');
}

function luminance(color: string): number {
  return channels(color).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
}

export function colorContrast(first: string, second: string): number {
  const left = luminance(first), right = luminance(second);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

function readable(color: string, backgrounds: string[], light: boolean): string {
  for (let step = 0; step <= 100; step++) {
    const candidate = mix(color, light ? '#000000' : '#ffffff', step / 100);
    if (backgrounds.every(background => colorContrast(candidate, background) >= 4.5)) return candidate;
  }
  return light ? '#000000' : '#ffffff';
}

export function resolveAppearance(preferences: AppearancePreferences, systemDark = true): Record<string, string> {
  const themeMode = resolveThemeMode(preferences.themeMode, systemDark);
  const options = normalizeAppearanceOptions(preferences.appearance);
  const canvas = preferences.themeMode === 'oled' ? '#000000' : themeMode === 'light' ? LIGHT.canvas : DARK.canvas;
  const light = themeMode === 'light';
  const palette = light ? LIGHT : DARK;
  const surfaces = preferences.themeMode === 'oled' ? ['#090909', '#141414', '#202020', '#050505', '#080808'] : palette.surfaces;
  const accentSolid = hexColor(preferences.accentColor, DEFAULT_ACCENT);
  const selection = mix(canvas, light ? '#000000' : '#ffffff', light ? 0.055 : 0.065);
  const backgrounds = [canvas, ...surfaces, selection];
  const accentOn = colorContrast(accentSolid, '#102033') >= 4.5 ? '#102033'
    : colorContrast(accentSolid, '#ffffff') >= 4.5 ? '#ffffff' : '#000000';
  const hover = mix(accentSolid, accentOn === '#ffffff' ? '#000000' : '#ffffff', 0.12);
  const accent = readable(accentSolid, backgrounds, light);
  const actionOn = colorContrast(accent, '#102033') >= 4.5 ? '#102033'
    : colorContrast(accent, '#ffffff') >= 4.5 ? '#ffffff' : '#000000';
  const tokens: Record<string, string> = {
    '--canvas': canvas, '--surface-1': surfaces[0], '--surface-2': surfaces[1], '--surface-3': surfaces[2],
    '--surface-raise': surfaces[3], '--surface-shell': surfaces[4],
    '--hairline': palette.lines[0],
    '--hairline-2': palette.lines[1],
    '--accent': accent, '--accent-2': accent, '--accent-solid': accentSolid,
    '--accent-on': accentOn, '--accent-solid-hover': hover === accentSolid ? mix(accentSolid, accentOn, 0.08) : hover,
    '--selection-bg': selection,
    '--border-subtle': mix(canvas, light ? '#000000' : '#ffffff', light ? 0.085 : 0.09),
    '--surface-control': mix(surfaces[0], light ? '#000000' : '#ffffff', 0.035),
    '--overlay': light ? 'rgb(15 23 42 / .28)' : 'rgb(0 0 0 / .64)',
    '--shadow-dialog': light ? '0 24px 80px rgb(15 23 42 / .18)' : '0 32px 100px rgb(0 0 0 / .55)',
    '--edge-highlight': light ? 'rgb(255 255 255 / .9)' : 'rgb(255 255 255 / .055)',
    '--surface-input': mix(surfaces[0], light ? '#000000' : '#ffffff', 0.025),
    '--shadow-card': light ? '0 4px 20px rgb(15 23 42 / .045)' : '0 8px 28px rgb(0 0 0 / .16)',
    '--shadow-input': light ? '0 12px 40px rgb(15 23 42 / .09)' : '0 18px 58px rgb(0 0 0 / .32)',
    '--focus-ring': 'color-mix(in srgb, var(--accent) 18%, transparent)',
    '--action-primary': accent, '--action-on': actionOn,
    '--action-hover': mix(accent, actionOn === '#ffffff' ? '#000000' : '#ffffff', 0.08),
    '--chart-1': accent,
    '--chart-2': readable(mix(accentSolid, '#a29edc', 0.75), backgrounds, light),
    '--chart-3': readable(mix(accentSolid, '#70b7a7', 0.75), backgrounds, light),
    '--chart-4': readable(mix(accentSolid, '#c3a98c', 0.8), backgrounds, light),
    '--chart-5': readable(mix(accentSolid, '#bc9bb1', 0.8), backgrounds, light),
    '--content-link': accent, '--content-strong': readable(palette.ink[0], backgrounds, light),
    '--content-code': readable(light ? '#6a36a2' : '#cfb5ff', backgrounds, light),
    '--think': readable(light ? '#7051a6' : '#b8a7e5', backgrounds, light),
    '--success': readable(light ? '#187743' : '#35d07f', backgrounds, light),
    '--warning': readable(light ? '#926000' : '#ffb020', backgrounds, light),
    '--danger': readable(light ? '#be3030' : '#ff5c5c', backgrounds, light),
    '--text-body': preferences.textSize === 'large' ? '17px' : '15px',
    '--text-control': preferences.textSize === 'large' ? '16px' : '14px',
    '--text-caption': preferences.textSize === 'large' ? '14px' : '12px',
    '--text-section': preferences.textSize === 'large' ? '18px' : '16px',
    '--text-heading': preferences.textSize === 'large' ? '22px' : '20px',
    'colorScheme': light ? 'light' : 'dark',
  };
  palette.ink.forEach((color, index) => { tokens[index ? '--ink-' + (index + 1) : '--ink'] = readable(color, backgrounds, light); });
  if (options.highContrast) {
    for (const key of ['--ink', '--ink-2', '--ink-3', '--ink-4']) tokens[key] = light ? '#111111' : '#ffffff';
    tokens['--hairline'] = light ? '#555555' : '#aaaaaa';
    tokens['--hairline-2'] = tokens['--hairline']; tokens['--border-subtle'] = tokens['--hairline'];
  }
  const scale = preferences.appearance ? options.textScale : preferences.textSize === 'large' ? 'large' : 'standard';
  const size = { small: 13, standard: 15, large: 17, 'extra-large': 19 }[scale];
  Object.assign(tokens, { '--text-body': size + 'px', '--text-control': size - 1 + 'px',
    '--text-caption': Math.max(11, size - 3) + 'px', '--text-section': size + 1 + 'px', '--text-heading': size + 5 + 'px' });
  return { ...tokens, ...appearanceLayoutTokens(options) };
}
