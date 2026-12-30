import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const icons = readFileSync('src/components/Icons.tsx', 'utf8');
assert(icons.includes("'i-neuron': BrainCircuit"), '共用图标注册神经元');
for (const file of ['CommandPalette', 'ModelPanel']) {
  const source = readFileSync(`src/components/${file}.tsx`, 'utf8');
  assert(source.includes('i-neuron'), `${file} 的模型入口使用神经元图标`);
  assert(!source.includes('i-cloud'), `${file} 不再用云朵代表模型配置`);
}
const modelPanel = readFileSync('src/components/ModelPanel.tsx', 'utf8');
assert(modelPanel.includes('noConnectedProviders ? (')
  && modelPanel.includes('还没有连接模型')
  && modelPanel.includes('连接后即可选择模型并开始使用'), '没有可用连接时展示模型连接入口');
assert(modelPanel.includes('Tooltip label="连接模型" description="在设置中手动填写密钥、选择模型并配置协议。"')
  && modelPanel.includes('onClick={openModelCenter}')
  && modelPanel.includes('payload: { modelPanelOpen: false, modalModels: true }'), '空态连接入口通过兼容动作打开模型设置');
const topbar = readFileSync('src/components/TopBar.tsx', 'utf8');
const store = readFileSync('src/store/store.tsx', 'utf8');
assert(!topbar.includes('打开模型中心'), '顶部不保留独立模型中心入口');
assert(store.includes("modalModels: false, modalSettings: true, settingsInitialTab: 'models'"), '所有兼容模型入口统一进入设置模型分类');
assert(modelPanel.includes('{!noConnectedProviders && <div className="mp-foot">'), '空态隐藏重复的底部连接入口');
console.log('模型中心入口一致性与空态引导测试通过');
