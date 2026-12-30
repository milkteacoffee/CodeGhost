import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity, Blocks, BrainCircuit, ChartNoAxesCombined, Cpu, FileCode2, Folder, Ghost, Globe, Info,
  Keyboard, MessageSquare, MonitorCog, Palette, RefreshCw, Settings2, ShieldCheck, SquareTerminal, UserRound,
  type LucideIcon,
} from 'lucide-react';
import type { SettingsTab } from '../api/settingsViewPrefs';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import './settings-shell.css';

export const SETTINGS_SECTIONS = [
  { id: 'security', title: '安全与权限', description: '设置文件、命令和参考目录的默认访问范围。', icon: ShieldCheck, advanced: false },
  { id: 'capabilities', title: '能力设置', description: '开启或关闭电脑控制，查看系统支持。', icon: MonitorCog, advanced: false },
  { id: 'general', title: '常规', description: '自动验证、提醒与本机偏好。', icon: Settings2, advanced: false },
  { id: 'sync', title: '数据同步', description: '本机 Agent 画像与配置导入导出。', icon: RefreshCw, advanced: false },
  { id: 'appearance', title: '外观', description: '选择主题、强调色与界面字号。', icon: Palette, advanced: false },
  { id: 'persona', title: '个性化', description: '身份、称呼、语言、语气与输出风格。', icon: UserRound, advanced: false },
  { id: 'companion', title: '编码精灵', description: '精灵开关、名字、称呼与互动频率。', icon: Ghost, advanced: false },
  { id: 'models', title: '模型', description: '连接模型、管理供应商，按需选择适合的能力。', icon: Cpu, advanced: false },
  { id: 'usage', title: '用量', description: '查看任务花费与预算，费用估算不替代供应商账单。', icon: ChartNoAxesCombined, advanced: false },
  { id: 'projects', title: '项目管理', description: '查找本机项目、会话与最近活动，不改变磁盘文件。', icon: Folder, advanced: false },
  { id: 'skills', title: '技能与连接器', description: '查看技能说明、管理启用状态与 MCP 连接配置。', icon: Blocks, advanced: false },
  { id: 'agent', title: '行为与记忆', description: '管理长期规则、项目事实、执行偏好与自动化。', icon: BrainCircuit, advanced: false },
  { id: 'search', title: '联网搜索', description: '默认使用官方搜索，也可高级配置自己的供应商。', icon: Globe, advanced: false },
  { id: 'diagnostics', title: '帮助与诊断', description: '检查本机环境与连接问题，按需导出排查报告。', icon: Activity, advanced: false },
  { id: 'feedback', title: '意见反馈', description: '报告功能问题或分享新想法，可附上图片和视频。', icon: MessageSquare, advanced: false },
  { id: 'about', title: '关于', description: '版本信息与更新记录。', icon: Info, advanced: false },
  { id: 'developer', title: '开发者设置', description: '按需管理代码智能和快捷键。', icon: SquareTerminal, advanced: false },
  { id: 'language', title: '代码智能', description: '管理项目索引、检索策略与语言服务器。', icon: FileCode2, advanced: true },
  { id: 'shortcuts', title: '快捷键', description: '为常用操作设置顺手的按键组合。', icon: Keyboard, advanced: true },
] as const satisfies readonly {
  id: SettingsTab; title: string; description: string; icon: LucideIcon; advanced: boolean;
}[];

export const SETTINGS_NAV_GROUPS = [
  { label: '基础设置', ids: ['general', 'appearance', 'models', 'sync'] },
  { label: 'Agent 能力', ids: ['persona', 'companion', 'capabilities', 'security', 'skills', 'agent', 'search', 'developer'] },
  { label: '数据与统计', ids: ['projects', 'usage'] },
  { label: '帮助', ids: ['diagnostics', 'feedback', 'about'] },
] as const;

