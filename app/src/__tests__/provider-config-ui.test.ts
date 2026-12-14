import fs from 'node:fs';
import path from 'node:path';

interface Check { name: string; pass: boolean; detail?: string }
const checks: Check[] = [];
const check = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, detail });

const data = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => data.set(key, value),
  removeItem: (key: string) => data.delete(key),
};

async function run() {
  const root = path.resolve(import.meta.dirname, '..');
  const modal = fs.readFileSync(path.join(root, 'components/ModalModels.tsx'), 'utf8');
  const discovery = fs.readFileSync(path.join(root, 'api/modelCatalogDiscovery.ts'), 'utf8');
  const topbar = fs.readFileSync(path.join(root, 'components/TopBar.tsx'), 'utf8');
  const account = fs.readFileSync(path.join(root, 'components/AccountStatusBar.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'design.css'), 'utf8');
  const marks = fs.readFileSync(path.join(root, 'components/ProviderMark.tsx'), 'utf8');
  const chat = fs.readFileSync(path.join(root, 'components/Chat.tsx'), 'utf8');
  const modelPanel = fs.readFileSync(path.join(root, 'components/ModelPanel.tsx'), 'utf8');
  const capability = fs.readFileSync(path.join(root, '../src-tauri/capabilities/default.json'), 'utf8');
  check('第三方中转站 Base URL 为基础必填项', modal.includes('Base URL（必填）') && modal.includes("selected.type === 'relay' && !baseUrl.trim()"));
  const config = await import('../api/providerConfig');
  const { modelBaseUrlInput } = await import('../api/modelCatalogDiscovery');
  const pasted = modelBaseUrlInput('localhost:9000/v1/responses');
  check('允许粘贴供应商完整 URL 并自动规范化端点', !pasted.error
    && config.normalizeModelBaseUrl(pasted.value, 'responses') === 'http://localhost:9000/v1'
    && config.buildModelEndpoint(pasted.value, 'responses') === 'http://localhost:9000/v1/responses'
    && Boolean(modelBaseUrlInput('http://example.invalid/v1').error));
  check('浏览器模式不调用模型目录桌面桥接', discovery.indexOf('if (!isTauri())') < discovery.indexOf("invoke<ModelCatalogEntry[]>('discover_model_catalog'") && discovery.includes('PLATFORM_NOT_TAURI'));
  check('浏览器预览不轮询桌面资源 IPC 或显示原始异常', topbar.includes('if (!isTauri()) return;') && topbar.includes("setResourceError('系统资源采样暂不可用')") && !topbar.includes('setResourceError(error instanceof Error ? error.message'));
  check('供应商模型支持多选并设置默认值', modal.includes('mm-model-selection') && modal.includes('type="checkbox"') && modal.includes('setDefaultModel'));
  check('请求头使用键值对编辑器', modal.includes('header-kv-row') && modal.includes('Header 名称') && modal.includes('Header 值'));
  check('Git 分支切换器依靠满高侧栏固定到底部', /\.sidebar\s*\{[^}]*height:\s*100%/s.test(css) && css.includes('.branch-switcher'));
  check('设置使用清晰齿轮图标', account.includes('<Settings size={18}') && account.includes('aria-label="打开设置"') && account.includes('onClick={openSettings}'));
  check('账户按钮跳转外部浏览器', account.includes('await openAccountLogin(getLoginBrowser())') && !account.includes('账户登录待接通'));
  check('快捷供应商标识复用与设置相同的组件', marks.includes("from './ProviderBrandIcon'") && marks.includes('<ProviderBrandIcon'));
  check('独立中转站使用实际名称，不再共用OneAPI内嵌图片', marks.includes('name={name ?? provider.name}') && !marks.includes('ONEAPI_ICON') && modelPanel.includes('name={name}'));
  check('支持添加多个独立中转站', modal.includes('createCustomRelay()') && modal.includes('添加供应商') && modal.includes('onClick={() => void addRelay()}') && modal.includes('deleteRelay'));
  check('HTTP 插件权限范围可解析', capability.includes('"https://*:*"') && !capability.includes('http://[::1]:*'));

  const keyring = await import('../api/keyring');
  check('业务空间密钥不按前缀误判套餐', !keyring.isBailianPlanApiKey(' sk-ws-demo') && keyring.isBailianPlanApiKey('SK-SP-demo') && !keyring.isBailianPlanApiKey('sk-normal-demo'));
  config.saveProviderOverride('qwen', { baseUrl: 'https://custom.example/v1', protocol: 'openai' });
  check('百炼优先使用显式地址且保留密钥说明', chat.includes('getModelCredential(effectiveProviderId)')
    && config.getEffectiveEndpoint('qwen', 'sk-sp-cg-model-ref:qwen') === 'https://custom.example/v1/chat/completions'
    && modal.includes('mm-key-notice'));
  check('模型中心允许套餐密钥并限制在百炼供应商', modal.includes("isBailianPlanApiKey(apiKey) && selected.id !== 'qwen'") && !modal.includes('BAILIAN_PLAN_API_KEY_ERROR'));
  check('百炼套餐密钥可出现在快捷模型选择器', !modelPanel.includes('isBailianPlanApiKey') && modelPanel.includes('isProviderConnectionComplete'));
  const saveProviderBody = modal.slice(modal.indexOf('const save = async () =>'), modal.indexOf('const save = async () =>') + 4400);
  check('保存连接配置不隐式切模型或关闭分工', !saveProviderBody.includes('modelSelectionExplicit: true') && !saveProviderBody.includes('payload: { model, providerId'));
  const composerControls = fs.readFileSync(path.join(root, 'components/ComposerControls.tsx'), 'utf8');
  check('快捷面板沿用实际生效的模型且支持恢复分工', modelPanel.includes('currentSelection.model') && modelPanel.includes('恢复多模型分工')
    && composerControls.includes('<ModelPanel selection={selection}') && chat.includes('selection={modelSelection}'));

  config.saveProviderOverride('oneapi', { baseUrl: 'https://relay.example/v1', flagshipModel: 'model-a', enabled: true });
  check('中转配置完整性要求三项同时存在', config.isProviderConnectionComplete('oneapi', true));
  config.saveProviderOverride('oneapi', { baseUrl: '' });
  check('缺少 Base URL 的中转不会进入快捷列表', !config.isProviderConnectionComplete('oneapi', true));

  const failed = checks.filter((item) => !item.pass);
  for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  if (failed.length) process.exit(1);
}

run().catch((error) => { console.error(error); process.exit(1); });
