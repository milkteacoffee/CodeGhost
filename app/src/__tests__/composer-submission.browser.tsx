import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AgentOptions } from '../api/agent';
import type { Session } from '../data/types';
import { createContinuationTracker } from '../api/continuationState';
import { updateDeliveryRequirement } from '../api/taskDelivery';
import '../design.css';

const counters = { network: 0, fileReads: 0, creates: 0, submitted: 0, preparations: 0, nativeCalls: 0,
  catalogs: 0, probes: 0, credentialWrites: 0, webReads: 0, webCancels: 0, unexpected: 0 };
const configKey = 'sk-' + 'fixtureComposer'.repeat(3);
const credentials = new Map<string, string>();
const calls: Array<{ text: string; history: AgentOptions['history']; userContent: AgentOptions['userContent']; continuationState: AgentOptions['continuationState'] }> = [];
let releaseWorkspace: (() => void) | undefined;
let releaseTurn: (() => void) | undefined;
let releaseWeb: (() => void) | undefined;
let webRequestId: string | undefined;
let finish: (() => void) | undefined;
let holdWorkspace = false;
let holdTurn = false;
let holdWeb = true;
let failTurn = false;
let changed = () => {};
const fixture = {
  counters, calls,
  async workspace() {
    if (!holdWorkspace) return;
    await new Promise<void>(resolve => { releaseWorkspace = resolve; changed(); });
    releaseWorkspace = undefined; changed();
  },
  async beforeTurn() {
    counters.preparations++;
    if (holdTurn) {
      await new Promise<void>(resolve => { releaseTurn = resolve; changed(); });
      releaseTurn = undefined; changed();
    }
    if (failTurn) throw new Error('隔离夹具：上下文准备未完成');
  },
  runAgent(text: string, options: AgentOptions) {
    counters.submitted++;
    calls.push({ text, history: options.history, userContent: options.userContent, continuationState: options.continuationState });
    const tracker = options.continuationState ? createContinuationTracker(options.sessionId!, options.workspacePath!, options.continuationState,
      updateDeliveryRequirement(options.continuationState.delivery?.required === true, options.workspaceDeliveryRequest ?? text), options.workspaceDeliveryRequest ?? text) : undefined;
    if (tracker) options.onContinuationState?.(tracker.snapshot());
    changed();
    return new Promise(resolve => {
      finish = () => {
        const result = { text: `隔离执行完成：${text}`, thinking: '', model: options.model,
          providerId: options.providerId, toolCalls: 0, rejectedCalls: 0, contextTokens: 1,
          usage: { inputTokens: 1, outputTokens: 1 }, usageByRoute: [], switched: false, mutated: false };
        const completed = tracker ? tracker.finish({ ...result, delivery: tracker.snapshot().delivery }) : result;
        if ('continuationState' in completed) options.onContinuationState?.(completed.continuationState!);
        resolve(completed);
      };
    });
  },
};
Object.assign(window, {
  __CODEGHOST_TEST__: true,
  __composerFixture: fixture,
  fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) !== 'https://api.deepseek.com/chat/completions') {
      counters.network++; throw new Error('Fixture forbids external requests');
    }
    if (init?.redirect !== 'error' || new Headers(init.headers).get('Authorization') !== `Bearer ${configKey}`
      || String(init.body).includes(configKey)) throw new Error('Fixture rejected probe boundary');
    const body = JSON.parse(String(init.body));
    const nonce = String(body.messages[0].content).match(/nonce "([^"]+)"/)?.[1];
    if (!nonce || body.model !== 'fixture-coder') throw new Error('Fixture rejected probe model or nonce');
    counters.probes++; changed();
    const event = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'fixture-focus-probe', type: 'function',
      function: { name: 'codeghost_development_probe', arguments: JSON.stringify({ nonce, code: 'export const answer = 42;' }) } }] },
      finish_reason: 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 30 } };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
  },
  __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
    counters.nativeCalls++;
    if (command === 'get_api_key') return credentials.get(String(args.providerId)) ?? 'offline-fixture';
    if (command === 'set_api_key') {
      if (!String(args.providerId).startsWith('oneapi-') || args.apiKey !== configKey) throw new Error('Fixture rejected credential write');
      counters.credentialWrites++; credentials.set(String(args.providerId), String(args.apiKey)); changed(); return;
    }
    if (command === 'delete_api_key') { credentials.delete(String(args.providerId)); return; }
    if (command === 'list_configured_providers') return [{ id: 'deepseek', has_key: true }];
    if (command === 'discover_model_catalog') {
      if (args.baseUrl !== 'https://api.deepseek.com' || args.apiKey !== configKey) throw new Error('Fixture rejected catalog target');
      counters.catalogs++; changed(); return [{ id: 'fixture-coder', capabilities: { tools: true } }];
    }
    if (command === 'persistent_kv_list') return Object.entries({ ...localStorage }).map(([key, value]) => ({ key, value }));
    if (command === 'persistent_kv_migrate_secrets') return 0;
    if (command === 'persistent_kv_get') return localStorage.getItem(String(args.key));
    if (command === 'persistent_kv_set') { localStorage.setItem(String(args.key), String(args.value)); return; }
    if (command === 'persistent_kv_remove') { localStorage.removeItem(String(args.key)); return; }
    if (command === 'persistent_kv_compare_exchange') {
      const currentValue = localStorage.getItem(String(args.key));
      if (currentValue !== args.expected) return { swapped: false, currentValue };
      if (args.value === null) localStorage.removeItem(String(args.key)); else localStorage.setItem(String(args.key), String(args.value));
      return { swapped: true, currentValue: args.value };
    }
    if (command === 'create_project_workspace') {
      counters.creates++;
      await fixture.workspace();
      return { path: 'D:/fixture/new-project', name: '隔离项目', has_git: false };
    }
    if (command === 'set_workspace_root' || command === 'authorize_workspace')
      return { path: args.path, name: '隔离项目', has_git: false };
    if (command === 'refresh_workspace_index')
      return { workspace_path: args.workspacePath, files: 0, symbols: 0, changed_files: 0, last_updated_ms: 0 };
    if (command === 'path_exists') return { success: true, data: false };
    if (command === 'read_file') { counters.fileReads++; throw new Error('Fixture forbids file reads'); }
    if (command === 'web_fetch') {
      if (args.url !== 'https://example.com/fixture' || typeof args.requestId !== 'string') {
        counters.unexpected++; throw new Error('Fixture rejected web target');
      }
      counters.webReads++; webRequestId = args.requestId; changed();
      if (holdWeb) {
        await new Promise<void>(resolve => { releaseWeb = resolve; changed(); });
        releaseWeb = undefined; changed();
      }
      webRequestId = undefined;
      return { url: args.url, content_type: 'text/plain', bytes: [...new TextEncoder().encode('合成网页正文，仅作参考资料')] };
    }
    if (command === 'cancel_command') {
      if (!webRequestId || args.commandId !== webRequestId) {
        counters.unexpected++; throw new Error('Fixture rejected cancellation target');
      }
      counters.webCancels++; changed(); return true;
    }
    if (command === 'read_attachment') return { path: 'D:/fixture/补充.txt', name: '补充.txt', size: 4, mime: 'text/plain', kind: 'text', content: '隔离附件' };
    if (command === 'plugin:dialog|open') return ['D:/fixture/补充.txt'];
    counters.unexpected++;
    throw new Error(`Fixture forbids native call: ${command}`);
  } },
});
localStorage.clear();
const other: Session = { id: 'other-fixture', title: '另一会话', workspacePath: 'D:/fixture/other', model: 'DeepSeek V3.2',
  time: '', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [],
  messages: [{ id: 'reference-fixture', t: 'text', text: '可引用的原消息' }] };
