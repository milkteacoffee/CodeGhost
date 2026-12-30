/**
 * headless 一次性运行测试：请求解析、工具白名单、事件流、输出格式、失败回滚信息。
 * 用注入的假 runAgent 替代真实模型调用。
 */
const storage = new Map<string, string>();
const checkpointCalls: Array<Record<string, unknown>> = [];
let rollbackLease = false;
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => { storage.clear(); },
};
(globalThis as unknown as { window: unknown }).window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args?: Record<string, unknown>) => {
      if (command === 'history_request' && args?.operation === 'facts_active') return { items: [], total: 0 };
      if (command === 'create_checkpoint') { checkpointCalls.push(args!); return { runId: 'ck-test', createdAt: new Date().toISOString(), label: 'headless 任务开始前', fileCount: 0, totalBytes: 0 }; }
      if (command === 'workspace_lock_acquire' && args?.path === 'd:/repo' && args.readOnly === false) {
        rollbackLease = true;
        return 'rollback-lease';
      }
      if (command === 'workspace_lock_release' && args?.leaseId === 'rollback-lease') rollbackLease = false;
      if (command === 'restore_checkpoint' && rollbackLease) return { runId: 'ck-test', restored: ['src/a.ts'], removed: ['src/new.ts'], unchanged: [] };
      return null;
    },
  },
};
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
  (globalThis as unknown as { window: { __TAURI_INTERNALS__: unknown } }).window.__TAURI_INTERNALS__;
// Node 22 的全局 crypto 已提供 randomUUID，无需垫片。

const {
  HEADLESS_READ_ONLY_TOOLS, HEADLESS_WRITE_TOOLS, executeHeadless, formatHeadlessOutput,
  formatStreamEvent, parseHeadlessRequest, rollbackHeadless, toolsForHeadless, toHeadlessPayload,
} = await import('../api/headless');
type HeadlessEvent = import('../api/headless').HeadlessEvent;

