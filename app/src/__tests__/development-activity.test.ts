import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { activityToolLabel, createActivityStore, MAX_ACTIVITY_ENTRIES, type ActivityEntry, type RunActivity } from '../api/agentActivity';
import * as toolBatches from '../lib/toolBatches';
import * as thinkingContent from '../lib/thinkingContent';
import * as runProgress from '../api/runProgress';
import { restoreActivity } from '../api/activityPersistence';
import { recoverInterruptedSession } from '../api/sessionRecovery';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import { parseSessionMarkdown, sessionToMarkdown } from '../api/sessionExport';
import type { Session } from '../data/types';

let time = 1000;
const store = createActivityStore(() => time);
let saves = 0;
const run = store.begin('work:trace', 'D:/fixture', () => saves++);
const read = { name: 'read_file', arguments: { path: 'src/a.ts' } };
time = 2000;
run.toolStarted(read);
let trace = store.get('work:trace')!;
assert.equal(trace.entries.at(-1)?.status, 'running');
assert.equal(trace.entries.at(-1)?.file, 'src/a.ts');
assert.equal(trace.entries[0].finishedAt, 2000, '等待模型与读取操作分别计时');
time = 2345;
run.toolFinished(read, { success: true, result: 'private source' });
assert.equal(store.get('work:trace')!.entries.at(-1)!.finishedAt! - store.get('work:trace')!.entries.at(-1)!.startedAt, 345);
assert.equal(store.get('work:trace')!.completedTools, 1);
run.toolFinished(read, { success: true });
assert.equal(store.get('work:trace')!.completedTools, 1, '重复结果不重复计数');
run.publish({ phase: 'thinking', detail: '模型返回公开思考摘要' });
const before = saves;
for (let i = 0; i < 1000; i++) run.publish({ phase: 'thinking', detail: '模型返回公开思考摘要' });
assert.equal(saves, before, '逐 token 不写时间线/持久化');

time = 3000;
const verify = { name: 'exec_command', arguments: { cmd: 'node', args: ['--test', '--token=private'] } };
run.toolStarted(verify, true);
time = 4500;
run.toolFinished(verify, { success: true, result: { success: false, exit_code: 1 } });
trace = store.get('work:trace')!;
assert.equal(trace.entries.at(-1)?.status, 'failed', '外层调用成功不能掩盖测试命令失败');
assert.equal(trace.entries.at(-1)?.exitCode, 1);
assert.equal(trace.failedTools, 1);
const rejected = { name: 'delete_file', arguments: { path: 'private.ts' } };
run.toolFinished(rejected, { success: false });
assert.equal(store.get('work:trace')!.entries.at(-1)?.status, 'blocked', '没有开始事件的拒绝不能冒充已执行');
assert.equal(store.get('work:trace')!.blockedTools, 1);
run.hookFinished('before_write', false, 2);
assert.equal(store.get('work:trace')!.entries.at(-1)?.kind, 'hook');
assert.ok(!JSON.stringify(store.get('work:trace')).includes('--token='));
assert.ok(!JSON.stringify(store.get('work:trace')).includes('private source'));

time = 5000;
run.toolStarted(read);
run.publish({ phase: 'stopping', detail: '请求停止' });
time = 5200;
run.toolFinished(read, { success: true });
assert.equal(store.get('work:trace')!.phase, 'stopping', '停止后仍记录真实结果但不恢复运行阶段');
run.finish('stopped', '已停止');
trace = store.get('work:trace')!;
assert.equal(trace.finishedAt, 5200);
assert.ok(trace.entries.every(entry => entry.status !== 'running'));
run.toolStarted(verify);
run.toolFinished(verify, { success: true });
assert.strictEqual(store.get('work:trace'), trace, '迟到工具不能改写终态');

