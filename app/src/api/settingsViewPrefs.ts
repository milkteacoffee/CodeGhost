import { persistentStorage } from './persistentKv';

// 只决定设置页如何展示，不启停任何执行能力，也不迁移旧配置。
export const SETTINGS_ADVANCED_KEY = 'codeghost.settings.advanced.v1';
export type SettingsTab = 'security' | 'capabilities' | 'models' | 'general' | 'appearance' | 'agent' | 'skills' | 'developer' | 'language' | 'generation' | 'mcp' | 'search' | 'shortcuts' | 'diagnostics' | 'feedback' | 'usage' | 'about' | 'projects' | 'persona' | 'companion' | 'sync';
const BASIC_TABS: readonly SettingsTab[] = ['sync', 'persona', 'companion', 'agent', 'skills', 'appearance', 'developer', 'models', 'general', 'usage', 'diagnostics', 'feedback', 'about', 'search', 'projects'];

export function getSettingsAdvanced(): boolean {
  return persistentStorage.getItem(SETTINGS_ADVANCED_KEY) === 'true';
}

export function setSettingsAdvanced(enabled: boolean): void {
  persistentStorage.setItem(SETTINGS_ADVANCED_KEY, String(enabled));
}

export function visibleSettingsTab(tab: SettingsTab, advanced: boolean): SettingsTab {
  if (tab === 'mcp') return 'skills';
  return advanced || BASIC_TABS.includes(tab) || tab === 'security' || tab === 'capabilities' ? tab : 'general';
}

/** 旧 MCP 跳转只作为兼容别名，界面统一落到技能仓库。 */
export function settingsContentTab(tab: SettingsTab): SettingsTab {
  return tab === 'mcp' ? 'skills' : tab === 'developer' ? 'language' : tab === 'generation' ? 'models' : tab;
}
