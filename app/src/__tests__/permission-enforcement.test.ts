/**
 * 权限策略在真实 agent 工具循环中的生效验证。
 * 用一个假 provider 让模型发起 `exec_command(rm -rf /)`，断言它被 deny 拦截、
 * 未触发任何原生调用，且模型收到的是策略原因而不是笼统的「未授权」。
 *
 * 注意：mock 必须在动态 import agent 之前就位，模块顶层的静态 import 会先执行。
 */
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

let execReachedNative = false;
const invoke = async (command: string) => {
  if (command === 'exec_command') {
    execReachedNative = true;
    return { success: true, stdout: '', stderr: '', exit_code: 0 };
  }
  if (command === 'get_api_key') return 'test-key';
  if (command === 'path_exists') return true;
  if (command === 'read_file') return 'file body';
  return { success: true, data: 'D:/tmp-ws' };
};
(globalThis as any).window = { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } } };
(globalThis as any).window.__TAURI_INTERNALS__ = { invoke };

let round = 0;
(globalThis as any).fetch = async () => {
  round += 1;
  const payload = round <= 2
    ? {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: `c${round}`,
            function: { name: 'exec_command', arguments: JSON.stringify({ command: 'rm -rf /', args: [], cwd: '.', verification: false }) },
          }],
        },
      }],
    }
    : { choices: [{ delta: { content: '危险操作已被权限策略阻止，任务终止。' } }] };
  return new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { runAgent } = await import('../api/agent');
const { EMPTY_POLICY, evaluatePolicy, parsePermissionPolicy } = await import('../api/permissionPolicy');

const policy = parsePermissionPolicy(JSON.stringify({
  version: 1,
  deny: ['exec_command(command:rm -rf*)'],
  allow: [],
  ask: [],
}));

const results: Array<{ name: string; success: boolean; error?: string }> = [];
await runAgent('清理一下', {
  providerId: 'qwen',
  model: 'primary',
  apiKey: 'test-key',
  mode: 'fullauto',
  workspacePath: 'D:/tmp-ws',
  permissionPolicy: policy,
  onToolCall: (call, result) => results.push({ name: call.name, success: result.success, error: result.error }),
}).catch(() => undefined);

const blocked = results.find(item => item.name === 'exec_command');
assert(blocked, '危险命令应出现在工具结果里（被拦截并回传给模型）');
assert.equal(blocked.success, false, '被策略拒绝的命令必须是失败结果');
assert.match(String(blocked.error), /权限策略禁止/, '错误信息应点明策略来源');
assert.match(String(blocked.error), /不可被自动模式绕过/, '应说明不可绕过');
assert.equal(execReachedNative, false, '原生层绝不能收到该命令');

// 交叉验证：空策略的默认语义必须是「需确认」，绝不能是「放行」。
assert.equal(evaluatePolicy(EMPTY_POLICY, { name: 'exec_command', command: 'rm -rf /' }).decision, 'ask');
assert.equal(evaluatePolicy(EMPTY_POLICY, { name: 'delete_file', path: '.git/config' }).decision, 'ask');

console.log('权限策略接入 agent 循环测试通过：deny 硬拦截、原生层零触达、空策略回落为需确认');
