import { useId, useMemo } from 'react';
import type { AppearanceOptions, AppearancePatch, AppearancePreferences } from '../api/appearance';
import { normalizeAppearanceOptions, resolveAppearance } from '../api/appearance';
import { SettingRow } from './SettingRow';
import { BoundedSelect } from './BoundedSelect';
import { SegmentedControl } from './SegmentedControl';
import { Switch } from './ui/Switch';
import { Tooltip } from './Tooltip';
import { Check } from 'lucide-react';
import { ResponseMarkdown } from './ResponseMarkdown';
import { SettingsDisclosure } from './SettingsDisclosure';
import './appearance-settings.css';

/** 直接使用工作台配色，跟随系统并排展示浅深两种环境。 */
function ThemePreview({ colors }: { colors: Record<string, string> }) {
  const accent = colors['--accent-solid'];
  return <svg viewBox="0 0 160 90" aria-hidden="true" focusable="false">
    <rect width="160" height="90" fill={colors['--canvas']} />
    <path d="M0 0H160V13H42V90H0Z" fill={colors['--surface-shell']} />
    <path d="M0 13H160M42 13V90" fill="none" stroke={colors['--hairline']} />
    <g fill={colors['--ink-3']} opacity=".55">
      <circle cx="7" cy="6.5" r="1.6" /><circle cx="13" cy="6.5" r="1.6" /><circle cx="19" cy="6.5" r="1.6" />
      <rect x="50" y="5" width="25" height="3" rx="1.5" />
      <rect x="8" y="37" width="24" height="3" rx="1.5" /><rect x="8" y="46" width="19" height="3" rx="1.5" />
      <rect x="8" y="55" width="22" height="3" rx="1.5" />
    </g>
    <rect x="5" y="20" width="32" height="11" rx="3" fill={accent} opacity=".2" />
    <path d="M10 25.5H28" stroke={colors['--accent']} strokeWidth="3" strokeLinecap="round" />
    <rect x="103" y="21" width="45" height="10" rx="5" fill={accent} />
    <path d="M56 39H130M56 46H112" stroke={colors['--ink-2']} strokeWidth="3" strokeLinecap="round" opacity=".72" />
    <path d="M56 53H88" stroke={colors['--accent']} strokeWidth="3" strokeLinecap="round" />
    <rect x="53" y="65" width="96" height="17" rx="5" fill={colors['--surface-input']} stroke={colors['--hairline']} />
    <path d="M59 73.5H64M61.5 71V76" stroke={colors['--ink-3']} strokeLinecap="round" />
    <circle cx="140" cy="73.5" r="5" fill={accent} />
    <path d="M140 76V71M138 73L140 71L142 73" stroke={colors['--accent-on']} strokeLinecap="round" fill="none" />
  </svg>;
}

