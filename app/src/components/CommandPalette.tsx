import { readToolPins } from '../api/localToolPins';
import { getSettingsAdvanced } from '../api/settingsViewPrefs';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppDispatch, useAppState, useToast } from '../store/store';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { shortcutFromKeyboardEvent, useShortcutSettings } from '../api/shortcutSettings';
import { getAgentSettings } from '../api/agentSettings';
import { listProjectSkills } from '../api/instructions';
import { listMcpTools } from '../api/mcp';
import { loadProjectAgentConfig, mergeSafeProjectConfig } from '../api/projectConfig';
import { buildPaletteExtensions, type PaletteExtension } from '../api/paletteExtensions';
import { useDialogFocus } from './useDialogFocus';
import { SHOW_ARCHIVED_CONVERSATIONS_EVENT } from '../api/sessionGroups';

const GitWorkspace = lazy(() => import('./Review').then(module => ({ default: module.Review })));

interface CommandItem { id: string; label: string; description: string; icon: string; keywords: string; shortcut?: string; run: () => void }

export function CommandPalette() {
  const state = useAppState(['sidebarCollapsed', 'themeMode', 'workspacePath']); const dispatch = useAppDispatch(); const toast = useToast();
  const shortcuts = useShortcutSettings();
  const inputRef = useRef<HTMLInputElement | null>(null); const extensionRequest = useRef(0); const [open, setOpen] = useState(false); const [query, setQuery] = useState(''); const [selected, setSelected] = useState(0); const [extensions, setExtensions] = useState<PaletteExtension[]>([]); const [loadingExtensions, setLoadingExtensions] = useState(false);
  const dialogRef = useDialogFocus<HTMLElement>(open, () => setOpen(false));
  const listRef = useRef<HTMLDivElement>(null);
  const [gitOpen, setGitOpen] = useState<boolean>();
  const gitDialog = useDialogFocus<HTMLElement>(gitOpen === true, () => setGitOpen(false));
  const commands: CommandItem[] = [
    { id: 'local-tool-library', label: '我的本地小工具', description: '固定版本 → 新批次预检/运行 → 成果与历史（无需模型）', icon: 'i-folder', keywords: 'library csv tool 本地 工具库 使用 复用 运行 历史', run: () => window.dispatchEvent(new Event('codeghost:local-tool-library')) },
    { id: 'local-tool', label: '制作本地小工具', description: 'CSV 样本与期望 → 规则 → 独立校验 → 首版本', icon: 'i-bulb', keywords: 'csv tool local 工具 样本 规则 制作', run: () => window.dispatchEvent(new Event('codeghost:local-tool-maker')) },
    { id: 'new', label: '新建开发会话', description: '居中输入，先选择保存位置和模型，可使用默认目录', icon: 'i-plus', keywords: 'new session task 新建 会话', shortcut: shortcuts.new, run: () => dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }) },
    { id: 'new-project', label: '新建项目对话', description: '选择已有项目和模型，不沿用默认目录', icon: 'i-folder', keywords: 'project workspace 项目 工作空间', run: () => dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'project' } }) },
    { id: 'focus', label: '聚焦任务输入框', description: '回到当前会话并开始输入', icon: 'i-edit', keywords: 'focus prompt composer 输入', shortcut: shortcuts.focus, run: () => window.dispatchEvent(new Event('codeghost:focus-composer')) },
    { id: 'slash', label: '打开斜杠命令', description: '搜索并插入可复用工作流', icon: 'i-slash', keywords: 'slash workflow command 命令 工作流', run: () => window.dispatchEvent(new Event('codeghost:open-slash-commands')) },
    { id: 'models', label: '打开设置 → 模型', description: '配置供应商、模型与请求参数', icon: 'i-neuron', keywords: 'model provider 模型 供应商', shortcut: shortcuts.models, run: () => dispatch({ type: 'SET', payload: { modalModels: true } }) },
    { id: 'settings', label: '打开设置', description: '管理 Agent、Skills、MCP 与外观', icon: 'i-gear', keywords: 'settings agent skill mcp 设置', shortcut: shortcuts.settings, run: () => dispatch({ type: 'SET', payload: { modalSettings: true } }) },
    { id: 'context', label: '设置上下文上限', description: '调整当前模型的上下文容量', icon: 'i-bulb', keywords: 'context token 上下文', shortcut: shortcuts.context, run: () => dispatch({ type: 'SET', payload: { modalCtx: true } }) },
    { id: 'tasks', label: '打开自动化工作台', description: '管理定时任务与运行结果', icon: 'i-clock', keywords: 'automation schedule tasks 自动化 定时 任务', shortcut: shortcuts.tasks, run: () => dispatch({ type: 'SET', payload: { sideTab: 'tasks' } }) },
    { id: 'history', label: '查看归档对话', description: '展开归档分组，保留当前对话与草稿', icon: 'i-search', keywords: 'history archived 历史 归档', shortcut: shortcuts.history, run: () => {
      dispatch({ type: 'SET', payload: { sideTab: 'sessions', sidebarCollapsed: false } });
      window.dispatchEvent(new Event(SHOW_ARCHIVED_CONVERSATIONS_EVENT));
    } },
    { id: 'changes', label: 'Git 暂存与提交历史', description: '查看项目差异、暂存、提交和推送', icon: 'i-branch',
      keywords: 'git diff commit push 暂存 提交 推送', shortcut: shortcuts.changes, run: () => {
        dispatch({ type: 'SET', payload: { reviewTab: 'git' } });
        setGitOpen(true);
      } },
    { id: 'sidebar', label: state.sidebarCollapsed ? '展开会话侧栏' : '收起会话侧栏', description: '切换左侧会话与任务列表，收起后对话区获得完整宽度', icon: 'i-panel-left', keywords: 'sidebar collapse 侧栏 边栏 收起 隐藏 展开', run: () => dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'left' } }) },
    { id: 'theme', label: state.themeMode === 'dark' ? '切换到浅色主题' : '切换到深色主题', description: '快速切换应用明暗外观', icon: 'i-gear', keywords: 'theme dark light 主题 深色 浅色', run: () => dispatch({ type: 'SET', payload: { themeMode: state.themeMode === 'dark' ? 'light' : 'dark' } }) },
  ];
  const extensionCommands: CommandItem[] = extensions.map(item => ({ ...item, run: () => window.dispatchEvent(new CustomEvent('codeghost:palette-intent', { detail: item.intent })) }));
  const pins = useMemo(() => open ? readToolPins() : [], [open]);
  const shortcutsForTools: CommandItem[] = pins.map(pin => ({
    id: 'tool-pin-' + pin.id, label: pin.name, description: '已固定 · v' + pin.version + ' · 选择新输入并预检',
    icon: 'i-folder', keywords: '工具 固定 csv',
    run: () => window.dispatchEvent(new CustomEvent('codeghost:local-tool-library', { detail: { pinnedId: pin.id } })),
  }));
  const allCommands = [...shortcutsForTools, ...commands, ...extensionCommands].filter(item => getSettingsAdvanced() || !['local-tool-library', 'local-tool'].includes(item.id));
  const term = query.trim().toLowerCase();
  const filtered = term ? allCommands.filter(item => `${item.label} ${item.description} ${item.keywords}`.toLowerCase().includes(term)) : allCommands;
  const refreshExtensions = async () => {
    const request = ++extensionRequest.current;
    setLoadingExtensions(true);
    const base = getAgentSettings();
    const project = state.workspacePath ? await loadProjectAgentConfig(state.workspacePath).catch(() => null) : null;
    const settings = mergeSafeProjectConfig(base, project);
    const [skills, tools] = await Promise.all([
      state.workspacePath && settings.skillsEnabled && settings.autoDiscoverSkills ? listProjectSkills(state.workspacePath).catch(() => []) : Promise.resolve([]),
      listMcpTools().catch(() => []),
    ]);
    if (request !== extensionRequest.current) return;
    setExtensions(buildPaletteExtensions(settings, skills, tools));
    setLoadingExtensions(false);
  };
  const show = () => { setOpen(true); setQuery(''); setSelected(0); void refreshExtensions(); setTimeout(() => inputRef.current?.focus(), 0); };
  const execute = (item?: CommandItem) => { if (!item) return; setOpen(false); item.run(); if (item.id === 'new') toast('已准备新的开发会话'); };
  useEffect(() => { if (gitOpen) return; const onCommand = () => show(); const onKey = (event: KeyboardEvent) => { if (event.repeat) return; const chord = shortcutFromKeyboardEvent(event); if (!chord) return; if (chord === shortcuts.palette || chord === 'Ctrl+Shift+P') { event.preventDefault(); open ? setOpen(false) : show(); return; } const command = commands.find(item => item.shortcut === chord && item.id !== 'theme'); if (command) { event.preventDefault(); execute(command); } }; window.addEventListener('codeghost:command-palette', onCommand); window.addEventListener('keydown', onKey); return () => { window.removeEventListener('codeghost:command-palette', onCommand); window.removeEventListener('keydown', onKey); }; }, [gitOpen, open, state.themeMode, state.workspacePath, shortcuts]);
  useEffect(() => { if (!open) return; const refresh = () => { void refreshExtensions(); }; window.addEventListener('codeghost:agent-settings', refresh); window.addEventListener('codeghost:workspace-ready', refresh); return () => { window.removeEventListener('codeghost:agent-settings', refresh); window.removeEventListener('codeghost:workspace-ready', refresh); }; }, [open, state.workspacePath]);
  useEffect(() => setSelected(0), [query]);
  useEffect(() => setSelected(value => Math.min(value, Math.max(0, filtered.length - 1))), [filtered.length]);
  useLayoutEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLButtonElement>('.command-item.active')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [open, selected, filtered]);
  return <>{gitOpen === undefined ? null : <div className="command-palette-mask git-workspace-mask" hidden={!gitOpen}
    onMouseDown={event => { if (event.target === event.currentTarget) setGitOpen(false); }}>
    <section ref={gitDialog} role="dialog" aria-modal="true" tabIndex={-1} className="git-workspace-dialog" aria-label="Git 暂存与提交历史">
      <button type="button" className="icon-btn git-workspace-close" aria-label="关闭 Git 窗口" onClick={() => setGitOpen(false)}><I name="i-x" /></button>
      <div className="right-review-view">
        <Suspense fallback={<span role="status">正在读取 Git 状态…</span>}><GitWorkspace active={gitOpen} /></Suspense>
        <div id="review-file-dock" className="review-file-dock" />
      </div>
    </section>
  </div>}
  {open && <div className="command-palette-mask" onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false); }}><section ref={dialogRef} className="command-palette" role="dialog" aria-modal="true" aria-label="命令面板" tabIndex={-1}>
    <div className="command-search"><I name="i-search" size={16} /><input ref={inputRef} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索操作或设置…" aria-label="搜索命令"
      role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="command-options"
      aria-activedescendant={filtered[selected] ? 'command-option-' + selected : undefined}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          event.stopPropagation();
          return;
        }
        if (event.key === 'ArrowDown') { event.preventDefault(); setSelected(value => Math.max(0, Math.min(filtered.length - 1, value + 1))); } if (event.key === 'ArrowUp') { event.preventDefault(); setSelected(value => Math.max(0, value - 1)); } if (event.key === 'Enter') { event.preventDefault(); execute(filtered[selected]); } if (event.key === 'Escape') setOpen(false); }} /><kbd>Esc</kbd></div>
    <div ref={listRef} id="command-options" className="command-list" role="listbox" aria-busy={loadingExtensions}>{filtered.map((item, index) => <Tooltip key={item.id} label={item.label} description={item.description} shortcut={item.shortcut} placement="right" delay={650}><button className={`command-item ${selected === index ? 'active' : ''}`} role="option" id={'command-option-' + index} tabIndex={-1} aria-selected={selected === index} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelected(index)} onClick={() => execute(item)}><span className="command-icon"><I name={item.icon} size={15} /></span><span><strong>{item.label}</strong><small>{item.description}</small></span>{item.shortcut && <kbd>{item.shortcut}</kbd>}</button></Tooltip>)}{!filtered.length && <div className="command-empty">{loadingExtensions ? '正在读取项目文件夹扩展…' : '没有匹配的命令'}</div>}</div>
    <footer className="command-footer"><span>↑↓ 选择</span><span>Enter 执行</span><span>{shortcuts.palette || 'Ctrl+Shift+P'} 打开</span></footer>
  </section></div>}</>;
}
