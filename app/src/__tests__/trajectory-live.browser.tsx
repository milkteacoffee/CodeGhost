import './interaction-performance.browser';
import { createRoot } from 'react-dom/client';
import { TurnProcess } from '../ideWorkbench/TurnProcess';
import { AIMessage, AssistantConclusion } from '../components/MessageList';
import { TurnStatus } from '../components/TurnStatus';
import { createActivityStore, type ActivityPhase } from '../api/agentActivity';
import type { Message } from '../data/types';
import type { Turn } from '../ideWorkbench/protocol';

const longPath = 'src/modules/context/recovery/very-long-workspace-name/'.repeat(5) + '恢复测试.java';
const store = createActivityStore();
const workspace = 'D:/fixture/interaction-project';
const key = 'timeline-fixture';
let handle: ReturnType<typeof store.begin>;
let revision = 0;
let thinking = '';
let response = '';
let probeVisible = false;
let tools: Array<{ name: string; arguments: Record<string, unknown> }> = [];
const markdown = '# 完整结论\n\n结论保持展开。\n\n```java\nclass Result { boolean checked = true; }\n```\n\n| 项目 | 结果 |\n| --- | --- |\n| 回执 | 已返回，未独立验证 |';
const base: Message[] = Array.from({ length: 18 }, (_, index) => [
  { t: 'user', id: `trajectory-user-${index}`, text: `较早任务 ${index}` },
  { t: 'activity', id: `trajectory-history-${index}`, activity: { runId: index + 1, workspacePath: workspace,
    startedAt: 0, updatedAt: 0, timingKnown: false, ended: true, phase: 'done', detail: '历史记录已结束',
    completedTools: 0, failedTools: 0, blockedTools: 0, omittedEntries: 0, entries: [] } },
  { t: 'agent', id: `trajectory-result-${index}`, text: `## 较早结果 ${index}\n\n` + '这是历史阅读位置测试，保留完整结果。\n\n'.repeat(3) },
] as Message[]).flat();
let probe: ReturnType<typeof createRoot> | undefined;
function current() { return store.get(key)!; }
function showProbe() {
  const host = document.getElementById('trajectory-ide-probe');
  if (!probeVisible) { if (host) host.hidden = true; return; }
  let target = host;
  if (!target) {
    target = document.createElement('aside'); target.id = 'trajectory-ide-probe'; target.setAttribute('aria-label', 'IDE时间线探针');
    target.style.cssText = 'position:fixed;right:16px;top:160px;width:400px;max-height:calc(100vh - 180px);overflow:auto;padding:12px;background:var(--canvas);border:1px solid var(--line);z-index:50;container-type:inline-size;container-name:workbench;';
    document.getElementById('app')!.append(target); probe = createRoot(target);
  }
  target.hidden = false;
  const trace = current();
  const phase: Turn['phase'] = trace.ended ? trace.phase === 'stopped' ? 'stopped' : trace.phase === 'error' ? 'error' : trace.phase === 'attention' ? 'attention' : 'done'
    : trace.phase === 'stopping' ? 'stopping' : trace.phase === 'waiting' ? 'approval' : trace.phase === 'responding' ? 'responding'
      : trace.entries.some(entry => entry.kind === 'tool' && entry.status === 'running') ? 'tool' : 'thinking';
  const turn: Turn = { id: trace.runId, identity: `probe:${trace.runId}:${trace.startedAt}`, startedAt: trace.startedAt,
    finishedAt: trace.finishedAt, phase, workspacePath: workspace, text: '合成IDE请求', attachments: [], reply: response,
    thinking, tools: trace.entries.filter(entry => entry.kind === 'tool').map(entry => ({ id: String(entry.id), name: entry.tool!,
      preview: entry.file ?? '', summary: entry.summary ?? '', success: entry.status === 'completed' ? true : entry.status === 'failed' ? false : undefined,
      startedAt: entry.startedAt, finishedAt: entry.finishedAt, commandEvidence: entry.commandEvidence })) };
  probe!.render(<AIMessage live={!trace.ended} tail={<TurnStatus activity={trace} result={trace.ended ? { t: 'agent', text: response } : undefined} />}>
    <TurnProcess turn={turn} running={!trace.ended} />{response && <AssistantConclusion text={response} live={!trace.ended} />}
  </AIMessage>);
}
function publish() {
  const trace = current();
  const messages: Message[] = [...base, { t: 'user', id: 'trajectory-user', text: '检查执行过程和切回会话' },
    { t: 'activity', id: `trajectory-active-${trace.runId}`, activity: trace }];
  if (trace.ended) messages.push({ t: trace.phase === 'error' ? 'error' : 'agent', id: `trajectory-conclusion-${trace.runId}`,
    text: response || markdown, ...(trace.phase === 'attention' ? { partialResponse: true } : {}) });
  window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: {
    status: trace.ended ? trace.phase === 'error' ? 'err' : 'done' : 'run', messages,
    streamText: trace.ended ? '' : response, streamThinking: trace.ended ? '' : thinking,
    badge: trace.ended ? ['done', '执行结束'] : ['run', '执行中'],
  } } });
  const indicator = document.getElementById('timeline-fixture-state');
  if (indicator) indicator.textContent = `phase=${trace.phase} · run=${trace.runId} · ${trace.ended ? '已结束' : '运行中'} · 合成回执不代表任务通过`;
  showProbe();
}
function begin() {
  thinking = ''; response = ''; tools = []; revision = 0;
  handle = store.begin(key, workspace); publish();
}
function addTool(name = 'read_file') {
  const item = { name, arguments: name === 'exec_command' ? { command: 'javac --version', cwd: workspace } : { path: longPath } };
  tools.push(item); handle.toolStarted(item); publish();
}
function finishTool(success = true) {
  const active = tools.shift();
  if (active) {
    handle.toolFinished(active, { success, error: success ? undefined : '合成工具失败' });
    if (!current().ended && current().phase !== 'stopping') handle.publish({ phase: 'thinking', detail: success ? '工具执行结束，准备下一步' : '操作未成功，模型正在处理结果' });
  }
  publish();
}
function phase(value: ActivityPhase) {
  if (current().ended) begin();
  handle.publish({ phase: value, detail: value === 'waiting' ? '等待你的确认' : value === 'stopping' ? '正在停止任务' : value === 'responding' ? '模型正在回复' : '正在等待模型响应' }); publish();
}
function patch(ended = false) {
  if (ended) { response = markdown; handle.finish('done', '执行记录已结束'); }
  else {
    if (current().ended) begin();
    thinking += `${++revision === 1 ? '' : '\n\n'}最新思考段落 ${revision}：保留完整的长摘要，页面只做两行视觉裁切。`;
    handle.publish({ phase: 'thinking', detail: '正在等待模型响应' });
  }
  publish();
}
function end(value: 'done' | 'error' | 'stopped' | 'attention') {
  response ||= markdown; handle.finish(value, value === 'stopped' ? '本轮已停止' : value === 'error' ? '合成失败' : '本轮执行结束'); publish();
}
declare global { interface Window { __trajectory: {
  patch: typeof patch; switchSession: (id: string) => void; page: (hidden: boolean) => void; probe: (ended?: boolean) => void;
} } }
window.__trajectory = { patch,
  switchSession: id => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: id } }),
  page: hidden => window.__interaction.dispatch({ type: 'SET', payload: { sideTab: hidden ? 'tasks' : 'sessions' } }),
  probe: ended => { probeVisible = true; if (ended && !current().ended) end('done'); showProbe(); },
};
function mountControls() {
  const bar = document.createElement('section'); bar.id = 'timeline-fixture-controls'; bar.setAttribute('aria-label', '时间线夹具控制');
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:100;padding:7px 10px;background:var(--canvas,#14171c);color:var(--ink,#ddd);border-bottom:1px solid var(--line,#555);font:12px/1.5 sans-serif;display:flex;flex-wrap:wrap;gap:5px;';
  const button = (label: string, action: () => void) => { const element = document.createElement('button'); element.type = 'button'; element.textContent = label;
    element.style.cssText = 'border:1px solid #667085;padding:3px 7px;border-radius:4px;background:transparent;color:inherit;'; element.onclick = action; bar.append(element); };
  button('真实 begin()', begin); button('流式思考 +1', () => patch());
  button('流式正文 +1', () => { response += `\n\n正在生成完整正文 ${++revision}。`; phase('responding'); });
  button('工具开始', () => addTool()); button('工具结束', () => finishTool());
  button('多工具并行', () => { addTool(); addTool('exec_command'); }); button('工具失败', () => finishTool(false));
  button('结束未验证', () => end('done')); button('失败结束', () => end('error'));
  button('请求停止', () => phase('stopping')); button('确认停止', () => end('stopped'));
  button('迟到回执', () => { const late = tools.shift(); if (late) handle.toolFinished(late, { success: true });
    handle.publish({ phase: 'thinking', detail: '迟到事件不得恢复已停止任务' }); publish(); }); button('待核对结束', () => end('attention'));
  const select = document.createElement('select'); select.setAttribute('aria-label', '执行阶段');
  for (const value of ['thinking', 'reading', 'coding', 'running', 'verifying', 'responding', 'waiting', 'stopping'] as ActivityPhase[]) {
    const option = document.createElement('option'); option.value = value; option.textContent = value; select.append(option);
  }
  select.onchange = () => phase(select.value as ActivityPhase); bar.append(select);
  button('切到会话 B', () => window.__trajectory.switchSession('interaction-session-1'));
  button('返回会话 A', () => window.__trajectory.switchSession('interaction-session-0'));
  button('离开对话页', () => window.__trajectory.page(true)); button('返回对话页', () => window.__trajectory.page(false));
  button('新建对照窗口', () => window.open(location.href, '_blank', 'noopener'));
  for (const theme of ['dark', 'light'] as const) button(theme === 'dark' ? '深色主题' : '浅色主题', () => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme } }));
  button('显示 IDE 探针', () => { probeVisible = true; showProbe(); }); button('隐藏 IDE 探针', () => { probeVisible = false; showProbe(); });
  const status = document.createElement('span'); status.id = 'timeline-fixture-state'; bar.append(status);
  document.body.append(bar);
  const style = document.createElement('style'); style.textContent = '#root{padding-top:112px;box-sizing:border-box;height:100vh}#timeline-fixture-controls button:focus-visible,#timeline-fixture-controls select:focus-visible{outline:2px solid #54a8ef;outline-offset:2px}'; document.head.append(style);
  begin();
}
function ready() {
  if (!window.__interaction || !document.getElementById('app')) { requestAnimationFrame(ready); return; }
  mountControls();
}
requestAnimationFrame(ready);
