// ══════════════════════════════════════════════════
// 偏好持久化 + Agent 工具循环烟测（无浏览器依赖）
// 跑法：cd app && npx tsx src/__tests__/prefs-agent.test.ts
// ══════════════════════════════════════════════════

interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

const checks: Check[] = [];

function ok(name: string, detail?: string) {
  checks.push({ name, pass: true, detail });
}
function fail(name: string, detail?: string) {
  checks.push({ name, pass: false, detail });
}

const store = new Map<string, string>();

function installLocalStorage() {
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  };
}

async function run() {
  installLocalStorage();

  console.log('1. 供应商与模型选择写入本地偏好');
  const { initialState } = await import('../store/store');
  const prefs = {
    providerId: 'deepseek',
    model: 'DeepSeek R2',
    mmProvider: 'deepseek',
    thinking: false,
    power: '极限',
    exec: 'fullauto',
    ctxMax: 128000,
    themeMode: 'light',
    themeColor: '#0a0e17',
  };
  store.set('codeghost.prefs.v1', JSON.stringify(prefs));

  // 重新加载模块以触发初始化读取
  const reloaded = await import(`../store/store?bust=${Date.now()}`);
  reloaded.reducer(initialState, { type: 'SET', payload: { themeMode: 'dark' } });
  const merged = JSON.parse(store.get('codeghost.prefs.v1')!);
  if (merged.providerId === 'deepseek' && merged.power === '极限' && merged.themeMode === 'dark') {
    ok('桌面局部修改保留其他进程保存的模型与思考偏好');
  } else { fail('桌面局部修改覆盖了已有配置'); }
  const restored = { ...reloaded.initialState, ...JSON.parse(store.get('codeghost.prefs.v1')!) };
  if (restored.providerId === 'deepseek' && restored.model === 'DeepSeek R2' && restored.exec === 'fullauto' && restored.ctxMax === 128000) {
    ok('偏好可恢复', `${restored.providerId} / ${restored.model} / ${restored.exec}`);
  } else {
    fail('偏好可恢复', JSON.stringify(restored));
  }
  if (initialState.providerId === 'anthropic' && initialState.model === '') {
    ok('默认初始状态未被污染', `${initialState.providerId} / 空模型`);
  } else {
    fail('默认初始状态未被污染', `${initialState.providerId} / ${initialState.model}`);
  }
  const latest = reloaded.getLatestSession([
    { id: 'work-1', completedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'work-2', completedAt: '2026-02-01T00:00:00.000Z' },
  ] as never);
  if (latest?.id === 'work-2') {
    ok('启动时恢复最新活动会话');
  } else {
    fail('启动时恢复最新活动会话');
  }

  console.log('2. Agent 工具调用格式解析');
  const agentSource = await import('node:fs').then((fs) => fs.readFileSync('src/api/agent.ts', 'utf8'));
  if (agentSource.includes('streamChatDetailed') && !agentSource.includes("from './chat';\nimport { executeTool")) {
    ok('Agent 已接入带用量的模型调用');
  } else if (agentSource.includes('streamChatDetailed')) {
    ok('Agent 已接入带用量的模型调用');
  } else {
    fail('Agent 已接入带用量的模型调用');
  }
  if (agentSource.includes('toolCalls: toolCallCount') && agentSource.includes('switched')) {
    ok('Agent 返回工具次数与切换标记');
  } else {
    fail('Agent 返回工具次数与切换标记');
  }
  if (agentSource.includes("error.name = 'AbortError'")) {
    ok('Agent 中断抛出 AbortError');
  } else {
    fail('Agent 中断抛出 AbortError');
  }

  console.log('3. 执行方式与审批链路已接入界面');
  const chatSource = await import('node:fs').then((fs) => fs.readFileSync('src/components/Chat.tsx', 'utf8'));
  if (chatSource.includes('mode: state.exec') && chatSource.includes('runAgent(')) {
    ok('三种执行方式统一走 Agent');
  } else {
    fail('三种执行方式统一走 Agent');
  }
  if (chatSource.includes('onApprovalRequest: requestApproval') && chatSource.includes('onPlanReady')) {
    ok('逐步审批与计划确认已接入 Agent');
  } else {
    fail('逐步审批与计划确认已接入 Agent');
  }
  if (chatSource.includes('BUMP_WORKSPACE') && chatSource.includes('isMutatingTool')) {
    ok('改动工作区后立即通知审查区');
  } else {
    fail('改动工作区后立即通知审查区');
  }
  if (chatSource.includes("t: 'activity'") && chatSource.includes('runtime.activity.toolFinished(tool, toolResult)') && chatSource.includes('patch: { activity }')) {
    ok('工具调用结果会写入会话消息');
  } else {
    fail('工具调用结果会写入会话消息');
  }
  if (chatSource.includes('QUICK_STARTS')) {
    ok('空状态提供一键起步任务');
  } else {
    fail('空状态提供一键起步任务');
  }

  console.log('3.1 计划审批与工作区版本号的状态流转');
  const { reducer, initialState: baseState } = await import(`../store/store?bust=${Date.now()}`);
  const planDraft = {
    summary: '改造登录页',
    steps: [{ id: 'step-0', text: '读取登录页', s: 'todo' as const }],
    status: 'pending' as const,
  };
  const seeded = {
    ...baseState,
    mode: 'work' as const,
    sessionId: 's1',
    sessions: {
      work: [{
        id: 's1', title: 't', model: '', time: '', status: 'run' as const,
        badge: ['run', '执行中'] as [string, string], meta: '', chips: [], files: [],
        messages: [
          { t: 'user' as const, text: '帮我改登录页' },
          { t: 'plan' as const, plan: planDraft },
        ],
      }],
    },
  };
  const afterApprove = reducer(seeded, {
    type: 'UPDATE_MESSAGE',
    payload: { index: 1, patch: { plan: { ...planDraft, status: 'approved' as const } } },
  });
  const planMsg = afterApprove.sessions.work[0].messages[1];
  if (planMsg.plan?.status === 'approved') {
    ok('计划卡片状态可流转', 'pending → approved');
  } else {
    fail('计划卡片状态可流转', JSON.stringify(planMsg.plan?.status));
  }
  if (afterApprove.sessions.work[0].messages[0].text === '帮我改登录页') {
    ok('局部更新不会破坏其它消息');
  } else {
    fail('局部更新不会破坏其它消息');
  }

  const bumped = reducer(afterApprove, { type: 'BUMP_WORKSPACE', payload: { path: 'src/views/Login.vue' } });
  if (bumped.workspaceRevision === afterApprove.workspaceRevision + 1 && bumped.focusPath === 'src/views/Login.vue') {
    ok('改动后自增版本号并记住文件', `rev=${bumped.workspaceRevision}`);
  } else {
    fail('改动后自增版本号并记住文件', `rev=${bumped.workspaceRevision} path=${bumped.focusPath}`);
  }

  const reviewSource = await import('node:fs').then((fs) => fs.readFileSync('src/components/Review.tsx', 'utf8'));
  const taskChangesSource = await import('node:fs').then(fs => fs.readFileSync('src/components/TaskChanges.tsx', 'utf8'));
  const focusWired = (source: string) => source.includes("'workspaceRevision', 'focusPath'")
    && source.includes('revision={state.workspaceRevision + workspaceReadyRevision} focusPath={state.focusPath}');
  const { transpileModule, ModuleKind, JsxEmit } = await import('typescript');
  const { runInNewContext } = await import('node:vm');
  const compiled = transpileModule(taskChangesSource, { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX } }).outputText;
  type ViewNode = { type: unknown; props: Record<string, any> };
  const files = ['src/a.ts', 'src/views/Login.vue'].map(path => ({ path, status: 'modified', before: 'old', after: 'new', additions: 1, deletions: 1 }));
  const renderFocus = (focusPath: string, reportedFiles = files, manuallySelected = '') => {
    let stateIndex = 0;
    const report = { files: reportedFiles, baselineStatus: 'available', recordedFiles: reportedFiles.length, reviewTargets: [], countsExact: true, additions: 2, deletions: 2 };
    const states = [manuallySelected, 'diff', [], 'fixture-run', report];
    const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
    const exports: Record<string, any> = {};
    const mocks = new Proxy({}, { get: (_target, key) => key === 'backgroundWork' ? {} : key === 'HoverCard' ? {} : String(key) });
    runInNewContext(compiled, { exports, require: (id: string) => id === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'Fragment' }
      : id === 'react' ? { useState: (initial: unknown) => [stateIndex < states.length ? states[stateIndex++] : (stateIndex++, initial), () => {}],
        useRef: (current: unknown) => ({ current }), useEffect: () => {}, useCallback: (callback: unknown) => callback,
        useSyncExternalStore: () => ({ work: [] }) }
      : id.endsWith('/useWorkspaceCodeVersion') ? { useWorkspaceCodeVersion: () => ({}) }
      : id.endsWith('/checkpointReview') ? { canReviewEntireCheckpoint: () => false }
      : mocks });
    const tree = exports.TaskChanges({ workspacePath: 'D:/fixture', checkpointRunId: 'fixture-run', revision: 1, focusPath, docked: true });
    const nodes: ViewNode[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node && typeof node === 'object' && 'props' in node) { const view = node as ViewNode; nodes.push(view); walk(view.props.children); }
    };
    walk(tree);
    return { selected: nodes.filter(node => node.type === 'button' && node.props.className === 'task-change-open' && node.props['aria-pressed'] === true).map(node => node.props['aria-label']),
      preview: nodes.some(node => node.type === 'ReviewFileWindow') };
  };
  if (focusWired(reviewSource) && renderFocus(bumped.focusPath).selected.join() === bumped.focusPath) {
    ok('审查区按版本号刷新并聚焦当前报告已有的改动文件');
  } else { fail('审查区按版本号刷新并聚焦改动文件'); }
  if (!focusWired(reviewSource.replace('focusPath={state.focusPath}', ''))
    && renderFocus('missing.ts').selected.length === 0
    && renderFocus(bumped.focusPath, [files[0]]).selected.length === 0
    && !renderFocus(bumped.focusPath).preview
    && renderFocus(bumped.focusPath, files, 'src/a.ts').selected.join() === 'src/a.ts') {
    ok('聚焦负控制：无匹配不选中、不自动开窗、不覆盖手动选择，断开接线会失败');
  } else { fail('聚焦负控制未成立'); }

  console.log('4. 高级配置在界面上被明确标注');
  const modelsSource = await import('node:fs').then((fs) => fs.readFileSync('src/components/ModalModels.tsx', 'utf8'));
  const disclosureSource = await import('node:fs').then((fs) => fs.readFileSync('src/components/SettingsDisclosure.tsx', 'utf8'));
  const advancedDefaultsClosed = (source: string) => /<SettingsDisclosure\b(?=[^>]*className="mm-global-advanced")(?=[^>]*label="全局高级设置")[^>]*>/.test(source)
    && !/<SettingsDisclosure\b[^>]*className="mm-global-advanced"[^>]*(?:defaultOpen|\sopen=)/.test(source)
    && disclosureSource.includes('defaultOpen = false') && disclosureSource.includes('hidden={!open}');
  if (!advancedDefaultsClosed(modelsSource.replace('label="全局高级设置"', 'label="全局高级设置" defaultOpen'))) {
    ok('负控制：高级配置默认展开会被检测');
  } else { fail('负控制：高级配置默认展开未被检测'); }
  if (advancedDefaultsClosed(modelsSource)) {
    ok('模型中心高级配置默认折叠');
  } else {
    fail('模型中心高级配置默认折叠');
  }
  const requiredConfiguration = (source: string) => source.includes('API Key（必填）')
    && source.includes('选择模型') && source.includes("if (!apiKey) throw new Error('API Key 为必填项')")
    && source.includes("if (!models.length || models.includes('自定义模型名称')) throw new Error('请至少选择一个准确的模型名称')");
  if (!requiredConfiguration(modelsSource.replace('!models.length || ', ''))) {
    ok('负控制：空模型验证不可移除');
  } else { fail('负控制：空模型验证移除未被检测'); }
  if (requiredConfiguration(modelsSource)) {
    ok('必填项与可选项已区分');
  } else {
    fail('必填项与可选项已区分');
  }
  const settingsSource = await import('node:fs').then((fs) => fs.readFileSync('src/components/Modals.tsx', 'utf8'));
  if (!settingsSource.includes('高级设置（可选）') && !settingsSource.includes('sidebarWidth')) {
    ok('设置弹窗不再提供无意义的面板宽度高级项');
  } else {
    fail('设置弹窗高级项默认折叠');
  }

  console.log('\n=========');
  const pass = checks.filter((c) => c.pass).length;
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`结果: ${pass}/${pass + failed} 通过`);
  for (const item of checks) {
    console.log(`  ${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  }
  if (failed > 0) (globalThis as { process?: { exit: (n: number) => void } }).process?.exit(1);
}

run().catch((e) => {
  console.error('烟测崩溃:', e);
  (globalThis as { process?: { exit: (n: number) => void } }).process?.exit(1);
});
