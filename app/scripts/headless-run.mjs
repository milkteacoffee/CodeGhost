/**
 * headless 一次性运行的 Node 启动器。
 *
 * 职责边界（与 Rust 侧 cli.rs 的分工）：
 * - Rust：解析命令行、校验工作目录、仅通过子进程 stdin 传入 HeadlessRequest。
 * - 本启动器：读取该请求，垫好 Tauri 运行时环境，驱动真实 Agent，把结果写回 stdout。
 *
 * 用法（由 `codeghost run` 自动拉起，也可单独调试）：
 *   node scripts/headless-run.mjs --request '<HeadlessRequest JSON>'
 *   echo '<HeadlessRequest JSON>' | node scripts/headless-run.mjs
 *   node scripts/headless-run.mjs --bridge-check      # 只自检命令桥
 *
 * 退出码：0 成功、1 任务不完整、2 参数/启动器环境错误、3 配置错误、4 供应商错误、5 宿主中断、6 内部错误或收尾保存失败。
 */
import { createRequire } from 'node:module';
import { installNodeRuntime } from './node-command-bridge.mjs';
import { readHeadlessRequest } from './headless-request.mjs';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(HERE, '..');

/**
 * 垫出 Agent 需要的全局环境。
 *
 * 关键点：`invoke` 指向 Node 命令桥，而不是真实 Tauri runtime。
 * 只读任务下桥会拒绝写操作，因此这里不需要额外的权限判断。
 */
export function installGlobals(workspace, allowWrite, gitQueryOptions = {}) {
  const { invoke } = installNodeRuntime(workspace, allowWrite, gitQueryOptions);
  const storage = new Map();
  const nativeKv = new Map();
  const listeners = new Map();

  const runtime = {
    invoke: async (command, args) => {
      const key = args?.key;
      if (command.startsWith('persistent_kv_')) {
        if (!['persistent_kv_list', 'persistent_kv_migrate_secrets'].includes(command)
          && (typeof key !== 'string' || !key.startsWith('codeghost.') || key.startsWith('codeghost.key.') || !/^[a-zA-Z0-9._-]{1,160}$/.test(key))) throw new Error('应用存储键无效');
        if (typeof args?.value === 'string' && Buffer.byteLength(args.value) > 8 * 1024 * 1024) throw new Error('存储内容超过 8 MiB 安全上限');
        if (command === 'persistent_kv_get') return nativeKv.get(key) ?? null;
        if (command === 'persistent_kv_set') { nativeKv.set(key, args.value); return; }
        if (command === 'persistent_kv_remove') { nativeKv.delete(key); return; }
        if (command === 'persistent_kv_list') return [...nativeKv].map(([key, value]) => ({ key, value }));
        if (command === 'persistent_kv_migrate_secrets') return 0;
        if (command === 'persistent_kv_compare_exchange') {
          const currentValue = nativeKv.get(key) ?? null;
          if (currentValue !== args.expected) return { swapped: false, currentValue };
          if (args.value === null) nativeKv.delete(key); else nativeKv.set(key, args.value);
          return { swapped: true, currentValue: args.value };
        }
      }
      if (command === 'history_request') throw new Error('当前一次性Node兼容CLI不提供持久历史或项目事实，请使用原生CLI或桌面入口');
      return invoke(command, args);
    },
  };

  globalThis.window = {
    __TAURI_INTERNALS__: runtime,
    __TAURI__: { core: { invoke: runtime.invoke } },
    // 让 chat.ts / curlTransport.ts 走 Node 的 fetch 通道，而不是 Tauri HTTP 插件。
    __CODEGHOST_TEST__: false,
    __CODEGHOST_HEADLESS__: true,
    __CODEGHOST_EPHEMERAL_HISTORY__: true,
    dispatchEvent: event => {
      const handlers = listeners.get(event?.type) ?? [];
      for (const handler of handlers) {
        try { handler(event); } catch { /* 监听器异常不应中断 Agent */ }
      }
      return true;
    },
    addEventListener: (type, handler) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    removeEventListener: (type, handler) => {
      const handlers = listeners.get(type);
      if (!handlers) return;
      const index = handlers.indexOf(handler);
      if (index >= 0) handlers.splice(index, 1);
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: key => { storage.delete(key); },
      clear: () => storage.clear(),
      key: index => [...storage.keys()][index] ?? null,
      get length() { return storage.size; },
    },
  };
  globalThis.__TAURI_INTERNALS__ = runtime;
  globalThis.localStorage = globalThis.window.localStorage;
  // Agent 会在多处读取 navigator / document 判断运行环境，给出最小可用形态。
  if (!globalThis.navigator) globalThis.navigator = { userAgent: `CodeGhost-Headless/${process.version}`, platform: process.platform };
  if (!globalThis.document) globalThis.document = { addEventListener: () => undefined, removeEventListener: () => undefined };

  return { runtime };
}

