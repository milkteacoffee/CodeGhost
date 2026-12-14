import assert from 'node:assert/strict';

type InvokeHandler = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

let invokeHandler: InvokeHandler = async () => null;
(globalThis as typeof globalThis & { window: unknown }).window = {
  __TAURI__: {
    core: {
      invoke: (command: string, args?: Record<string, unknown>) => invokeHandler(command, args),
    },
  },
};

const { getApiKey, listConfiguredProviders, migrateFromLocalStorage, setApiKey, KeyringError } = await import('../api/keyring');

const capturedLogs: string[] = [];
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
console.error = (...values: unknown[]) => capturedLogs.push(values.map(String).join(' '));
console.warn = (...values: unknown[]) => capturedLogs.push(values.map(String).join(' '));
const assertSecretAbsent = (secret: string, ...values: unknown[]) => {
  assert.ok(values.every(value => !String(value).includes(secret)), `secret leaked: ${secret}`);
};

invokeHandler = async (command) => command === 'get_api_key' ? 'test-secret' : null;
assert.equal(await getApiKey('qwen'), 'test-secret', '正常读取返回系统凭据值');

invokeHandler = async (command) => command === 'get_api_key' ? null : null;
assert.equal(await getApiKey('qwen'), '', '原生端明确返回空值时才表示未配置');

invokeHandler = async (command) => {
  if (command === 'get_api_key') throw new Error('credential backend unavailable');
  return null;
};
await assert.rejects(
  getApiKey('qwen'),
  (error: unknown) => error instanceof KeyringError && error.operation === 'read' && error.providerId === 'qwen',
  '读取异常不会伪装成未配置',
);

let storedKey = '';
const writeCalls: string[] = [];
invokeHandler = async (command, args) => {
  writeCalls.push(command);
  if (command === 'set_api_key') {
    storedKey = String(args?.apiKey ?? '');
    return null;
  }
  if (command === 'get_api_key') return storedKey;
  return null;
};
await setApiKey('qwen', 'saved-secret');
assert.deepEqual(writeCalls, ['set_api_key', 'get_api_key'], '保存后立即从系统凭据读回校验');

invokeHandler = async (command) => command === 'get_api_key' ? 'different-secret' : null;
await assert.rejects(
  setApiKey('qwen', 'saved-secret'),
  (error: unknown) => error instanceof KeyringError && error.operation === 'verify',
  '保存后读回不一致会明确失败',
);

invokeHandler = async (command) => command === 'list_configured_providers'
  ? [{ id: 'qwen', has_key: true }, { id: 'openai', has_key: false }]
  : null;
assert.deepEqual(await listConfiguredProviders(['qwen', 'openai']), ['qwen'], '批量扫描只返回已配置供应商');

invokeHandler = async (command) => {
  if (command === 'list_configured_providers') throw new Error('credential scan unavailable');
  return null;
};
await assert.rejects(
  listConfiguredProviders(['qwen']),
  (error: unknown) => error instanceof KeyringError && error.operation === 'list',
  '批量扫描异常不会伪装成空供应商列表',
);

const readSecret = 'read-secret-token';
capturedLogs.length = 0;
invokeHandler = async (command) => {
  if (command === 'get_api_key') throw new Error(`native error: Authorization: Bearer ${readSecret}`);
  return null;
};
await assert.rejects(getApiKey('qwen'), (error: unknown) => {
  assert.ok(error instanceof KeyringError);
  assert.equal(error.operation, 'read');
  assert.equal(error.providerId, 'qwen');
  assert.match(error.message, /系统凭据读取失败/);
  assertSecretAbsent(readSecret, error.message);
  return true;
});
assertSecretAbsent(readSecret, ...capturedLogs);
assert.ok(capturedLogs.some(log => log.includes('get_api_key failed:')));