let failures = 0;
const check = (name: string, condition: boolean, detail = '') => {
  if (condition) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail ? ` → ${detail}` : ''}`);
};

console.log('== 1. 请求解析 ==');
const base = parseHeadlessRequest(JSON.stringify({ prompt: '解释代码', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false }));
check('解析 prompt', base.prompt === '解释代码');
check('解析 workspace', base.workspace === 'D:/repo');
check('解析 outputFormat', base.outputFormat === 'json');
check('allowWrite 为 false', base.allowWrite === false);
check('未知格式回落 text', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w', outputFormat: 'yaml' })).outputFormat === 'text');
check('缺省格式为 text', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w' })).outputFormat === 'text');
check('allowWrite 非 true 视为 false', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w', allowWrite: 'yes' })).allowWrite === false);
check('maxRounds 非正数被忽略', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w', maxRounds: 0 })).maxRounds === undefined);
check('maxRounds 小数被取整', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w', maxRounds: 7.9 })).maxRounds === 7);
check('model 空白视为未指定', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w', model: '  ' })).model === undefined);
check('stream-json 可解析', parseHeadlessRequest(JSON.stringify({ prompt: 'p', workspace: 'w', outputFormat: 'stream-json' })).outputFormat === 'stream-json');
check('非法 JSON 抛错', (() => { try { parseHeadlessRequest('not json'); return false; } catch { return true; } })());
check('数组请求抛错', (() => { try { parseHeadlessRequest('[]'); return false; } catch { return true; } })());
check('缺 prompt 抛错', (() => { try { parseHeadlessRequest(JSON.stringify({ workspace: 'w' })); return false; } catch { return true; } })());
check('缺 workspace 抛错', (() => { try { parseHeadlessRequest(JSON.stringify({ prompt: 'p' })); return false; } catch { return true; } })());
check('空白 prompt 抛错', (() => { try { parseHeadlessRequest(JSON.stringify({ prompt: '   ', workspace: 'w' })); return false; } catch { return true; } })());

console.log('== 2. 工具白名单 ==');
check('只读模式不含写文件工具', !toolsForHeadless({ allowWrite: false }).includes('write_file'));
check('只读模式不含删除工具', !toolsForHeadless({ allowWrite: false }).includes('delete_file'));
check('只读模式不含命令执行', !toolsForHeadless({ allowWrite: false }).includes('exec_command'));
check('只读模式含读文件', HEADLESS_READ_ONLY_TOOLS.includes('read_file'));
check('只读模式含联网搜索', HEADLESS_READ_ONLY_TOOLS.includes('web_search'));
check('只读模式含工具链探测', HEADLESS_READ_ONLY_TOOLS.includes('detect_toolchains'));
check('只读模式含独立审查', HEADLESS_READ_ONLY_TOOLS.includes('review_changes'));
check('读写模式均含 Git 文件清单', toolsForHeadless({ allowWrite: false }).includes('git_list_files')
  && toolsForHeadless({ allowWrite: true }).includes('git_list_files'));
check('读写模式均含 Git 分支清单', toolsForHeadless({ allowWrite: false }).includes('git_list_branches')
  && toolsForHeadless({ allowWrite: true }).includes('git_list_branches'));
check('读写模式均含 Git 提交历史', toolsForHeadless({ allowWrite: false }).includes('git_list_commits')
  && toolsForHeadless({ allowWrite: true }).includes('git_list_commits'));
check('写模式含 write_file', toolsForHeadless({ allowWrite: true }).includes('write_file'));
check('写模式含 exec_command', HEADLESS_WRITE_TOOLS.includes('exec_command'));
check('写模式含 git_init', toolsForHeadless({ allowWrite: true }).includes('git_init'));
check('只读模式不含 git_init', !toolsForHeadless({ allowWrite: false }).includes('git_init'));
check('写模式含 git_stage_file', HEADLESS_WRITE_TOOLS.includes('git_stage_file'));
check('只读模式不含 git_stage_file', !HEADLESS_READ_ONLY_TOOLS.includes('git_stage_file'));
check('写模式含 git_commit', toolsForHeadless({ allowWrite: true }).includes('git_commit'));
check('只读模式不含 git_commit', !toolsForHeadless({ allowWrite: false }).includes('git_commit'));
check('写模式保留独立审查', toolsForHeadless({ allowWrite: true }).includes('review_changes'));
check('写模式是只读超集', toolsForHeadless({ allowWrite: true }).length > toolsForHeadless({ allowWrite: false }).length);
check('返回的是副本不含共享引用', (() => {
  const list = toolsForHeadless({ allowWrite: true });
  list.push('bogus');
  return !HEADLESS_WRITE_TOOLS.includes('bogus');
})());

console.log('== 3. 执行与事件 ==');
let seenOptions: Record<string, unknown> | undefined;
const fakeRun = async (_prompt: string, options: Record<string, unknown>) => {
  seenOptions = options;
  return ({
    text: '完成了任务', thinking: '', providerId: 'p1', model: 'm1',
    usage: { inputTokens: 10, outputTokens: 20, estimated: false },
    usageByRoute: [{ providerId: 'p1', model: 'm1', phase: 'executor', inputTokens: 10, outputTokens: 20 }],
    contextTokens: 100, switched: false, toolCalls: 1, rejectedCalls: 0, mutated: false,
    _seenOptions: options,
  }) as never;
};

const events: HeadlessEvent[] = [];
const ok = await executeHeadless(
  { prompt: '任务', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
  { run: fakeRun, checkpoint: false, onEvent: event => events.push(event) },
);
check('执行成功', ok.success && ok.exitCode === 0, ok.text);
check('headless 传递独立审查工具', Array.isArray(seenOptions?.allowedTools) && (seenOptions.allowedTools as string[]).includes('review_changes'));
check('只读headless不自动执行编辑后验证', seenOptions?.autoVerifyAfterEdits === false);
check('只读headless明确传递原生宿主权限上限', seenOptions?.hostReadOnly === true);
check('文本回传', ok.text === '完成了任务');
check('payload 含 usage', (ok.payload.usage as Record<string, unknown>).outputTokens === 20);
check('payload 记录 writeAllowed', ok.payload.writeAllowed === false);
check('发出 start 事件', events.some(event => event.type === 'start'));
check('发出 result 事件', events.some(event => event.type === 'result'));
check('发出 usage 事件', events.some(event => event.type === 'usage'));
check('每个事件都有时间戳', events.every(event => typeof event.at === 'string' && event.at.length > 0));

await executeHeadless({ prompt: '任务', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
  { run: fakeRun, checkpoint: false, ideAgentProfile: { reasoningLevel: '高' }, ideReasoning: { level: undefined } });
check('IDE明确关闭思考覆盖Agent默认档位', seenOptions?.reasoningLevel === undefined);
await executeHeadless({ prompt: '任务', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
  { run: fakeRun, checkpoint: false, ideAgentProfile: { reasoningLevel: '低' }, ideReasoning: { level: '超高' } });
check('IDE显式思考档位进入共享Agent入口', seenOptions?.reasoningLevel === '超高');

const failed = await executeHeadless(
  { prompt: '任务', workspace: 'D:/repo', outputFormat: 'text', allowWrite: false },
  { run: async () => { throw new Error('模型不可用'); }, checkpoint: false, onEvent: event => events.push(event) },
);
check('未分类执行异常返回内部错误码 6', failed.exitCode === 6 && !failed.success);
check('失败保留错误信息', failed.payload.error === '模型不可用');
check('失败发出 error 事件', events.some(event => event.type === 'error' && event.message === '模型不可用'));

console.log('== 4. 写模式的检查点 ==');
const writeRun = await executeHeadless(
  { prompt: '改文件', workspace: 'D:/repo', outputFormat: 'json', allowWrite: true },
  { run: fakeRun, onEvent: () => undefined, listCheckpointTargets: async () => ['src/a.ts', 'src/b.ts'] },
);
check('写模式在 payload 中带上 checkpointId', writeRun.payload.checkpointId === 'ck-test');
check('写模式默认启用与桌面一致的编辑后验证', seenOptions?.autoVerifyAfterEdits === true);
check('写模式不误标为只读宿主', seenOptions?.hostReadOnly === false);
const previous = (await import('./sessionTurnFixture')).sessionTurnFixture();
const childRun = await executeHeadless(
  { prompt: '切目录继续', workspace: 'D:/repo/src', outputFormat: 'json', allowWrite: true },
  { session: { ...previous, workspacePath: 'D:/repo', projectRootPath: 'D:/repo' },
    listCheckpointTargets: async () => ['a.ts'], run: async (prompt, options) => {
      options.onCheckpoint?.({ runId: 'ck-latest', createdAt: '', label: '最新写入', fileCount: 1, totalBytes: 1 });
      return fakeRun(prompt, options);
    } },
);
check('子目录检查点保存在稳定根', checkpointCalls.at(-1)?.workspacePath === 'D:/repo');
// createCheckpoint 的原生协议统一为相对稳定根的路径，不能期待已经被封装规范化前的绝对路径。
check('子目录相对快照目标不重解释为根目录文件', JSON.stringify(checkpointCalls.at(-1)?.paths) === '["src/a.ts"]');
check('返回和历史采用本轮最新检查点', childRun.payload.checkpointId === 'ck-latest'
  && (childRun.payload.session as typeof previous).messages.at(-1)?.checkpointRunId === 'ck-latest');
check('历史分别保留快照根与实际工作目录', (childRun.payload.session as typeof previous).messages.at(-1)?.checkpointWorkspacePath === 'D:/repo'
  && (childRun.payload.session as typeof previous).messages.at(-1)?.taskWorkspacePath === 'D:/repo/src');
const { persistentStorage } = await import('../api/persistentKv');
const originalSettings = persistentStorage.getItem('codeghost.agent-settings.v1');
try {
  persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ autoVerifyAfterEdits: false }));
  await executeHeadless(
    { prompt: '改文件', workspace: 'D:/repo', outputFormat: 'json', allowWrite: true },
    { run: fakeRun, checkpoint: false },
  );
  check('写模式尊重明确关闭的自动验证偏好', seenOptions?.autoVerifyAfterEdits === false);
} finally {
  if (originalSettings === null) persistentStorage.removeItem('codeghost.agent-settings.v1');
  else persistentStorage.setItem('codeghost.agent-settings.v1', originalSettings);
}

// 拿不到文件清单时必须明确告警，而不是假装已有回滚能力。
const noTargets = await executeHeadless(
  { prompt: '改文件', workspace: 'D:/repo', outputFormat: 'json', allowWrite: true },
  { run: fakeRun, onEvent: event => events.push(event), listCheckpointTargets: async () => [] },
);
check('无可用文件时不建检查点', noTargets.payload.checkpointId === undefined);
check('无可用文件时发出告警', events.some(event => event.type === 'error' && String(event.message).includes('不可自动撤销')));

const readRun = await executeHeadless(
  { prompt: '看文件', workspace: 'D:/repo', outputFormat: 'json', allowWrite: false },
  { run: fakeRun, onEvent: () => undefined },
);
check('只读模式不建检查点', readRun.payload.checkpointId === undefined);

console.log('== 4b. 检查点准备阶段取消 ==');
for (const stage of ['targets', 'targets-failure', 'created'] as const) {
  const controller = new AbortController();
  let runs = 0;
  const cancelEvents: HeadlessEvent[] = [];
  const originalInvoke = (globalThis as any).window.__TAURI_INTERNALS__.invoke;
  try {
    if (stage === 'created') {
      (globalThis as any).window.__TAURI_INTERNALS__.invoke = async (command: string, args: unknown) => {
        const response = await originalInvoke(command, args);
        if (command === 'create_checkpoint') controller.abort(new Error('检查点创建后取消'));
        return response;
      };
    }
    const canceled = await executeHeadless(
      { prompt: '取消准备', workspace: 'D:/repo', outputFormat: 'json', allowWrite: true },
      { signal: controller.signal, onEvent: event => cancelEvents.push(event),
        run: async () => { runs += 1; return fakeRun('', {}); },
        listCheckpointTargets: async () => {
          if (stage !== 'created') controller.abort(new Error('目标清单取消'));
          if (stage === 'targets-failure') throw new Error('目标查询失败且已取消');
          return ['src/a.ts'];
        } },
    );
    check(`${stage} 取消返回 exitCode=5 且不进入模型`, !canceled.success && canceled.exitCode === 5 && runs === 0);
    check(`${stage} 取消不冒充不可撤销告警`, !cancelEvents.some(event => String(event.message).includes('不可自动撤销')));
    if (stage === 'created') check('创建后取消保留真实返回的 checkpointId', canceled.payload.checkpointId === 'ck-test');
  } finally {
    (globalThis as any).window.__TAURI_INTERNALS__.invoke = originalInvoke;
  }
}

console.log('== 5. 输出格式 ==');
const jsonOut = formatHeadlessOutput('json', ok);
check('json 输出可解析', (() => { try { JSON.parse(jsonOut); return true; } catch { return false; } })());
check('json 输出以换行结尾', jsonOut.endsWith('\n'));
check('text 输出为纯文本', formatHeadlessOutput('text', ok) === '完成了任务\n');
check('text 空结果不产生空行', formatHeadlessOutput('text', { success: true, text: '', payload: {}, exitCode: 0 }) === '');
const streamOut = formatHeadlessOutput('stream-json', ok);
check('stream-json 单行可解析', (() => {
  const lines = streamOut.trim().split('\n');
  return lines.length === 1 && JSON.parse(lines[0]).type === 'result';
})());
check('stream 事件序列化带换行', formatStreamEvent({ type: 'text', at: 'now', text: 'a' }).endsWith('\n'));

console.log('== 6. 回滚 ==');
const rolled = await rollbackHeadless('D:/repo', 'ck-test');
await (await import('../api/workspaceAdmission')).flushNativeWorkspaceLock();
check('回滚结束释放工作区写租约', !rollbackLease);
check('回滚返回被改动文件', rolled.includes('src/a.ts') && rolled.includes('src/new.ts'));

const payload = toHeadlessPayload({ prompt: 'p', workspace: 'w', outputFormat: 'json', allowWrite: false }, {
  text: 't', providerId: 'p', model: 'm', usage: { inputTokens: 1, outputTokens: 2, estimated: true },
  usageByRoute: [], contextTokens: 0, switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false, thinking: '',
} as never, 't');
check('payload usage.estimated 被透传', (payload.usage as Record<string, unknown>).estimated === true);
check('payload 不含 checkpointId（未传）', payload.checkpointId === undefined);

if (failures) {
  console.error(`\nheadless 测试失败 ${failures} 项`);
  process.exit(1);
}
console.log('\nheadless 测试通过：请求解析、工具白名单、事件流、输出格式、回滚');