/**
 * 用 tsx 的动态能力加载 TypeScript 模块。
 * 直接 import `.ts` 在 Node 里会失败，因此走 tsx 的 esm loader 注册。
 */
async function loadTsModule(relativePath) {
  const require = createRequire(import.meta.url);
  // tsx 提供 register()，注册后即可 import .ts。
  const tsx = require('tsx/esm/api');
  tsx.register();
  const target = pathToFileURL(join(APP_ROOT, relativePath)).href;
  return import(target);
}

/** 命令桥自检：确认核心命令可用，且越界访问被拒绝。 */
async function bridgeCheck() {
  const workspace = process.cwd().replace(/\\/g, '/');
  const { createCommandBridge } = await import('./node-command-bridge.mjs');
  const bridge = createCommandBridge({ workspace, allowWrite: false });
  const failures = [];

  const cwd = await bridge.invoke('get_cwd');
  if (cwd.data !== workspace) failures.push(`get_cwd 返回 ${cwd.data}，期望 ${workspace}`);

  const env = await bridge.invoke('get_runtime_environment');
  if (!env.data?.os) failures.push('get_runtime_environment 缺少 os');

  // 越界必须被拒绝，而不是静默读到内容。
  try {
    const escaped = await bridge.invoke('read_file', { path: '../../../etc/hosts' });
    if (escaped.success !== false) failures.push('越界路径未被拒绝');
  } catch (error) {
    if (!String(error.message).includes('越界')) failures.push(`越界错误信息不明确：${error.message}`);
  }

  // 只读模式下写操作必须被拒绝。
  const write = await bridge.invoke('write_file', { path: 'probe.txt', content: 'x' });
  if (write.success !== false) failures.push('只读模式下 write_file 未被拒绝');

  // 未实现命令必须显式报错，不能静默返回 undefined。
  try {
    await bridge.invoke('totally_unknown_command');
    failures.push('未知命令未报错');
  } catch (error) {
    if (!String(error.message).includes('尚未实现')) failures.push(`未知命令错误信息不明确：${error.message}`);
  }

  // GUI 专属命令必须给出可读原因。
  try {
    await bridge.invoke('open_external_https_url', { url: 'https://example.com' });
    failures.push('GUI 专属命令未报错');
  } catch (error) {
    if (!String(error.message).includes('图形界面')) failures.push(`GUI 命令错误信息不明确：${error.message}`);
  }

  if (failures.length) {
    console.error('命令桥自检失败：');
    for (const item of failures) console.error(`  - ${item}`);
    process.exit(2);
  }
  console.log(`命令桥自检通过（工作区 ${workspace}）`);
  return 0;
}

/** 一次运行独立的宿主信号；重复中断幂等，finally 移除所有监听。 */
export function createHeadlessCancellation(source = process) {
  const controller = new AbortController();
  const onInterrupt = () => controller.abort(new Error('headless 任务已由宿主 SIGINT 中断'));
  const onTerminate = () => controller.abort(new Error('headless 任务已由宿主 SIGTERM 中断'));
  source.on('SIGINT', onInterrupt);
  source.on('SIGTERM', onTerminate);
  return {
    signal: controller.signal,
    dispose() {
      source.removeListener('SIGINT', onInterrupt);
      source.removeListener('SIGTERM', onTerminate);
    },
  };
}

