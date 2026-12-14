import type { AppearanceOptions, AppearancePatch, AppearancePreferences, ThemeMode } from '../api/appearance';
import { normalizeAppearanceOptions } from '../api/appearance';
import { SettingRow } from './SettingRow';
import { BoundedSelect } from './BoundedSelect';
import { SegmentedControl } from './SegmentedControl';
import { Switch } from './ui/Switch';
import { Tooltip } from './Tooltip';
import { Check } from 'lucide-react';
import { ResponseMarkdown } from './ResponseMarkdown';
import { SettingsDisclosure } from './SettingsDisclosure';
import './appearance-settings.css';

export function AppearanceSettings({ value, onChange, followLabel = '跟随系统' }: {
  value: AppearancePreferences; onChange: (patch: AppearancePatch) => void; followLabel?: string;
}) {
  const options = normalizeAppearanceOptions(value.appearance);
  const update = (patch: Partial<AppearanceOptions>) => onChange({ appearance: patch });
  const select = <K extends keyof AppearanceOptions>(key: K, label: string, choices: Array<[AppearanceOptions[K], string]>) =>
    <BoundedSelect aria-label={label} value={String(options[key])} onChange={event => update({ [key]: event.target.value } as Partial<AppearanceOptions>)}>
      {choices.map(([id, name]) => <option key={String(id)} value={String(id)}>{name}</option>)}
    </BoundedSelect>;
  return <div className="appearance-settings">
    <SettingsDisclosure label="显示偏好">
      <SettingRow title="界面模式"><BoundedSelect aria-label="界面模式" value={value.themeMode}
        onChange={event => onChange({ themeMode: event.target.value as ThemeMode })}>
        <option value="system">{followLabel}</option><option value="light">浅色</option><option value="dark">深色</option><option value="oled">OLED 纯黑</option>
      </BoundedSelect></SettingRow>
      <SettingRow title="强调色" description="立即应用于按钮和选中状态"><div className="appearance-colors">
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
