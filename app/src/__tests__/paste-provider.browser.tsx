import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../design.css';

const keys = ['sk-' + 'fixtureFirst'.repeat(3), 'sk-' + 'fixtureSecond'.repeat(3)];
const disk = new Map<string, string>();
const credentials = new Map<string, string>();
const counters = { catalogs: 0, probes: 0, nativeCalls: 0, credentialWrites: 0, unexpected: 0 };
const requests: Array<{ address: string; model?: string; selectedKey: boolean }> = [];
let expectedKey = keys[0];
let unknownCatalog = false;
let textOnlyResponse = false;
let changed = () => {};
const check = (condition: unknown) => { if (!condition) throw new Error('隔离配置边界校验失败'); };
localStorage.clear();
Object.assign(window, {
  __CODEGHOST_TEST__: true,
  __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown> = {}) => {
    counters.nativeCalls++;
    changed();
    if (command === 'discover_model_catalog') {
      counters.catalogs++;
      requests.push({ address: String(args.baseUrl), selectedKey: args.apiKey === expectedKey });
      check(args.baseUrl === 'https://api.deepseek.com' && args.apiKey === expectedKey);
      changed();
      return unknownCatalog
        ? [{ id: 'fixture-alpha', capabilities: {} }, { id: 'fixture-beta' }]
        : [{ id: 'fixture-first', capabilities: { tools: true } }, { id: 'fixture-picked', capabilities: { tools: true } }];
    }
    if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
    if (command === 'persistent_kv_migrate_secrets') return 0;
    if (command === 'persistent_kv_get') return disk.get(String(args.key)) ?? null;
    if (command === 'persistent_kv_set') { disk.set(String(args.key), String(args.value)); return; }
    if (command === 'persistent_kv_remove') { disk.delete(String(args.key)); return; }
    if (command === 'persistent_kv_compare_exchange') {
      const currentValue = disk.get(String(args.key)) ?? null;
      if (currentValue !== args.expected) return { swapped: false, currentValue };
      if (args.value === null) disk.delete(String(args.key)); else disk.set(String(args.key), String(args.value));
      return { swapped: true, currentValue: args.value };
    }
    if (command === 'get_api_key') return credentials.get(String(args.providerId)) ?? '';
    if (command === 'set_api_key') {
      check(String(args.providerId).startsWith('oneapi-') && args.apiKey === expectedKey);
      counters.credentialWrites++;
      credentials.set(String(args.providerId), String(args.apiKey)); changed(); return;
    }
    if (command === 'delete_api_key') { credentials.delete(String(args.providerId)); return; }
    if (command === 'list_configured_providers') return [];
    counters.unexpected++;
    throw new Error('隔离页面拒绝其它原生操作');
  } },
  fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
    const address = String(url);
    const body = JSON.parse(String(init?.body));
    const headers = new Headers(init?.headers);
    check(address === 'https://api.deepseek.com/chat/completions' && init?.redirect === 'error');
    check(headers.get('Authorization') === `Bearer ${expectedKey}` && !keys.some(key => String(init?.body).includes(key)));
    const nonce = String(body.messages[0].content).match(/nonce "([^"]+)"/)?.[1];
    check(nonce);
    counters.probes++;
    requests.push({ address, model: body.model, selectedKey: true }); changed();
    const event = textOnlyResponse
      ? { choices: [{ delta: { content: 'I can write code' }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 30 } }
      : { choices: [{ delta: { tool_calls: [{ index: 0, id: 'fixture-probe', type: 'function',
        function: { name: 'codeghost_development_probe', arguments: JSON.stringify({ nonce, code: 'export const answer = 42;' }) } }] },
        finish_reason: 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 30 } };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  },
});
const { AppProvider, useAppState } = await import('../store/store');
const { PasteConfigPanel } = await import('../components/PasteConfigPanel');

export function Fixture() {
  const state = useAppState();
  const [input, setInput] = useState({ text: '', revision: 0 });
  const [saved, setSaved] = useState(false);
  const [, update] = useState(0);
  changed = () => update(value => value + 1);
  const load = (multiple: boolean) => {
    unknownCatalog = false; textOnlyResponse = false;
    expectedKey = keys[multiple ? 1 : 0];
    setSaved(false);
    setInput(current => ({ revision: current.revision + 1, text: JSON.stringify(multiple
      ? [{ OPENAI_API_KEY: keys[0], model: 'fixture-first' }, { DEEPSEEK_API_KEY: keys[1], model: 'fixture-picked' }]
      : { OPENAI_API_KEY: keys[0], DEEPSEEK_API_KEY: keys[0], model: 'fixture-picked' }) }));
  };
  const secretFree = !keys.some(key => [JSON.stringify(state), JSON.stringify([...disk]), JSON.stringify({ ...localStorage })].some(text => text.includes(key)));
  const snapshot = { ...counters, saved, provider: state.providerId, model: state.model, secretFree, textOnlyResponse, requests };
  Object.assign(window, { __pasteProviderFixture: { snapshot: () => snapshot } });
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
    <section aria-label="隔离配置验收" style={{ padding: 12, display: 'flex', flexWrap: 'wrap', gap: 8, flex: '0 0 auto' }}>
      <p style={{ width: '100%' }}>真实配置面板与验证保存流程；仅合成凭据、目录和模型响应。</p>
      <button className="btn" onClick={() => load(false)}>载入单密钥厂商冲突</button>
      <button className="btn" onClick={() => load(true)}>载入多密钥和模型冲突</button>
      <button className="btn" onClick={() => {
        expectedKey = keys[0]; unknownCatalog = true; textOnlyResponse = false; setSaved(false);
        setInput(current => ({ revision: current.revision + 1, text: JSON.stringify({ apiKey: keys[0], baseURL: 'https://api.deepseek.com', protocol: 'openai' }) }));
      }}>载入未标注能力的模型目录</button>
      <button className="btn" onClick={() => { textOnlyResponse = !textOnlyResponse; changed(); }}>切换纯文本测试响应</button>
      <output aria-label="隔离配置计数" style={{ width: '100%', minWidth: 0, overflowWrap: 'anywhere' }}>{JSON.stringify(snapshot)}</output>
    </section>
    <div style={{ minHeight: 0, overflow: 'auto', flex: 1 }}>
      <PasteConfigPanel key={input.revision} initialText={input.text} onDone={() => setSaved(true)} />
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