const writeSecret = 'short-write-key';
capturedLogs.length = 0;
invokeHandler = async (command) => {
  if (command === 'set_api_key') throw new Error(`native rejected ${writeSecret}`);
  return null;
};
await assert.rejects(setApiKey('qwen', writeSecret), (error: unknown) => {
  assert.ok(error instanceof KeyringError);
  assert.equal(error.operation, 'write');
  assert.equal(error.providerId, 'qwen');
  assert.match(error.message, /系统凭据保存失败/);
  assertSecretAbsent(writeSecret, error.message);
  return true;
});
assertSecretAbsent(writeSecret, ...capturedLogs);
assert.ok(capturedLogs.some(log => log.includes('set_api_key failed:')));

const readbackSecret = 'readback-secret-token';
capturedLogs.length = 0;
invokeHandler = async (command) => {
  if (command === 'set_api_key') return null;
  if (command === 'get_api_key') throw new Error(`native error: Bearer ${readbackSecret}`);
  return null;
};
await assert.rejects(setApiKey('qwen', 'submitted-key'), (error: unknown) => {
  assert.ok(error instanceof KeyringError);
  assert.equal(error.operation, 'read');
  assert.equal(error.providerId, 'qwen');
  assertSecretAbsent(readbackSecret, error.message);
  return true;
});
assertSecretAbsent(readbackSecret, ...capturedLogs);
assert.ok(capturedLogs.some(log => log.includes('get_api_key failed:')));
assert.ok(capturedLogs.some(log => log.includes('set_api_key failed:')));

const deleteSecret = 'delete-secret-token';
capturedLogs.length = 0;
invokeHandler = async (command) => {
  if (command === 'delete_api_key') throw new Error(`native error: Authorization: Bearer ${deleteSecret}`);
  return null;
};
await assert.rejects(setApiKey('qwen', ''), (error: unknown) => {
  assert.ok(error instanceof KeyringError);
  assert.equal(error.operation, 'delete');
  assert.equal(error.providerId, 'qwen');
  assertSecretAbsent(deleteSecret, error.message);
  return true;
});
assertSecretAbsent(deleteSecret, ...capturedLogs);

const listSecret = 'list-secret-token';
capturedLogs.length = 0;
invokeHandler = async (command) => {
  if (command === 'list_configured_providers') throw new Error(`native error: token=${listSecret}`);
  return null;
};
await assert.rejects(listConfiguredProviders(['qwen']), (error: unknown) => {
  assert.ok(error instanceof KeyringError);
  assert.equal(error.operation, 'list');
  assert.equal(error.providerId, undefined);
  assertSecretAbsent(listSecret, error.message);
  return true;
});
assertSecretAbsent(listSecret, ...capturedLogs);

const verificationSecret = 'verification-secret';
capturedLogs.length = 0;
invokeHandler = async (command) => command === 'get_api_key' ? 'different-secret' : null;
await assert.rejects(setApiKey('qwen', verificationSecret), (error: unknown) => {
  assert.ok(error instanceof KeyringError);
  assert.equal(error.operation, 'verify');
  assert.equal(error.providerId, 'qwen');
  assert.match(error.message, /保存后读回内容不一致/);
  assertSecretAbsent(verificationSecret, error.message);
  return true;
});
assertSecretAbsent(verificationSecret, ...capturedLogs);

const legacySecret = 'short-legacy-key';
const legacyStorage = new Map<string, string>([['codeghost.key.qwen', legacySecret]]);
(globalThis as typeof globalThis & { localStorage: unknown }).localStorage = {
  getItem: (key: string) => legacyStorage.get(key) ?? null,
  removeItem: (key: string) => { legacyStorage.delete(key); },
};
capturedLogs.length = 0;
invokeHandler = async (command) => {
  if (command === 'get_api_key') return null;
  if (command === 'set_api_key') throw new Error(`native rejected ${legacySecret}`);
  return null;
};
assert.deepEqual(await migrateFromLocalStorage(['qwen']), { migrated: 0, failed: 1 });
assert.equal(legacyStorage.get('codeghost.key.qwen'), legacySecret, '失败迁移必须保留旧密钥');
assertSecretAbsent(legacySecret, ...capturedLogs);
assert.ok(capturedLogs.some(log => log.includes('迁移失败: qwen')));

console.error = originalConsoleError;
console.warn = originalConsoleWarn;
console.log('系统凭据读写、迁移、错误脱敏与错误区分测试通过');