localStorage.setItem('codeghost.sessions', JSON.stringify({ work: [other] }));
const { AppProvider, useAppDispatch, useAppState } = await import('../store/store');
const { Chat } = await import('../components/Chat');
const settings = await import('../api/agentSettings');
settings.saveAgentSettings({ ...settings.getAgentSettings(), projectRulesEnabled: false });

function Controls() {
  const dispatch = useAppDispatch();
  const state = useAppState();
  const [, update] = useState(0);
  changed = () => update(value => value + 1);
  return <section aria-label="隔离验收控制" style={{ position: 'relative', zIndex: 200, padding: 12,
    display: 'flex', flexWrap: 'wrap', gap: 8, flex: '0 0 auto', fontSize: 12,
    background: 'var(--surface-2)', borderBottom: '1px solid var(--hairline)' }}>
    <p>真实 Chat、草稿切换和发送处理器；模型、目录、附件、网页及存储均为合成数据。</p>
    <button onClick={() => {
      const input = document.getElementById('chatInput');
      if (!input) throw new Error('Fixture composer unavailable');
      const data = new DataTransfer();
      data.setData('text/plain', JSON.stringify({ apiKey: configKey, baseURL: 'https://api.deepseek.com', model: 'fixture-coder', protocol: 'openai' }));
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }}>粘贴隔离模型配置</button>
    <button onClick={() => dispatch({ type: 'SET', payload: { model: '', modelSelectionExplicit: false } })}>清空选模以验收首次连接</button>
    <button onClick={() => { holdWorkspace = !holdWorkspace; changed(); }}>目录准备：{holdWorkspace ? '暂停' : '直接完成'}</button>
    <button onClick={() => releaseWorkspace?.()} disabled={!releaseWorkspace}>完成目录准备</button>
    <button onClick={() => { holdTurn = !holdTurn; changed(); }}>上下文准备：{holdTurn ? '暂停' : '直接完成'}</button>
    <button onClick={() => releaseTurn?.()} disabled={!releaseTurn}>完成上下文准备</button>
    <button onClick={() => { holdWeb = !holdWeb; changed(); }}>网页读取：{holdWeb ? '暂停' : '直接完成'}</button>
    <button onClick={() => releaseWeb?.()} disabled={!releaseWeb}>完成网页读取</button>
    <button onClick={() => { failTurn = !failTurn; changed(); }}>准备结果：{failTurn ? '失败' : '成功'}</button>
    <button onClick={() => { finish?.(); finish = undefined; changed(); }} disabled={!finish}>完成隔离执行</button>
    <button onClick={() => dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'project' } })}>新建空白任务</button>
    <button onClick={() => dispatch({ type: 'SET', payload: { sessionId: other.id } })}>切到另一会话</button>
    <button onClick={() => {
      dispatch({ type: 'UPDATE_SESSION', payload: { id: other.id, patch: { ...other, messages: [
        { id: 'continue-user', t: 'user', text: '帮我做个待办网页' },
        { id: 'continue-result', t: 'text', text: '已写入页面，检查尚未通过。', runId: 'fixture:continue', taskWorkspacePath: other.workspacePath,
          artifacts: [{ id: 'change:index.html', kind: 'change', path: 'index.html', title: 'index.html', status: 'ok', preview: 'html' }],
          delivery: { required: true, changedPaths: ['index.html'] }, verification: { status: 'failed', command: 'npm test', exitCode: 1 } },
      ] } } });
      dispatch({ type: 'SET', payload: { mode: 'work', sessionId: other.id,
        recentWorkspacePaths: [other.workspacePath!, 'D:/fixture/second-project'] } });
    }}>载入续改成果场景</button>
    <button onClick={() => {
      const tracker = createContinuationTracker(other.id, other.workspacePath!, undefined, true);
      tracker.observe({ name: 'write_file', arguments: { path: 'index.html' } }, { success: true }, false, true);
      tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['check.mjs'], verification: true } },
        { success: true, result: { success: true, exit_code: 0 } }, true);
      const saved = tracker.snapshot();
      dispatch({ type: 'UPDATE_SESSION', payload: { id: other.id, patch: { ...other, continuationState: saved, lastVerification: saved.verification, messages: [
        { id: 'verified-user', t: 'user', text: '帮我做个网页并检查' },
        { id: 'verified-result', t: 'text', text: '原页面已写入并检查通过。', runId: 'fixture:verified', taskWorkspacePath: other.workspacePath,
          artifacts: [{ id: 'change:index.html', kind: 'change', path: 'index.html', title: 'index.html', status: 'ok', preview: 'html' }],
          delivery: saved.delivery, verification: saved.verification },
      ] } } });
      dispatch({ type: 'SET', payload: { mode: 'work', sessionId: other.id, recentWorkspacePaths: [other.workspacePath!] } });
    }}>载入已通过成果场景</button>
    {state.sessions.work.filter(item => item.id !== other.id).map(item => <button key={item.id}
      onClick={() => dispatch({ type: 'SET', payload: { sessionId: item.id } })}>返回任务：{item.title}</button>)}
    <output aria-label="最近执行续做证据">{JSON.stringify(calls.at(-1)?.continuationState ?? null)}</output>
    <output aria-label="隔离计数" style={{ minWidth: 0, width: '100%', overflowWrap: 'anywhere' }}>{JSON.stringify({ ...counters,
      secretFree: !JSON.stringify(state).includes(configKey) && !JSON.stringify({ ...localStorage }).includes(configKey) })} · 当前会话：{state.sessionId || '空白任务'}</output>
  </section>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><div style={{ display: 'flex', flexDirection: 'column', height: '100vh', minHeight: 0 }}><Controls /><div className="body"><Chat /></div></div></AppProvider>);