/** 生产启动器与隔离测试共用：同一任务信号同时交给 Agent 和只读 Git 宿主。 */
export async function runHeadlessRequest(request, options = {}) {
  const cancellation = createHeadlessCancellation(options.signalSource ?? process);
  try {
    const { executeHeadless, formatStreamEvent } = await loadTsModule('src/api/headless.ts');
    const { parseGitStopFailure, stopFollowupFailure } = await loadTsModule('src/api/executionFailure.ts');
    installGlobals(request.workspace, request.allowWrite, { gitQuerySignal: cancellation.signal });
    let terminalEmitted = false;
    const emit = event => {
      if (event.type === 'result') terminalEmitted = true;
      if (options.onEvent) options.onEvent(event);
      else if (request.outputFormat === 'stream-json') process.stdout.write(formatStreamEvent(event));
      else if (event.type === 'notice') process.stderr.write(`[${event.kind ?? 'info'}] ${event.message}\n`);
    };
    const { signalSource: _signalSource, onEvent: _onEvent, ...executionOptions } = options;
    const result = await executeHeadless(request, {
      ...executionOptions,
      sanitizeProviderErrors: true,
      resolveModel: options.resolveModel ?? (() => ({
        providerId: process.env.CODEGHOST_PROVIDER ?? '',
        model: request.model ?? process.env.CODEGHOST_MODEL ?? '',
        apiKey: process.env.CODEGHOST_API_KEY,
      })),
      signal: cancellation.signal,
      onEvent: emit,
    });
    // executeHeadless 的异常路径只有 error；流调用方仍需唯一终态 result。
    if (!terminalEmitted) {
      const terminal = { type: 'result', at: new Date().toISOString(),
        success: result.success, text: result.text, payload: result.payload, exitCode: result.exitCode };
      const stopFailure = result.payload.failureKind === 'stop_unconfirmed' ? parseGitStopFailure(result.payload.stopFailure) : undefined;
      if (stopFailure) {
        try { emit(structuredClone(terminal)); result.payload.stopResultEventDelivered = true; }
        catch (eventError) {
          // 回调可能已经部分写出：不重试、不生成第二个终态，不冒充交付成功。
          result.payload.stopResultEventDelivered = false;
          result.payload.stopFollowupFailures = [...(result.payload.stopFollowupFailures ?? []),
            stopFollowupFailure('result_event', eventError)];
        }
      } else emit(terminal);
    }
    return result;
  } finally {
    cancellation.dispose();
  }
}

async function main() {
  if (process.argv.includes('--bridge-check')) return bridgeCheck();

  const raw = await readHeadlessRequest();
  if (!raw) {
    console.error('用法：node scripts/headless-run.mjs --request <HeadlessRequest JSON>');
    return 2;
  }

  const { parseHeadlessRequest, formatHeadlessOutput } = await loadTsModule('src/api/headless.ts');

  let request;
  try {
    request = parseHeadlessRequest(raw);
  } catch (error) {
    console.error(`无法解析任务请求：${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  // 提前检查模型配置：headless 不从系统凭据读取密钥，
  // 缺配置时给出明确指引，而不是让 Agent 跑到一半才报「凭据读取失败」。
  if (!process.env.CODEGHOST_API_KEY) {
    console.error(
      '未找到 API Key。headless 模式从环境变量读取模型凭据，请先设置：\n'
      + '  CODEGHOST_API_KEY       通用密钥\n'
      + '  CODEGHOST_PROVIDER      供应商 ID（如 deepseek、openai）\n'
      + '  CODEGHOST_MODEL         模型名（可选，也可用 --model 指定）\n'
      + '例如：CODEGHOST_API_KEY=sk-xxx CODEGHOST_PROVIDER=deepseek CODEGHOST_MODEL=deepseek-chat codeghost run -p "..."',
    );
    return 2;
  }

  const result = await runHeadlessRequest(request);

  if (request.outputFormat !== 'stream-json') {
    process.stdout.write(formatHeadlessOutput(request.outputFormat, result));
  }
  return result.exitCode;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main()
    .then(code => process.exit(code))
    .catch(error => {
      console.error(`headless 运行失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      process.exit(2);
    });
}