export function AppearanceSettings({ value, onChange, followLabel = '跟随系统' }: {
  value: AppearancePreferences; onChange: (patch: AppearancePatch) => void; followLabel?: string;
}) {
  const options = normalizeAppearanceOptions(value.appearance);
  const group = useId();
  const { accentColor } = value;
  const highContrast = options.highContrast;
  const themes = useMemo(() => {
    const palette = (themeMode: 'light' | 'dark' | 'oled') =>
      resolveAppearance({ themeMode, themeColor: '', accentColor, appearance: normalizeAppearanceOptions({ highContrast }) });
    return { light: palette('light'), dark: palette('dark'), oled: palette('oled') };
  }, [accentColor, highContrast]);
  const update = (patch: Partial<AppearanceOptions>) => onChange({ appearance: patch });
  const select = <K extends keyof AppearanceOptions>(key: K, label: string, choices: Array<[AppearanceOptions[K], string]>) =>
    <BoundedSelect aria-label={label} value={String(options[key])} onChange={event => update({ [key]: event.target.value } as Partial<AppearanceOptions>)}>
      {choices.map(([id, name]) => <option key={String(id)} value={String(id)}>{name}</option>)}
    </BoundedSelect>;
  return <div className="appearance-settings">
    <div className="appearance-theme-picker" role="radiogroup" aria-label="界面模式">
      {([['system', followLabel], ['light', '浅色'], ['dark', '深色'], ['oled', 'OLED 纯黑']] as const).map(([mode, label]) =>
        <label key={mode} className="appearance-theme-option">
          <input type="radio" name={group} value={mode} checked={value.themeMode === mode}
            onChange={() => onChange({ themeMode: mode })} />
          <span className="appearance-theme-preview" aria-hidden="true">
            <ThemePreview colors={themes[mode === 'system' ? 'light' : mode]} />
            {mode === 'system' && <ThemePreview colors={themes.dark} />}
          </span>
          <span className="appearance-theme-name">{label}
            {value.themeMode === mode && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
          </span>
        </label>)}
    </div>
    <SettingsDisclosure label="显示偏好">
      <SettingRow title="强调色"><div className="appearance-colors">
        {[['#3b82f6', '幽蓝'], ['#8b5cf6', '魅紫'], ['#10b981', '极客绿'], ['#f59e0b', '活力橙'], ['#f43f5e', '玫瑰红']].map(([color, label]) =>
          <Tooltip key={color} label={label}><button type="button" aria-label={label} aria-pressed={value.accentColor.toLowerCase() === color}
            className="appearance-color" style={{ background: color }} onClick={() => onChange({ accentColor: color })}>
            {value.accentColor.toLowerCase() === color && <Check size={14} />}</button></Tooltip>)}
        <Tooltip label="自定义强调色"><input type="color" aria-label="自定义强调色" value={value.accentColor}
          onChange={event => onChange({ accentColor: event.target.value })} /></Tooltip>
      </div></SettingRow>
    </SettingsDisclosure>
    <SettingsDisclosure label="排版与字体">
      <SettingRow title="界面字号">{select('textScale', '界面字号', [['small', '小'], ['standard', '标准'], ['large', '大'], ['extra-large', '特大']])}</SettingRow>
      <SettingRow title="界面字体" description="未安装时使用系统字体">{select('uiFont', '界面字体', [['system', '系统默认'], ['inter', 'Inter'], ['pingfang', 'PingFang']])}</SettingRow>
      <SettingRow title="代码字体" description="应用于代码块；未安装时使用等宽字体">{select('codeFont', '代码字体', [['system', '系统默认'], ['jetbrains', 'JetBrains Mono'], ['fira', 'Fira Code'], ['cascadia', 'Cascadia Code']])}</SettingRow>
      <SettingRow title="代码块主题">{select('codeTheme', '代码块主题', [['github', 'GitHub Dark'], ['one-dark', 'One Dark Pro'], ['dracula', 'Dracula']])}</SettingRow>
      <SettingRow title="阅读行距">{select('lineHeight', '阅读行距', [['compact', '紧凑'], ['standard', '标准'], ['comfortable', '宽松']])}</SettingRow>
      <div className="appearance-code-preview" aria-label="代码字体与主题预览"><ResponseMarkdown text={'```typescript\nconst ghost = "AI";\n// 让需求落地\n```'} /></div>
    </SettingsDisclosure>
    <SettingsDisclosure label="布局与密度">
      <SettingRow title="界面密度"><SegmentedControl label="界面密度" value={options.density} onChange={density => update({ density })}
        options={[{ value: 'compact', label: '紧凑' }, { value: 'standard', label: '标准' }, { value: 'comfortable', label: '宽松' }]} /></SettingRow>
      <SettingRow title="组件圆角">{select('radius', '组件圆角', [['square', '直角'], ['small', '小圆角'], ['large', '大圆角']])}</SettingRow>
      <SettingRow title="滚动条">{select('scrollbars', '滚动条', [['standard', '标准'], ['thin', '纤细'], ['hidden', '隐藏']])}</SettingRow>
      <SettingRow title="毛玻璃效果" description="应用内侧栏和浮层的半透明效果"><Switch aria-label="启用毛玻璃效果" checked={options.acrylic} onCheckedChange={acrylic => update({ acrylic })} /></SettingRow>
    </SettingsDisclosure>
    <SettingsDisclosure label="动效与无障碍">
      <SettingRow title="减弱动态效果" description="减少过渡动效，同时遵循系统设置"><Switch aria-label="减弱动态效果" checked={options.reducedMotion} onCheckedChange={reducedMotion => update({ reducedMotion })} /></SettingRow>
      <SettingRow title="高对比度" description="增强文字和控件边界的对比度"><Switch aria-label="高对比度" checked={options.highContrast} onCheckedChange={highContrast => update({ highContrast })} /></SettingRow>
    </SettingsDisclosure>
  </div>;
}