const session: Session = { id: 'trace', title: '过程迁移', model: 'fixture', time: '12:00', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], messages: [{ t: 'user', text: '修复' }, { t: 'activity', activity: trace }, { t: 'error', text: '错误示例' }] };
const restored = parsePortableSession(sessionToPortableJson(session));
assert.equal(restored.messages[1].activity?.failedTools, 1);
assert.equal(restored.messages[1].activity?.entries.find(entry => entry.exitCode === 1)?.status, 'failed');
assert.equal(restored.messages[2].t, 'error', '异常轮次也能完整迁移');
const markdown = sessionToMarkdown(session);
assert.ok(markdown.includes('## 开发过程'));
assert.ok(parseSessionMarkdown(markdown).messages.some(message => message.text?.includes('【导入的开发过程】')), '过程不会串入用户输入');

time = 6000;
const interrupted = store.begin('work:crash', 'D:/crash');
interrupted.toolStarted(verify, true);
const beforeCrash = store.get('work:crash')!;
const recovered = recoverInterruptedSession({ ...session, status: 'run', messages: [{ t: 'activity', activity: beforeCrash }] });
const recoveredTrace = recovered.messages[0].activity!;
assert.equal(recoveredTrace.phase, 'stopped');
assert.equal(recoveredTrace.interrupted, true);
assert.equal(recoveredTrace.finishedAt, undefined, '不能把重启时间伪造为完成时间');
assert.equal(recoveredTrace.entries.at(-1)?.status, 'interrupted');
assert.equal(recoveredTrace.entries.at(-1)?.finishedAt, undefined);
assert.strictEqual(recoverInterruptedSession(recovered), recovered, '恢复幂等');
assert.equal(restoreActivity(null), undefined);
assert.equal(restoreActivity({ ...trace, startedAt: Number.NaN }), undefined);
assert.equal(restoreActivity({ ...trace, entries: [{ phase: 'fake', status: 'running' }] })?.entries.length, 0);
assert.equal(restoreActivity({ ...trace, detail: 'safe\u202eevil\n' })?.detail, 'safeevil');

const bounded = store.begin('work:bounded', 'D:/bounded');
const pending = { name: 'read_file', arguments: { path: 'pending.ts' } };
bounded.toolStarted(pending);
for (let i = 0; i < MAX_ACTIVITY_ENTRIES + 30; i++) { time++; bounded.hookFinished(`hook-${i}`, true, 0); }
const capped = store.get('work:bounded')!;
assert.equal(capped.entries.length, MAX_ACTIVITY_ENTRIES);
assert.ok(capped.omittedEntries > 0);
assert.ok(capped.entries.some(entry => entry.file === 'pending.ts' && entry.status === 'running'), '精简不能丢失正在执行的操作');
bounded.finish('error', '连接异常');
assert.equal(store.get('work:bounded')!.entries.find(entry => entry.file === 'pending.ts')?.status, 'interrupted', '异常收尾不伪造工具成功');