const SEARCH_TERMS: Partial<Record<SettingsTab, string>> = {
  security: '权限 本机 目录 文件 命令 读取 安全',
  capabilities: '电脑控制 自动化 截屏 鼠标 键盘 窗口 系统',
  general: '自动验证 输出风格 内存 预算 浏览器 文件夹 保存位置 通知 提醒',
  appearance: '主题 深色 浅色 自定义 背景 字号 颜色',
  persona: '语气 风格 人设 自定义 提示词 方言 陪伴 闲聊 模型',
  companion: '精灵 名字 称呼 互动 频率 开关',
  models: 'API Key URL 地址 供应商 密钥 协议 推理 连接',
  skills: 'Skills SKILL.md MCP 服务器 自定义 连接器 审计 工具 目录',
  agent: '历史 检索 项目事实 长期规则 记忆 缓存 代码规范 常用方法 阿里编码规范 Hooks 命令',
  developer: '代码智能 LSP 快捷键 键盘',
  projects: '项目 目录 路径 设备 会话 最近 活动',
};

export function settingsNavigationTab(tab: SettingsTab): SettingsTab {
  return tab === 'mcp' ? 'skills' : ['language', 'shortcuts'].includes(tab) ? 'developer' : tab === 'generation' ? 'models' : tab;
}

export function filterSettingsNavigation(query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return SETTINGS_NAV_GROUPS.map(group => ({ ...group, ids: group.ids.filter(id => {
    const section = SETTINGS_SECTIONS.find(item => item.id === id)!;
    return `${section.title} ${section.description} ${section.id} ${SEARCH_TERMS[id] ?? ''}`.toLocaleLowerCase().includes(needle);
  }) })).filter(group => group.ids.length > 0);
}

export function SettingsNavigation({ selected, onSelect, onBack }: {
  selected: SettingsTab; onSelect: (tab: SettingsTab) => void; onBack?: () => void;
}) {
  const navigationRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const groups = filterSettingsNavigation(query);
  const currentTab = settingsNavigationTab(selected);
  const visibleTabs: readonly SettingsTab[] = groups.flatMap(group => [...group.ids]);
  const focusedTab = visibleTabs.includes(currentTab) ? currentTab : visibleTabs[0];
  useEffect(() => {
    navigationRef.current?.querySelector<HTMLButtonElement>('#settings-tab-' + currentTab)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [currentTab]);
  const moveSelection = (event: KeyboardEvent<HTMLDivElement>) => {
    const tabs = visibleTabs;
    if (!tabs.length) return;
    const current = tabs.indexOf(focusedTab);
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (current + 1) % tabs.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (current + tabs.length - 1) % tabs.length;
    else return;
    event.preventDefault(); onSelect(tabs[next]);
    navigationRef.current?.querySelector<HTMLButtonElement>('#settings-tab-' + tabs[next])?.focus();
  };
  return <aside className="settings-sidebar" aria-label="设置导航">
    {onBack && <button type="button" className="settings-back" onClick={onBack}><I name="i-arrow-left" size={16} />返回工作区</button>}
    <label className="settings-navigation-search"><I name="i-search" size={15} /><span className="sr-only">搜索设置</span>
      <input data-dialog-initial type="search" aria-label="搜索设置" placeholder="搜索设置" value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    <div ref={navigationRef} className="settings-tabs" role="tablist" aria-label="设置分类"
      aria-orientation="vertical" onKeyDown={moveSelection}>
      {groups.map(group => <div className="settings-nav-group" key={group.label} role="presentation">
        <div className="settings-nav-label" role="presentation">{group.label}</div>
        {group.ids.map(id => {
          const section = SETTINGS_SECTIONS.find(item => item.id === id)!;
          const Glyph = section.icon;
          return <Tooltip key={id} label={section.title} description={section.description} placement="right">
            <button type="button" role="tab" id={'settings-tab-' + id} aria-controls="settings-panel"
              aria-selected={currentTab === id} tabIndex={focusedTab === id ? 0 : -1}
              className={currentTab === id ? 'active' : ''} data-section={id} onClick={() => onSelect(id)}>
              <span className="settings-nav-icon" aria-hidden="true"><Glyph size={16} strokeWidth={1.65} /></span><span>{section.title}</span>
            </button>
          </Tooltip>;
        })}
      </div>)}
      {!groups.length && <p className="settings-navigation-empty">没有匹配的设置</p>}
    </div>
  </aside>;
}
