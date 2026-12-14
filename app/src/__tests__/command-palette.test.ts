import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const palette = fs.readFileSync(path.resolve('src/components/CommandPalette.tsx'), 'utf8');
const shortcuts = fs.readFileSync(path.resolve('src/api/shortcutSettings.ts'), 'utf8');
const app = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
const topbar = fs.readFileSync(path.resolve('src/components/TopBar.tsx'), 'utf8');
const chat = fs.readFileSync(path.resolve('src/components/Chat.tsx'), 'utf8');
const extensions = fs.readFileSync(path.resolve('src/api/paletteExtensions.ts'), 'utf8');
const css = fs.readFileSync(path.resolve('src/design.css'), 'utf8');

const checks = [
  ['全局命令面板已挂载', app.includes('<CommandPalette />')],
  ['默认支持 Ctrl+K 与 Ctrl+Shift+P', shortcuts.includes("palette: 'Ctrl+K'") && palette.includes("chord === 'Ctrl+Shift+P'")],
  ['全局命令快捷键由用户设置驱动', palette.includes('shortcutFromKeyboardEvent') && palette.includes('shortcuts.palette') && palette.includes('commands.find')],
  ['支持搜索与键盘选择', palette.includes('filtered.map') && palette.includes("event.key === 'ArrowDown'") && palette.includes("event.key === 'Enter'")],
  ['覆盖 Agent 高频入口', ['modalModels', 'modalSettings', 'modalCtx', "sideTab: 'tasks'", "reviewTab: 'changes'"].every(value => palette.includes(value))],
  ['归档命令展开统一侧栏而不切换当前会话', palette.includes('SHOW_ARCHIVED_CONVERSATIONS_EVENT') && palette.includes('查看归档对话') && !palette.includes("sideTab: 'history'")],
  ['顶栏提供可发现入口', topbar.includes('codeghost:command-palette') && topbar.includes('shortcuts.palette')],
  ['输入框响应聚焦与斜杠命令', chat.includes('codeghost:focus-composer') && chat.includes('codeghost:open-slash-commands')],
  ['统一发现命令、Agent、Skills 与 MCP 工具', palette.includes('buildPaletteExtensions') && ['斜杠命令：', 'Agent：', 'Skill：', 'MCP：'].every(value => extensions.includes(value))],
  ['扩展选择进入正常输入或会话配置流程', palette.includes('codeghost:palette-intent') && chat.includes("intent.kind === 'agent'") && chat.includes('请使用 MCP 工具')],
  ['MCP 面板条目不直接执行工具', !extensions.includes('callMcpTool(') && extensions.includes('绝不直接调用 MCP')],
  ['命令面板适配主题变量', css.includes('.command-palette') && css.includes('var(--surface-1)') && css.includes('var(--ink)')],
] as const;

for (const [name, passed] of checks) {
  assert(passed, name);
  console.log(`✓ ${name}`);
}
