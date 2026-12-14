import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { AppProvider, useAppDispatch, useAppState } from '../store/store';
import { ComposerModelControl } from '../components/ComposerControls';
import { ModalModels } from '../components/ModalModels';
import { ModelBrandIcon } from '../components/ModelBrandIcon';
import { IconSprite } from '../components/Icons';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfig';
import '../design.css';

const MODELS = ['gpt-4o', 'claude-3-opus', 'deepseek-chat', 'glm-4.7', 'gemini-2.5-pro',
  'qwen3.5-plus', 'kimi-k2', 'minimax-m2', 'grok-4', 'llama-3.3', 'mistral-large', 'custom-reasoner'];
const disk = new Map<string, string>();
const calls: string[] = [];
const unexpected: string[] = [];
const fixture = {
  ready: false, theme: 'dark', selection: '', checks: [] as string[], calls, unexpected,
  settings: () => {}, picker: () => {}, themeChange: (_theme: string) => {}, run: async () => {},
};
Object.assign(window, {
  modelBrandFixture: fixture, __CODEGHOST_TEST__: true,
  __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, string> = {}) => {
    calls.push(command);
    if (command === 'persistent_kv_migrate_secrets') return 0;
    if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
    if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
    if (command === 'persistent_kv_set') { disk.set(args.key, args.value); return; }
    if (command === 'persistent_kv_remove') { disk.delete(args.key); return; }
    if (command === 'persistent_kv_compare_exchange') {
      const currentValue = disk.get(args.key) ?? null;
      if (currentValue !== args.expected) return { swapped: false, currentValue };
      if (args.value === null) disk.delete(args.key); else disk.set(args.key, args.value);
      return { swapped: true, currentValue: args.value };
    }
    if (command === 'get_api_key') return args.providerId === 'oneapi' ? 'synthetic-model-brand-key' : '';
    if (command === 'list_configured_providers') return [{ id: 'oneapi', has_key: true }];
    if (command === 'set_api_key') {
      if (args.providerId !== 'oneapi' || args.apiKey !== 'synthetic-model-brand-key') throw new Error('夹具拒绝其他凭据');
      return;
    }
    unexpected.push(command); throw new Error('夹具拒绝额外原生调用：' + command);
  } },
});
saveProviderOverride('oneapi', { displayName: '测试中转站', baseUrl: 'https://relay.example/v1',
  protocol: 'openai', enabled: true, models: MODELS, flagshipModel: 'gpt-4o' });

export function Bridge() {
  const state = useAppState(['providerId', 'mmProvider', 'model', 'modelPanelOpen']);
  const dispatch = useAppDispatch();
  const [settings, showSettings] = useState(false);
  const [theme, setTheme] = useState('dark');
  useEffect(() => {
    dispatch({ type: 'SET', payload: { providerId: 'oneapi', mmProvider: 'oneapi', model: 'gpt-4o' } });
  }, [dispatch]);
  useEffect(() => {
    fixture.ready = state.providerId === 'oneapi'; fixture.selection = state.model;
    fixture.theme = theme; fixture.themeChange = setTheme;
    fixture.settings = () => { dispatch({ type: 'SET', payload: { modelPanelOpen: false } }); showSettings(true); };
    fixture.picker = () => { showSettings(false); dispatch({ type: 'SET', payload: { modelPanelOpen: true } }); };
  }, [state, dispatch, theme]);
  return <div id="app" data-theme={theme} style={{ display: 'block', padding: 32, overflow: 'auto' }}>
    <IconSprite />
    <div style={{ maxWidth: 1000, margin: '0 auto' }}>
      <h2>模型品牌与选择 · 隔离验收</h2><p className="hint">真实界面组件 / 合成配置 / 禁止外网模型请求</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, margin: '24px 0' }}>
        {MODELS.map(model => <span key={model} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <ModelBrandIcon modelId={model} size={20} />{model}</span>)}
      </div>
      {settings && <div className="settings-content" style={{ maxHeight: 'calc(100vh - 220px)', overflow: 'auto', padding: 24, background: 'var(--surface-raise)', borderRadius: 16 }}><ModalModels /></div>}
      {!settings && <div className="composer-tools" style={{ position: 'fixed', bottom: 48, left: 70 }}>
        <ComposerModelControl selection={{ providerId: state.providerId, model: state.model }} label={state.model} />
      </div>}
    </div>
  </div>;
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
async function wait(condition: () => unknown, message: string) {
  const deadline = performance.now() + 12000;
  while (!condition()) { if (performance.now() > deadline) throw new Error(message); await delay(25); }
  await frame();
}
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function element<T extends HTMLElement = HTMLElement>(selector: string): T {
  const result = document.querySelector<T>(selector); assert(result, '未找到：' + selector); return result;
}
function row(model: string) {
  const result = [...document.querySelectorAll<HTMLElement>('.mm-model-choice')]
    .find(item => item.querySelector('.mm-model-name')?.textContent === model);
  assert(result, '没有模型行：' + model); return result;
}
async function setSearch(text: string) {
  const input = element<HTMLInputElement>('#model-search');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true })); await frame();
}