// 在现有 Node 测试内渲染组件树并驱动事件；跳过 effect，禁止调用原生能力。
// 只替换 React 状态容器和直接 UI 依赖，分页、分组及组件条件均执行真实代码。
type UiNode = { type: unknown; props: Record<string, any> };
type ActivityProps = { activity: RunActivity; thinking?: string; thinkingLive?: boolean };
const componentSource = readFileSync(new URL('../components/DevelopmentActivity.tsx', import.meta.url), 'utf8');
const componentJs = ts.transpileModule(componentSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
function activityRenderer() {
  const state: unknown[] = [];
  let cursor = 0;
  const sharedComponents = new Set<unknown>();
  const jsx = (type: unknown, props: UiNode['props']): UiNode => sharedComponents.has(type)
    ? (type as (props: UiNode['props']) => UiNode)(props) : ({ type, props });
  const exported = {} as {
    DevelopmentActivity: (props: ActivityProps) => UiNode | null;
    renderStrip: (props: { entry: ActivityEntry; workspace: string; currentTime: number }) => UiNode;
  };
  const dependencies: Record<string, unknown> = {
    react: {
      memo: (component: any) => component.name === 'ReasoningMarkdown' ? 'reasoning-markdown' : component,
      useRef: (initial: unknown) => {
        const index = cursor++;
        if (!(index in state)) state[index] = { current: initial };
        return state[index];
      },
      useState: (initial: unknown) => {
        const index = cursor++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], (value: unknown) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      },
      useEffect: () => {},
      useLayoutEffect: () => {},
      useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown, serverSnapshot?: () => unknown) => {
        if (serverSnapshot) assert.equal(serverSnapshot(), undefined, '历史组件SSR不恢复进程');
        return snapshot();
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '../data/companion': { COMPANION_STATES: new Proxy({}, { get: (_, phase) => ({ label: String(phase) }) }) },
    '../lib/displayUnits': { formatDuration: (duration: number) => `${duration}ms` },
    '../lib/toolBatches': toolBatches,
    '../api/sandboxState': { useSandboxStatus: () => ({ enabled: true }) },
    './Tooltip': { Tooltip: 'tooltip' },
    './Icons': { I: 'icon' },
    './ProcessTerminal': { ProcessTerminal: 'terminal' },
    './ReasoningLanguageSettings': {}, '../api/localReasoningTranslation': {}, './ModelMarkdown': { ModelMarkdown: 'model-markdown' },
    './reasoning-markdown.css': {}, './collapsible-details.css': {}, 'lucide-react': { ChevronUp: 'chevron-up' },
    './AssistantContent': { AssistantContent: 'assistant-content' },
    '../lib/disclosureViewport': { restoreDisclosureAnchor: () => undefined },
    '../lib/thinkingContent': thinkingContent,
    '../api/runProgress': runProgress,
    './ParallelAgentGrid': { ParallelAgentGrid: 'parallel-agent-grid' },
    './development-activity.css': {},
    '@tauri-apps/api/core': {},
    '../api/processes': { liveProcessState: () => undefined },
    '../api/copyText': { copyText: async () => assert.fail('渲染不应写入剪贴板') },
    '../api/taskCompletion': {},
    '../api/previewServer': {},
    '../api/browserPreference': {},
    '../store/store': {},
  };
  const disclosure = { };
  runInNewContext(ts.transpileModule(readFileSync(new URL('../components/useExecutionDisclosure.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: disclosure, require: (name: string) => dependencies[name] });
  dependencies['./useExecutionDisclosure'] = disclosure;
  for (const name of ['CollapsibleDetails', 'ReasoningMarkdown', 'DevelopmentProcessFrame']) {
    const shared: Record<string, unknown> = {};
    runInNewContext(ts.transpileModule(readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText, { exports: shared, require: (key: string) => {
      assert.ok(key in dependencies, `未隔离的共享组件依赖：${key}`); return dependencies[key];
    } });
    dependencies['./' + name] = shared;
    for (const [key, value] of Object.entries(shared)) if (key !== 'ReasoningMarkdown') sharedComponents.add(value);
  }
  runInNewContext(`${componentJs}\nexports.renderStrip = ActivityStrip;`, {
    exports: exported, document: { hidden: false },
    require: (name: string) => {
      assert.ok(name in dependencies, `未隔离的组件依赖：${name}`);
      return dependencies[name];
    },
  });
  return {
    render: (props: ActivityProps) => { cursor = 0; return exported.DevelopmentActivity(props); },
    strip: (entry: ActivityEntry) => { cursor = 0; return exported.renderStrip({ entry, workspace: 'D:/fixture', currentTime: 5000 }); },
  };
}
function uiNodes(value: unknown): UiNode[] {
  if (Array.isArray(value)) return value.flatMap(uiNodes);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as UiNode;
  return [node, ...uiNodes(node.props.children)];
}
function uiText(value: unknown): string {
  if (Array.isArray(value)) return value.map(uiText).join('');
  if (value && typeof value === 'object' && 'props' in value) return uiText((value as UiNode).props.children);
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}
function uiNode(tree: unknown, predicate: (node: UiNode) => boolean): UiNode {
  const node = uiNodes(tree).find(predicate);
  assert.ok(node, '预期的过程控件应存在');
  return node;
}
const processButton = (tree: unknown) => uiNode(tree, node => node.props.className === 'development-process-toggle');
const reasoningPanel = (tree: unknown) => uiNode(tree, node => node.type === 'details' && String(node.props.className).split(' ').includes('reasoning-panel'));
const normalActivity: RunActivity = { ...trace, phase: 'running', detail: '正在执行检查', ended: false, interrupted: false,
  finishedAt: undefined, entries: [], failedTools: 0, blockedTools: 0, omittedEntries: 0 };
const ui = activityRenderer();
let view = ui.render({ activity: normalActivity, thinking: '摘要', thinkingLive: true });
assert.equal(processButton(view).props['aria-expanded'], true, '运行期间展开最新执行轨迹，工具详情仍按需查看');
assert.equal(processButton(view).props['aria-label'], '收起过程', '整行头部提供唯一的可访问切换入口');
assert.ok(!uiNodes(view).some(node => node.props.className === 'reasoning-content'), '摘要收起时不挂载长文本解析器');
processButton(view).props.onClick();
view = ui.render({ activity: normalActivity, thinking: '摘要', thinkingLive: true });
assert.equal(processButton(view).props['aria-expanded'], false, '运行时可手动收起');
processButton(view).props.onClick();
view = ui.render({ activity: normalActivity, thinking: '摘要', thinkingLive: true });
assert.equal(processButton(view).props['aria-expanded'], true, '运行时允许重新展开');
processButton(view).props.onClick();
view = ui.render({ activity: normalActivity, thinking: '摘要', thinkingLive: true });
assert.equal(uiText(view).split(normalActivity.detail).length - 1, 0, '收起过程不显示底部活跃节点或重复状态');
const longThought = activityRenderer().render({ activity: { ...normalActivity, phase: 'thinking' }, thinking: '长'.repeat(600), thinkingLive: true });
const preview = uiNode(longThought, node => String(node.props.className).split(' ').includes('reasoning-preview'));
assert.equal(preview.props.children, '长'.repeat(600), '收起时以纯文本显示摘要');
assert.ok(!uiNodes(longThought).some(node => node.type === 'model-markdown' || node.type === 'reasoning-markdown'), '收起时不挂载完整正文');
const withoutThinking = activityRenderer().render({ activity: normalActivity });
assert.equal(uiText(withoutThinking).split(normalActivity.detail).length - 1, 1, '展开且无摘要时当前动作只出现一次');
const thinkingWithStatus = activityRenderer().render({ activity: { ...normalActivity, phase: 'thinking' }, thinking: '摘要', thinkingLive: true });
assert.equal(uiText(thinkingWithStatus).split('生成中…').length - 1, 1, '流式思考的生成状态只出现一次');
assert.equal(uiText(thinkingWithStatus).split(normalActivity.detail).length - 1, 0, '思考活跃节点不再并列旧状态');
assert.ok(!uiText(withoutThinking).includes('模型未提供'), '不展示缺少摘要的噪声');
processButton(view).props.onClick();
view = ui.render({ activity: normalActivity, thinking: '摘要更新', thinkingLive: true });
assert.equal(processButton(view).props['aria-expanded'], true, '流式更新保留手动展开');
assert.equal(reasoningPanel(view).props.open, false, 'thinkingLive 不自动展开摘要');
reasoningPanel(view).props.onToggle({ currentTarget: { open: true } });
view = ui.render({ activity: normalActivity, thinking: '摘要完成', thinkingLive: false });
assert.equal(reasoningPanel(view).props.open, true, '思考结束保留手动展开');
assert.equal(uiNode(view, node => node.type === 'reasoning-markdown').props.text, '摘要完成', '展开后使用完整原文，不能丢失摘要');
reasoningPanel(view).props.onToggle({ currentTarget: { open: false } });
view = ui.render({ activity: normalActivity, thinking: '再次生成', thinkingLive: true });
assert.equal(reasoningPanel(view).props.open, false, '新思考流保留手动收起');
processButton(view).props.onClick();
view = ui.render({ activity: { ...normalActivity, phase: 'error' }, thinking: '更新', thinkingLive: true });
assert.equal(processButton(view).props['aria-expanded'], false, '异常更新也保留用户收起选择');
assert.ok(uiText(view).includes('本轮失败'), '收起后关键失败仍显式可见');
for (const phase of ['thinking', 'reading', 'coding', 'verifying'] as const) {
  assert.equal(processButton(activityRenderer().render({ activity: { ...normalActivity, phase } })).props['aria-expanded'], true, `${phase} 默认展示最新轨迹`);
}
for (const [patch, marker] of [
  [{ phase: 'waiting' }, '待确认'], [{ phase: 'attention' }, '待确认'], [{ phase: 'error' }, '本轮失败'],
  [{ interrupted: true }, '本轮已中断'], [{ phase: 'stopped', ended: true }, '本轮已中断'],
  [{ phase: 'done', ended: true, failedTools: 1 }, '1 次失败'], [{ blockedTools: 1 }, '1 次未执行'],
] as Array<[Partial<RunActivity>, string]>) {
  const renderer = activityRenderer();
  const activity = { ...normalActivity, ...patch };
  let exceptional = renderer.render({ activity });
  assert.equal(processButton(exceptional).props['aria-expanded'], !activity.ended, `${marker} 运行中显示轨迹，结束后收起`);
  if (!processButton(exceptional).props['aria-expanded']) {
    processButton(exceptional).props.onClick();
    exceptional = renderer.render({ activity });
  }
  processButton(exceptional).props.onClick();
  exceptional = renderer.render({ activity: { ...activity, updatedAt: activity.updatedAt + 1 } });
  assert.equal(processButton(exceptional).props['aria-expanded'], false, `${marker} 允许用户收起`);
  assert.ok(uiText(exceptional).includes(marker), `${marker} 收起后仍可见`);
}
const failedEntry: ActivityEntry = { id: 900, kind: 'tool', phase: 'verifying', tool: 'exec_command', label: '执行命令',
  status: 'failed', startedAt: 1000, finishedAt: 4500, exitCode: 1,
  commandEvidence: { ...trace.entries.find(entry => entry.commandEvidence)!.commandEvidence!,
    command: 'node --test', cwd: 'D:/fixture', stdout: '原始标准输出', stderr: '原始标准错误', truncated: true, sandboxed: true },
  processHandle: 'fixture-handle', previewUrl: 'http://localhost:4173' };
const stripUi = activityRenderer();
const stripDetails = (tree: unknown) => uiNode(tree, node => node.type === 'details');
assert.equal(stripDetails(stripUi.strip({ ...failedEntry, status: 'running' })).props.open, false, '命令执行时详情默认收起');
stripDetails(stripUi.strip({ ...failedEntry, status: 'running' })).props.onToggle({ currentTarget: { open: true } });
assert.equal(stripDetails(stripUi.strip(failedEntry)).props.open, false, '命令失败结束后也收起原始输出');
stripDetails(stripUi.strip(failedEntry)).props.onToggle({ currentTarget: { open: true } });
assert.equal(stripDetails(stripUi.strip(failedEntry)).props.open, true, '结束后的证据可由用户重新展开');
const lifecycleUi = activityRenderer();
let lifecycleView = lifecycleUi.render({ activity: normalActivity, thinking: '执行摘要' });
lifecycleView = lifecycleUi.render({ activity: normalActivity, thinking: '执行摘要' });
assert.equal(processButton(lifecycleView).props['aria-expanded'], true, '运行中已手动展开');
lifecycleView = lifecycleUi.render({ activity: { ...normalActivity, ended: true, phase: 'done' }, thinking: '执行摘要' });
assert.equal(processButton(lifecycleView).props['aria-expanded'], false, '运行时手动展开不能阻止结束后的自动收起');
processButton(lifecycleView).props.onClick();
lifecycleView = lifecycleUi.render({ activity: { ...normalActivity, ended: true, phase: 'done' }, thinking: '执行摘要' });
assert.equal(processButton(lifecycleView).props['aria-expanded'], true, '结束后允许用户重新展开执行过程');
const recentEntries = Array.from({ length: 8 }, (_, index): ActivityEntry => ({ id: 901 + index, kind: 'tool', phase: 'reading',
  tool: 'read_file', label: `读取 ${index}`, status: 'completed', startedAt: 4500, finishedAt: 4600 }));
const recoveredEntry: ActivityEntry = { ...failedEntry, id: 999, status: 'completed', exitCode: 0 };
const recoveredActivity = activityRenderer().render({ activity: { ...normalActivity, ended: true, phase: 'done',
  failedTools: 1, entries: [failedEntry, recoveredEntry] } });
assert.equal(processButton(recoveredActivity).props['aria-expanded'], false, '相同命令与目录成功恢复后默认收起历史');
assert.ok(uiText(recoveredActivity).includes('历史失败 1 次'), '历史失败数量始终可见');
for (const patch of [{ commandEvidence: { ...recoveredEntry.commandEvidence!, command: 'node --version' } },
  { commandEvidence: { ...recoveredEntry.commandEvidence!, cwd: 'D:/other' } }, { status: 'blocked' as const }]) {
  const unresolvedActivity = activityRenderer().render({ activity: { ...normalActivity, ended: true, phase: 'done',
    failedTools: 1, entries: [failedEntry, { ...recoveredEntry, ...patch }] } });
  assert.equal(processButton(unresolvedActivity).props['aria-expanded'], false, '结束后收起原始详情，但不同命令、目录或未执行不等于恢复');
  assert.ok(uiText(unresolvedActivity).includes('1 次失败'), '未恢复的失败始终在收起摘要中显示');
}
for (const status of ['failed', 'blocked', 'interrupted', 'running', 'pending'] as const) {
  const entry = { ...failedEntry, status };
  const renderer = activityRenderer();
  const activity = { ...normalActivity, ended: !['running', 'pending'].includes(status), phase: 'done' as const, entries: [entry, ...recentEntries] };
  let exceptional = renderer.render({ activity });
  if (!processButton(exceptional).props['aria-expanded']) { processButton(exceptional).props.onClick(); exceptional = renderer.render({ activity }); }
  const renderedEntries = uiNodes(exceptional).flatMap(node => node.props.entry ? [node.props.entry as ActivityEntry] : node.props.batch?.entries ?? []);
  assert.ok(renderedEntries.includes(entry), `${status} 即使较早也不被最近 6 条分页隐藏`);
  assert.equal(new Set(renderedEntries.map(row => row.id)).size, renderedEntries.length, '保留异常时不重复记录');
}
const evidenceUi = activityRenderer();
const skill = { ...failedEntry, tool: 'read_skill', label: 'read_skill', commandEvidence: undefined };
assert.ok(uiText(evidenceUi.strip(skill)).includes('读取技能'), '旧记录的技能工具也显示中文动作名');
assert.equal(toolBatches.toolCategory(skill), 'read', '技能读取使用读取类图标');
assert.equal(activityToolLabel({ name:'read_skill', arguments:{} }), '读取技能');
stripDetails(evidenceUi.strip(failedEntry)).props.onToggle({ currentTarget: { open: true } });
const evidence = evidenceUi.strip(failedEntry);
for (const text of ['exec_command', 'node --test', 'D:/fixture', '原始标准输出', '原始标准错误', '退出码 1', '记录已截断', '3500ms', '受限沙箱']) {
  assert.ok(uiText(evidence).includes(text), `保留真实执行证据：${text}`);
}
for (const sandboxed of [false, undefined]) {
  const historical = evidenceUi.strip({ ...failedEntry, commandEvidence: { ...failedEntry.commandEvidence!, sandboxed } });
  assert.ok(uiText(historical).includes(sandboxed === false ? '当前账号权限' : '本次执行权限未记录'));
  assert.ok(!uiText(historical).includes('受限沙箱'), '历史权限不读取当前全局沙箱状态');
}
assert.ok(uiNodes(evidence).some(node => node.props.handle === 'fixture-handle'), '保留终端入口及真实句柄');
assert.ok(uiNodes(evidence).some(node => node.props.url === 'http://localhost:4173'
  && node.props.handle === 'fixture-handle' && node.props.workspace === 'D:/fixture'), '预览入口关联同条记录的句柄与项目');

await import('./activity-preview.test');
console.log('开发过程：计时、失败与拒绝、停止、持久化/迁移/恢复、有界记录，以及折叠、流式选择、异常可见性、执行证据和预览生命周期保护通过');
