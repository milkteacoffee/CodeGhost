// 真实 Shell / Chat / 模型设置的隔离入口；策略与存储故障均为合成数据。
import './workbench-readability.browser';
import { setLocalModelsOnly } from '../api/dataFlow';
import { persistentStorage } from '../api/persistentKv';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfig';

saveProviderOverride('oneapi-form-fixture', { enabled: true, displayName: '合成中转站', baseUrl: 'https://relay.example.test/v1',
  models: ['synthetic-long-model-name-for-desktop-layout', 'gpt-4o', 'claude-sonnet-fixture', 'gpt-image-1'],
  flagshipModel: 'synthetic-long-model-name-for-desktop-layout' });
let writesFail = false;
const invoke = window.__TAURI_INTERNALS__!.invoke;
window.__TAURI_INTERNALS__!.invoke = async (command, args) => {
  if (writesFail && command === 'persistent_kv_compare_exchange' && args?.key === 'codeghost.model-egress.v1') throw new Error('合成存储拒绝');
  if (command === 'get_api_key' && args?.providerId === 'oneapi-form-fixture') return 'synthetic-ui-only-key' as never;
  if (command === 'set_api_key') {
    if (args?.providerId !== 'oneapi-form-fixture' || args.apiKey !== 'synthetic-ui-only-key') throw Error('拒绝非合成凭据');
    return null as never;
  }
  return invoke(command, args);
};
window.__TAURI__!.core.invoke = window.__TAURI_INTERNALS__!.invoke;

const write = persistentStorage.setItem;
Object.assign(window, { modelSettingsFixture: {
  savedModel: () => getProviderOverride('oneapi-form-fixture').flagshipModel,
  policy: setLocalModelsOnly,
  failWrite(fail: boolean) {
    writesFail = fail;
    persistentStorage.setItem = (key, value) => {
      if (fail && key === 'codeghost.model-egress.v1') throw new Error('合成存储拒绝');
      write(key, value);
    };
  },
} });