fixture.run = async () => {
  await wait(() => fixture.ready && document.querySelector('.sel-model'), '输入区没有就绪');
  assert(getComputedStyle(element('.sel-model .model-brand-icon')).width === '16px', '触发器图标不是16px');
  fixture.checks.push('触发器显示当前系列16px图标');
  fixture.picker();
  await wait(() => document.querySelector('.mp-col-models [data-model-brand="deepseek"]'), '模型列表未载入');
  const selected = element('[aria-label="选择模型：gpt-4o"]');
  assert(selected.getAttribute('aria-pressed') === 'true' && selected.querySelector('.mp-tree-check'), '当前模型缺少选择标识');
  for (const brand of ['openai', 'claude', 'deepseek', 'zai']) assert(document.querySelector('.mp-col-models [data-model-brand="' + brand + '"] svg'), '缺少品牌SVG：' + brand);
  assert(getComputedStyle(element('.mp-col-models [data-model-brand="openai"]')).width === '20px', '列表图标不是20px');
  fixture.checks.push('下拉面板离线显示品牌、类型和当前模型状态');
  element('[aria-label="选择模型：claude-3-opus"]').click();
  await wait(() => fixture.selection === 'claude-3-opus' && !document.querySelector('.model-dropdown'), '选择模型后未关闭');
  assert(document.querySelector('.sel-model [data-model-brand="claude"]'), '触发器未同步模型品牌');
  fixture.picker(); await wait(() => document.querySelector('[aria-label="选择模型：custom-reasoner"]'), '未出现自定义模型');
  element('[aria-label="选择模型：custom-reasoner"]').click();
  await wait(() => fixture.selection === 'custom-reasoner' && !document.querySelector('.model-dropdown'), '自定义模型未选中');
  assert(element('.sel-model .is-fallback').textContent === 'C', '未知模型没有字母回退');
  fixture.checks.push('点击切换保持原连接，触发器同步且未知模型回退可见');
  const saved = JSON.stringify(getProviderOverride('oneapi'));
  fixture.settings(); await wait(() => document.querySelector('.mm-model-choice'), '设置模型列表未载入');
  for (const detail of document.querySelectorAll('details')) if (detail.querySelector('.mm-model-selection')) detail.open = true;
  await frame();
  const checkbox = row('deepseek-chat').querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  checkbox.click(); await frame(); assert(!checkbox.checked, '复选框没有切换');
  row('claude-3-opus').querySelector<HTMLButtonElement>('[aria-label="将 claude-3-opus 设为默认"]')!.click(); await frame();
  assert(row('claude-3-opus').querySelector('.model-row-default'), '默认徽标没有更新');
  assert(JSON.stringify(getProviderOverride('oneapi')) === saved, '未保存的草稿提前写配置');
  await setSearch('glm'); assert(document.querySelectorAll('.mm-model-choice').length === 1, '搜索没有正确过滤');
  assert(row('glm-4.7').querySelector('[data-model-brand="zai"] svg'), '搜索后品牌丢失');
  await setSearch('');
  fixture.checks.push('设置勾选、默认模型和搜索保留，草稿不提前写入');
  assert(row('gpt-4o').querySelector('[aria-label="测试连接 gpt-4o"]'), '连接测试入口丢失');
  const save = [...document.querySelectorAll<HTMLButtonElement>('.settings-models button')].find(button => button.textContent?.trim() === '保存');
  assert(save, '没有保存按钮'); save.click();
  await wait(() => getProviderOverride('oneapi').flagshipModel === 'claude-3-opus', '默认模型没有保存');
  assert(!getProviderOverride('oneapi').models?.includes('deepseek-chat'), '取消勾选没有保存');
  assert(fixture.selection === 'custom-reasoner', '保存配置静默切换了当前对话模型');
  assert(unexpected.length === 0, '发生额外原生调用：' + unexpected.join(','));
  assert(!calls.some(call => /plugin:http|chat|stream|probe|test_connection/.test(call)), '视觉操作触发了模型请求');
  fixture.checks.push('保存保持默认配置与当前对话选择分离，视觉操作不调用模型');
};

const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Bridge /></AppProvider>);
