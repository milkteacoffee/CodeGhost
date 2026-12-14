import { invoke } from '@tauri-apps/api/core';

export type ScriptRuntime = 'node' | 'python';
export interface ScriptRuntimeReport {
  runtime: ScriptRuntime;
  status: 'found' | 'notFound' | 'unknown';
  command: string | null;
  bundled?: boolean;
}
export interface ScriptRuntimeNotice {
  runtime: ScriptRuntime;
  text: string;
  installUrl?: string;
  label: string;
}
const TOOLS = {
  node: { label: 'Node.js', url: 'https://nodejs.org/en/download' },
  python: { label: 'Python', url: 'https://www.python.org/downloads/' },
} as const;

export function scriptRuntimeFor(path: string): ScriptRuntime | undefined {
  if (/\.pyw?$/i.test(path)) return 'python';
  if (/\.(?:js|mjs|cjs)$/i.test(path)) return 'node';
  return undefined;
}

export function scriptRuntimeNotice(runtime: ScriptRuntime, report?: ScriptRuntimeReport): ScriptRuntimeNotice {
  const tool = TOOLS[runtime];
  const valid = report?.runtime === runtime && ['found', 'notFound', 'unknown'].includes(report.status);
  const found = valid && report.status === 'found' && (runtime === 'node' ? report.command === 'node' : ['python', 'python3'].includes(report.command ?? ''));
  if (found && report.bundled === true) {
    return { runtime, label: tool.label, text: `完整便携包已内置并校验 ${tool.label}，无需另外安装。尚未运行脚本或检查项目依赖；点击“准备运行脚本”填写要求，再由你发送。` };
  }
  const text = found
    ? `已在当前命令路径找到 ${tool.label}。尚未运行脚本，也未检查版本和项目依赖。可点击“准备运行脚本”填写下一轮要求，再由你发送。`
    : valid && report.status === 'notFound'
      ? `运行这个文件需要 ${tool.label}（一个免费工具）。当前命令路径里没有找到它；可以前往官网安装。如果已经安装，请检查命令路径（PATH），重启 CodeGhost 后再试。`
      : `运行这个文件需要 ${tool.label}（一个免费工具）。这次未能确认当前命令路径中是否有它；请先检查安装和命令路径（PATH），确认缺少后再前往官网安装。`;
  return { runtime, label: tool.label, text, ...(!found ? { installUrl: tool.url } : {}) };
}

export async function checkScriptRuntime(runtime: ScriptRuntime): Promise<ScriptRuntimeNotice> {
  try { return scriptRuntimeNotice(runtime, await invoke<ScriptRuntimeReport>('detect_script_runtime', { runtime })); }
  catch { return scriptRuntimeNotice(runtime); }
}

export function projectNodeRuntimeNotice(report?: ScriptRuntimeReport): ScriptRuntimeNotice {
  const valid = report?.runtime === 'node' && ['found', 'notFound', 'unknown'].includes(report.status);
  if (valid && report.status === 'found' && report.command === 'node') {
    if (report.bundled === true) {
      return { runtime: 'node', label: 'Node.js', text: '完整便携包已内置并校验 Node.js 与 npm，无需另外安装。项目依赖仍需按授权准备，尚未验证网页运行。' };
    }
    return { runtime: 'node', label: 'Node.js', text: '已在命令路径中找到 Node.js。尚未检查项目依赖或运行方式；可以继续准备网页运行。' };
  }
  if (valid && report.status === 'notFound') {
    return { runtime: 'node', label: 'Node.js', text: '命令路径中没有找到 Node.js。如果已安装，请检查命令路径（PATH）；确认缺少后可查看官网。', installUrl: TOOLS.node.url };
  }
  return { runtime: 'node', label: 'Node.js', text: '暂时无法确认命令路径中是否有 Node.js。请先检查安装和命令路径（PATH），确认缺少后再查看官网。', installUrl: TOOLS.node.url };
}

export async function checkProjectNodeRuntime(): Promise<ScriptRuntimeNotice> {
  try { return projectNodeRuntimeNotice(await invoke<ScriptRuntimeReport>('detect_script_runtime', { runtime: 'node' })); }
  catch { return projectNodeRuntimeNotice(); }
}
