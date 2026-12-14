import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import * as preferences from '../src/api/workspacePreferences.ts';
import { selectSessionDirectory, sessionProjectRoot } from '../src/api/sessionProjectBinding.ts';
import { expandSlashCommandFromCommands, listSlashCommands } from '../src/api/commands.ts';
import { createBackgroundWorkStore } from '../src/api/backgroundWork.ts';
import { normalizeTaskExecution } from '../src/api/taskExecutionConfig.ts';
import { hasModelAccess } from '../src/api/providerConfig.ts';
import { appendLocalFileReference, splitFileReferences } from '../src/api/localFileBrowser.ts';
import { executionPreferenceOptions } from '../src/api/executionPreferences.ts';

const source = fs.readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function declaration(name) {
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node.initializer;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  return found;
}
function executable(name) {
  const node = declaration(name);
  if (!node) return '';
  let text = node.getText(ast);
  if (name === 'send') {
    // 执行真实发送前置代码，在模型/Agent 启动之前停止，保留原 finally。
    const outer = node.body.statements.findLast(ts.isTryStatement);
    const boundary = outer.tryBlock.statements.find(statement => statement.getText(ast).startsWith('const runMode ='));
    assert.ok(boundary, '必须识别发送前置边界');
    const prefix = source.slice(outer.tryBlock.getStart(ast) + 1, boundary.getStart(ast));
    text = text.replace(outer.tryBlock.getText(ast), `{${prefix}\nreturn 'authorized';\n}`);
  }
  return `const ${name} = ${text};`;
}
const handlers = ['showWorkspaceFailure', 'restoreSessionWorkspace', 'chooseWorkspace', 'selectRecentWorkspace', 'chooseReferenceWorkspace', 'removeReferenceWorkspace', 'send'];
const code = ts.transpileModule(handlers.map(executable).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
}).outputText + '\nglobalThis.handlers = { restoreSessionWorkspace, chooseWorkspace, selectRecentWorkspace, chooseReferenceWorkspace, removeReferenceWorkspace, send };';
function effectContaining(text) {
  const found = [];
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes(text)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(found.length, 1, `必须唯一识别 effect: ${text}`);
  return found[0];
}
function runEffect(box, text) {
  const callback = effectContaining(text).arguments[0].getText(ast);
  return vm.runInNewContext(ts.transpileModule(`(${callback})()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
  }).outputText, box);
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
async function awaitEntered(entered, pending) {
  let timer;
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error('处理器提前返回，未进入预期的异步边界'); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('处理器未在3秒内进入预期的异步边界')), 3000); })]);
  } finally { clearTimeout(timer); }
}
const info = { path: 'D:/new-project', name: '新项目' };
function fixture(options = {}) {
  const log = { dispatch: [], toast: [], opens: 0, roots: [], refreshes: [], events: 0, notified: 0, referenceGrants: [], referenceRevokes: [], referenceUpdates: 0, selectingUpdates: 0 };
  const s = { id: 'one', workspacePath: 'D:/project', messages: [], status: 'done' };
  const state = { mode: 'work', draftKind: 'default', defaultWorkspacePath: '', recentWorkspacePaths: [], sessions: { work: [s] }, sessionId: s.id };
  const box = {
    appUpdate: { getSnapshot: () => ({ status: 'idle' }) },
    conversationGeneration: { getSnapshot: () => undefined }, selectedGeneration: undefined,
    routeComposerGeneration: () => ({ action: 'text' }),
    containsPastedCredential: () => false,
    ...preferences, selectSessionDirectory, sessionProjectRoot, Error, Symbol, AbortController, crypto: globalThis.crypto,
    draftInteractionMode: 'execute', draftAccessScope: undefined, computerSelection: undefined, setComputerSelection: () => {},
    draftKey: 'work:one',
    backgroundWork: createBackgroundWorkStore(), normalizeTaskExecution, hasModelAccess, executionPreferenceOptions,
    getExecutionPreferences: () => ({ accessScope: 'project', computerEnabled: false }),
    draftTaskExecution: normalizeTaskExecution(), manualCompactionPending: { current: false },
    isTauri: () => false, getAppSnapshot: () => box.latestState.current,
    appendLocalFileReference, referenceWorkspaces: [], referenceRevision: { current: 0 }, referenceMounted: { current: true },
    setReferenceWorkspaces: value => { log.referenceUpdates++; box.referenceWorkspaces = typeof value === 'function' ? value(box.referenceWorkspaces) : value; },
    authorizeReferenceWorkspace: async path => { log.referenceGrants.push(path); return info; },
    revokeReferenceWorkspace: async path => { log.referenceRevokes.push(path); },
    listReferenceWorkspaces: async () => [], workspaceMenuOpen: true,
    s, state, isArchived: false, hasSession: true, sessionSending: false, editingMessage: null,
    agentProfiles: [], selectedModelRoute: () => ({ providerId: 'fixture', model: 'fixture-model' }),
    getTurnProviderSnapshot: () => ({ hasAuthorizedFallback: true }), getApiKey: async () => '',
    draft: '保留这份草稿', draftAttachments: [], references: [], selectedAgentId: '', workspacePath: s.workspacePath,
    indexStatus: null, indexing: false,
    currentDraft: { current: '保留这份草稿' }, runsRef: { current: new Map() }, queueRef: { current: [] },
    sessionEpoch: { current: { key: 'work:one', value: 1 } }, workspaceResolutionRef: { current: 1 },
    visibleSessionRef: { current: { mode: 'work', id: 'one' } }, workspaceSourceRef: { current: 'session' },
    workspaceSelectionPending: { current: false }, preparingSend: { current: null }, checkpointOperation: { current: false },
    taskContinuationRef: { current: null },
    MAX_PARALLEL_RUNS: 3, MISSING_WORKSPACE_HINT: '请选择项目文件夹', runKey: (mode, id) => `${mode}:${id}`,
    getAgentSettings: () => ({ commandsEnabled: true, userCommands: [] }), listSlashCommands: () => listSlashCommands({ commandsEnabled: true, userCommands: [] }),
    expandSlashCommandFromCommands,
    curSession: value => value.sessions.work.find(row => row.id === value.sessionId) || {},
    presentWorkspaceFailure: error => ({ summary: '这个文件夹打不开或不能写入。', label: '换一个文件夹', detail: error instanceof Error ? error.message : String(error) }),
    failure: { epoch: 1, summary: '原提示', detail: '原详情', label: '换一个文件夹' },
    setWorkspaceFailure: value => { box.failure = value; },
    setWorkspaceSelecting: value => { log.selectingUpdates++; box.selecting = value; }, setSendPreparing: value => { box.sendPreparing = value; },
    setWorkspacePath: value => { box.workspacePath = value; }, setWorkspacePathError: value => { box.pathError = value; },
    setWorkspaceMenuOpen: () => {}, setIndexStatus: value => { box.indexStatus = value; }, setIndexing: value => { box.indexing = value; },
    setCreatedProject: value => { box.createdProject = value; },
    setDraft: value => { box.draft = typeof value === 'function' ? value(box.draft) : value; }, setAttachments: () => {}, setReferences: () => {},
    setShowAutocomplete: () => {}, setShowCommandAutocomplete: () => {}, scrollToLatest: () => {},
    setRequestQueue: update => { box.queueRef.current = update(box.queueRef.current); },
    canStartQuickTask: () => true, containsPastedCredential: () => false, interceptCredential: () => false,
    validateAttachments: () => {}, inspectFailedTaskRetry: () => ({ allowed: true }),
    dispatch: value => log.dispatch.push(value), toast: value => log.toast.push(value),
    open: async () => { log.opens++; return info.path; },
    setWorkspaceRoot: async path => { log.roots.push(path); return info; }, authorizeWorkspace: async () => info,
    prepareProjectWorkspace: async () => info,
    refreshWorkspaceIndex: async path => { log.refreshes.push(path); return { files: 3 }; },
    notifyWorkspaceChanged: () => { log.notified++; }, window: { dispatchEvent: () => { log.events++; } }, Event: class {},
    ...options,
  };
  if (!options.state) box.state = { ...box.state, sessionId: box.s.id, sessions: { work: [box.s] } };
  box.visibleSessionRef.current.id = box.s.id;
  box.latestState = { current: box.state };
  box.sendContext = { state: box.state, s: box.s, workspacePath: box.workspacePath, selectedAgentId: '' };
  vm.runInNewContext(code, box);
  const switchSession = (advanceRequest = true) => {
    box.sessionEpoch.current.value++;
    if (advanceRequest) box.workspaceResolutionRef.current++;
    box.visibleSessionRef.current.id = 'two';
    box.latestState.current = { ...state, sessionId: 'two', sessions: { work: [{ ...s, id: 'two' }] } };
    box.failure = null;
  };
  return { box, log, ...box.handlers, switchSession };
}

for (const handler of ['chooseWorkspace', 'selectRecentWorkspace']) {
  test(`${handler} 失败留下短卡且不改草稿`, async () => {
    const f = fixture({ setWorkspaceRoot: async () => { throw new Error('EACCES: denied'); } });
    await f[handler]('D:/bad');
    assert.equal(f.box.failure?.summary, '这个文件夹打不开或不能写入。');
    assert.match(f.box.failure.detail, /EACCES/);
    assert.equal(f.box.draft, '保留这份草稿');
    assert.deepEqual(f.log.toast, []);
    assert.equal(f.box.workspaceSelectionPending.current, false);
  });
  test(`${handler} 跨项目成功清卡并只创建一个新会话`, async () => {
    const f = fixture(); await f[handler]('D:/good');
    assert.equal(f.box.failure, null); assert.equal(f.box.pathError, '');
    assert.equal(f.box.workspacePath, info.path); assert.equal(f.box.draft, '保留这份草稿');
    assert.equal(f.log.dispatch.filter(row => row.type === 'START_NEW_SESSION').length, 1);
    assert.equal(f.log.dispatch.filter(row => row.type === 'UPDATE_SESSION').length, 0, '原项目历史不被重新绑定');
    assert.equal(f.log.opens, handler === 'chooseWorkspace' ? 1 : 0);
  });
  test(`${handler} 同项目子目录保留会话及稳定项目根`, async () => {
    const child = { path: 'D:/project/src', name: 'src' };
    const f = fixture({ setWorkspaceRoot: async () => child });
    await f[handler](child.path);
    const updates = f.log.dispatch.filter(row => row.type === 'UPDATE_SESSION');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].payload.id, 'one');
    assert.equal(updates[0].payload.patch.workspacePath, child.path);
    assert.equal(updates[0].payload.patch.projectRootPath, 'D:/project');
    assert.equal(f.log.dispatch.some(row => row.type === 'START_NEW_SESSION'), false);
  });
  test(`${handler} 过期授权成功不写入新会话`, async () => {
    const wait = deferred(); const entered = deferred();
    const f = fixture({ setWorkspaceRoot: () => { entered.resolve(); return wait.promise; } });
    const pending = f[handler]('D:/good'); await awaitEntered(entered, pending); f.switchSession(); wait.resolve(info); await pending;
    assert.equal(f.box.failure, null); assert.deepEqual(f.log.dispatch, []); assert.deepEqual(f.log.toast, []);
    assert.equal(f.log.events, 0); assert.equal(f.log.notified, 0);
  });
  test(`${handler} 过期授权失败不污染新会话`, async () => {
    const wait = deferred(); const entered = deferred();
    const f = fixture({ setWorkspaceRoot: () => { entered.resolve(); return wait.promise; } });
    const pending = f[handler]('D:/bad'); await awaitEntered(entered, pending); f.switchSession(); wait.reject(new Error('旧授权失败')); await pending;
    assert.equal(f.box.failure, null); assert.deepEqual(f.log.dispatch, []); assert.deepEqual(f.log.toast, []);
  });
  test(`${handler} 忙碌归档及准备发送时保护动作`, async () => {
    for (const condition of ['archived', 'running', 'status', 'preparing', 'selecting', 'checkpoint']) {
      const f = fixture();
      if (condition === 'archived') f.box.isArchived = true;
      if (condition === 'running') f.box.runsRef.current.set('work:one', {});
      if (condition === 'status') f.box.s.status = 'run';
      if (condition === 'preparing') f.box.preparingSend.current = Symbol();
      if (condition === 'selecting') f.box.workspaceSelectionPending.current = true;
      if (condition === 'checkpoint') f.box.checkpointOperation.current = true;
      await f[handler]('D:/good');
      assert.equal(f.log.opens, 0, condition); assert.deepEqual(f.log.roots, [], condition);
      assert.equal(f.box.failure.summary, '原提示', condition);
    }
  });
}
test('过期选择器错误不弹到新会话', async () => {
  const wait = deferred(); const f = fixture({ open: () => wait.promise });
  const pending = f.chooseWorkspace(); f.switchSession(); wait.reject(new Error('旧选择器失败')); await pending;
  assert.equal(f.box.failure, null); assert.deepEqual(f.log.toast, []);
});
test('选择器返回时会话已切换，授权零调用', async () => {
  const wait = deferred(); const f = fixture({ open: () => wait.promise });
  const pending = f.chooseWorkspace(); f.switchSession(); wait.resolve(info.path); await pending;
  assert.deepEqual(f.log.roots, []); assert.deepEqual(f.log.dispatch, []);
});
test('切会话已渲染但目录 effect 尚未更新请求号时也丢弃旧返回', async () => {
  for (const outcome of ['success', 'failure']) {
    const wait = deferred(); const f = fixture({ open: () => wait.promise });
    const pending = f.chooseWorkspace(); f.switchSession(false);
    if (outcome === 'success') wait.resolve(info.path); else wait.reject(new Error('渲染间隙旧错误'));
    await pending;
    assert.deepEqual(f.log.roots, []); assert.deepEqual(f.log.dispatch, []); assert.deepEqual(f.log.toast, []);
    assert.equal(f.box.failure, null);
  }
});
test('会话切走再切回也不能复活旧选择', async () => {
  const wait = deferred(); const f = fixture({ open: () => wait.promise });
  const pending = f.chooseWorkspace(); f.switchSession(); f.box.visibleSessionRef.current.id = 'one';
  wait.resolve(info.path); await pending; assert.deepEqual(f.log.roots, []);
});
test('取消选择保留原卡和草稿，重复点击只开一次选择器', async () => {
  const wait = deferred(); const f = fixture({ open: () => { f.log.opens++; return wait.promise; } });
  const previous = f.box.failure; const pending = f.chooseWorkspace();
  assert.equal(f.box.selecting, true); await f.chooseWorkspace(); assert.equal(f.log.opens, 1);
  wait.resolve(null); await pending;
  assert.equal(f.box.failure, previous); assert.equal(f.box.draft, '保留这份草稿'); assert.equal(f.box.selecting, false);
});
test('旧索引结果不写到新会话', async () => {
  const wait = deferred(); const f = fixture({ refreshWorkspaceIndex: () => wait.promise });
  await f.chooseWorkspace(); f.switchSession(); f.box.indexStatus = { files: 99 }; f.box.indexing = true;
  wait.resolve({ files: 1 }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.box.indexStatus.files, 99); assert.equal(f.box.indexing, true);
});

test('恢复会话目录失败保留草稿并显示可操作失败卡', async () => {
  const f = fixture({ setWorkspaceRoot: async () => { throw new Error('ENOENT: D:/saved-project'); } });
  await f.restoreSessionWorkspace('D:/saved-project', 1, 1);
  assert.equal(f.box.failure.summary, '这个文件夹打不开或不能写入。');
  assert.equal(f.box.failure.label, '换一个文件夹');
  assert.match(f.box.failure.detail, /ENOENT/);
  assert.equal(f.box.workspacePath, '');
  assert.equal(f.box.draft, '保留这份草稿');
  assert.deepEqual(f.log.toast, []);
  assert.equal(f.box.indexing, false);
});
test('会话目录恢复成功但索引失败时保留已授权目录', async () => {
  const f = fixture({ refreshWorkspaceIndex: async () => { throw new Error('INDEX_UNAVAILABLE'); } });
  f.box.failure = null;
  f.box.indexStatus = null;
  await f.restoreSessionWorkspace('D:/saved-project', 1, 1);
  assert.equal(f.box.failure, null);
  assert.equal(f.box.workspacePath, info.path);
  assert.equal(f.box.workspaceSourceRef.current, 'session');
  assert.equal(f.box.indexStatus, null);
  assert.equal(f.box.indexing, false);
  assert.equal(f.log.dispatch.some(row => row.payload?.workspacePath === ''), false);
});
test('会话切换渲染后目录 effect 更新请求号前丢弃恢复迟到结果', async () => {
  for (const outcome of ['success', 'failure']) {
    const wait = deferred();
    const f = fixture({ setWorkspaceRoot: () => wait.promise });
    const pending = f.restoreSessionWorkspace('D:/saved-project', 1, 1);
    f.switchSession(false);
    f.box.workspacePath = 'D:/new-session';
    if (outcome === 'success') wait.resolve(info); else wait.reject(new Error('OLD_RESTORE_FAILED'));
    await pending;
    assert.equal(f.box.failure, null, outcome);
    assert.equal(f.box.workspacePath, 'D:/new-session', outcome);
    assert.deepEqual(f.log.dispatch, [], outcome);
    assert.deepEqual(f.log.toast, [], outcome);
    assert.equal(f.log.events, 0, outcome);
  }
});
test('发送授权失败保留草稿并显示卡，成功授权清卡但不触发重发', async () => {
  const f = fixture({ setWorkspaceRoot: async () => { throw new Error('ENOENT: missing'); } });
  await f.send(); assert.match(f.box.failure.detail, /ENOENT/); assert.equal(f.box.draft, '保留这份草稿');
  assert.deepEqual(f.log.toast, []); assert.equal(f.box.sendPreparing, false);
  f.box.setWorkspaceRoot = async () => info;
  assert.equal(await f.send(), 'authorized'); assert.equal(f.box.failure, null);
});
test('过期发送授权失败不清新会话目录或弹错', async () => {
  const wait = deferred(); const f = fixture({ setWorkspaceRoot: () => wait.promise });
  const pending = f.send(); f.switchSession(); f.box.workspacePath = 'D:/other'; wait.reject(new Error('旧发送授权失败')); await pending;
  assert.equal(f.box.workspacePath, 'D:/other'); assert.equal(f.box.failure, null);
  assert.deepEqual(f.log.dispatch, []); assert.deepEqual(f.log.toast, []);
});
test('同会话目录请求已更新时丢弃旧发送失败', async () => {
  const wait = deferred(); const f = fixture({ setWorkspaceRoot: () => wait.promise });
  const pending = f.send(); f.box.workspaceResolutionRef.current++; wait.reject(new Error('过期目录失败')); await pending;
  assert.equal(f.box.failure.summary, '原提示'); assert.deepEqual(f.log.dispatch, []); assert.deepEqual(f.log.toast, []);
});
for (const outcome of ['failure', 'success']) test(`自动创建目录 ${outcome} 的草稿与状态`, async () => {
  const f = fixture({ s: { id: '', messages: [], status: 'done' }, hasSession: false, workspacePath: '' });
  const wait = deferred(); const entered = deferred();
  f.box.prepareProjectWorkspace = () => { entered.resolve(); return wait.promise; };
  const pending = f.send(); await awaitEntered(entered, pending);
  assert.equal(f.box.selecting, true); assert.equal(f.box.sendPreparing, true);
  if (outcome === 'failure') wait.reject(new Error('CREATE_DENIED')); else wait.resolve(info);
  await pending; assert.equal(f.box.draft, '保留这份草稿'); assert.equal(f.box.selecting, false); assert.equal(f.box.sendPreparing, false);
  if (outcome === 'failure') { assert.match(f.box.failure.detail, /CREATE_DENIED/); assert.deepEqual(f.log.toast, []); }
  else { assert.equal(f.box.failure, null); assert.equal(f.box.createdProject.path, info.path); }
});
test('自动创建期间切会话，失败不污染新会话', async () => {
  const wait = deferred(); const entered = deferred();
  const f = fixture({ s: { id: '', messages: [], status: 'done' }, hasSession: false, workspacePath: '',
    prepareProjectWorkspace: () => { entered.resolve(); return wait.promise; } });
  const pending = f.send(); await awaitEntered(entered, pending); f.switchSession(); wait.reject(new Error('旧创建失败')); await pending;
  assert.equal(f.box.failure, null); assert.deepEqual(f.log.toast, []); assert.deepEqual(f.log.dispatch, []);
});
test('发送内部打开目录选择器可使用本次发送锁，取消不重发', async () => {
  const f = fixture({ s: { id: 'one', messages: [], status: 'done' }, workspacePath: '', open: async () => null });
  await f.send(); assert.equal(f.box.draft, '保留这份草稿'); assert.deepEqual(f.log.roots, []);
  assert.equal(f.box.workspaceResolutionRef.current, 2, '确实进入选择器');
});
test('后台队列目录失败不污染当前会话，当前队列失败可见', async () => {
  for (const switched of [false, true]) {
    const wait = deferred(); const f = fixture({ authorizeWorkspace: () => wait.promise });
    const queued = { id: 'q', text: '排队需求', attachments: [], references: [], context: f.box.sendContext, paused: false };
    f.box.queueRef.current = [queued]; const pending = f.send(undefined, queued);
    if (switched) f.switchSession(); wait.reject(new Error('QUEUE_DENIED')); await pending;
    if (switched) assert.equal(f.box.failure, null); else assert.match(f.box.failure.detail, /QUEUE_DENIED/);
    assert.deepEqual(f.log.dispatch, []); assert.deepEqual(f.log.toast, []); assert.equal(f.box.draft, '保留这份草稿');
  }
});

test('桌面参考授权只追加文件引用并同步进程列表，不切项目或授予任务根', async () => {
  const f = fixture();
  f.box.referenceWorkspaces = [{ path: 'd:\\NEW-project', name: '旧名称' }];
  await f.chooseReferenceWorkspace();
  assert.deepEqual(f.log.referenceGrants, [info.path]);
  assert.equal(f.box.referenceWorkspaces.length, 1);
  assert.equal(f.box.referenceWorkspaces[0].name, info.name);
  assert.equal(splitFileReferences(f.box.draft).text, '保留这份草稿');
  assert.deepEqual(splitFileReferences(f.box.draft).paths, [info.path]);
  assert.equal(f.box.workspacePath, 'D:/project');
  assert.deepEqual(f.log.roots, []); assert.deepEqual(f.log.dispatch, []);
  assert.equal(f.box.referenceRevision.current, 1); assert.equal(f.box.selecting, false);
});
test('桌面参考选择取消与重复点击不产生授权', async () => {
  const gate = deferred(); const f = fixture({ open: () => { f.log.opens++; return gate.promise; } });
  const pending = f.chooseReferenceWorkspace();
  await f.chooseReferenceWorkspace(); await f.removeReferenceWorkspace(info.path);
  assert.equal(f.log.opens, 1); assert.equal(f.box.selecting, true);
  gate.resolve(null); await pending;
  assert.deepEqual(f.log.referenceGrants, []); assert.deepEqual(f.log.referenceRevokes, []);
  assert.equal(f.box.draft, '保留这份草稿'); assert.equal(f.box.workspaceSelectionPending.current, false);
});
test('桌面参考选择器迟到、切走再切回或卸载后不请求原生授权', async () => {
  for (const condition of ['switch', 'roundtrip', 'unmount']) {
    const gate = deferred(); const f = fixture({ open: () => gate.promise });
    const pending = f.chooseReferenceWorkspace();
    if (condition === 'unmount') f.box.referenceMounted.current = false;
    else { f.switchSession(); if (condition === 'roundtrip') f.box.visibleSessionRef.current.id = 'one'; }
    gate.resolve(info.path); await pending;
    assert.deepEqual(f.log.referenceGrants, [], condition); assert.deepEqual(f.log.toast, [], condition);
    assert.equal(f.box.draft, '保留这份草稿', condition);
  }
});
test('桌面参考授权等待时使用最新草稿，迟到成功只同步真实授权集合', async () => {
  for (const switched of [false, true]) {
    const gate = deferred(), entered = deferred();
    const f = fixture({ authorizeReferenceWorkspace: () => { entered.resolve(); return gate.promise; } });
    const pending = f.chooseReferenceWorkspace(); await awaitEntered(entered, pending);
    if (switched) f.switchSession();
    f.box.draft = '用户刚补充的新内容'; gate.resolve(info); await pending;
    assert.equal(f.box.referenceWorkspaces[0].path, info.path);
    assert.equal(splitFileReferences(f.box.draft).text, '用户刚补充的新内容');
    assert.deepEqual(splitFileReferences(f.box.draft).paths, switched ? [] : [info.path]);
    assert.equal(f.log.toast.length, switched ? 0 : 1); assert.deepEqual(f.log.dispatch, []);
  }
});
test('桌面参考授权及撤销的迟到错误不污染新会话', async () => {
  for (const action of ['chooseReferenceWorkspace', 'removeReferenceWorkspace']) {
    for (const switched of [false, true]) {
      const gate = deferred(), entered = deferred();
      const operation = () => { entered.resolve(); return gate.promise; };
      const f = fixture({ authorizeReferenceWorkspace: operation, revokeReferenceWorkspace: operation });
      const pending = f[action](info.path); await awaitEntered(entered, pending);
      if (switched) f.switchSession(); gate.reject(new Error('REFERENCE_DENIED')); await pending;
      assert.equal(f.log.toast.length, switched ? 0 : 1, action);
      if (!switched) assert.match(f.log.toast[0], /REFERENCE_DENIED/);
      assert.equal(f.box.referenceRevision.current, 0); assert.equal(f.box.draft, '保留这份草稿');
      assert.equal(f.box.workspaceSelectionPending.current, false);
    }
  }
});
test('桌面参考撤销成功按归一化路径移除，迟到撤销不提示新会话', async () => {
  for (const switched of [false, true]) {
    const gate = deferred(); const f = fixture({ revokeReferenceWorkspace: () => gate.promise });
    f.box.referenceWorkspaces = [info, { path: 'D:/keep', name: '保留' }];
    const pending = f.removeReferenceWorkspace('d:\\NEW-project');
    if (switched) f.switchSession(); gate.resolve(); await pending;
    assert.equal(f.box.referenceWorkspaces.length, 1); assert.equal(f.box.referenceWorkspaces[0].path, 'D:/keep');
    assert.equal(f.box.referenceRevision.current, 1); assert.equal(f.log.toast.length, switched ? 0 : 1);
    assert.equal(f.box.draft, '保留这份草稿'); assert.deepEqual(f.log.roots, []);
  }
});
test('桌面参考操作在归档、执行、发送、选择及存档忙碌时全部拒绝', async () => {
  for (const action of ['chooseReferenceWorkspace', 'removeReferenceWorkspace']) {
    for (const condition of ['archived', 'running', 'status', 'preparing', 'selecting', 'checkpoint']) {
      const f = fixture();
      if (condition === 'archived') f.box.isArchived = true;
      if (condition === 'running') f.box.runsRef.current.set('work:one', {});
      if (condition === 'status') f.box.s.status = 'run';
      if (condition === 'preparing') f.box.preparingSend.current = Symbol();
      if (condition === 'selecting') f.box.workspaceSelectionPending.current = true;
      if (condition === 'checkpoint') f.box.checkpointOperation.current = true;
      await f[action](info.path);
      assert.equal(f.log.opens, 0, `${action}/${condition}`);
      assert.deepEqual(f.log.referenceGrants, []); assert.deepEqual(f.log.referenceRevokes, []);
      assert.equal(f.box.referenceRevision.current, 0);
    }
  }
});
test('桌面参考操作卸载后的成功或失败不再更新组件状态', async () => {
  for (const action of ['chooseReferenceWorkspace', 'removeReferenceWorkspace']) {
    for (const success of [false, true]) {
      const gate = deferred(), entered = deferred();
      const operation = () => { entered.resolve(); return gate.promise; };
      const f = fixture({ authorizeReferenceWorkspace: operation, revokeReferenceWorkspace: operation });
      const pending = f[action](info.path); await awaitEntered(entered, pending);
      f.box.referenceMounted.current = false;
      const updates = f.log.selectingUpdates;
      if (success) gate.resolve(info); else gate.reject(new Error('UNMOUNTED_FAILURE'));
      await pending;
      assert.equal(f.log.referenceUpdates, 0); assert.equal(f.log.selectingUpdates, updates);
      assert.deepEqual(f.log.toast, []); assert.equal(f.box.workspaceSelectionPending.current, false);
      assert.equal(f.box.referenceRevision.current, success ? 1 : 0);
    }
  }
});
test('桌面参考列表旧响应不覆盖已完成新增或撤销', async () => {
  for (const action of ['chooseReferenceWorkspace', 'removeReferenceWorkspace']) {
    const gate = deferred(); const f = fixture({ listReferenceWorkspaces: () => gate.promise });
    f.box.referenceWorkspaces = action === 'removeReferenceWorkspace' ? [info] : [];
    const cleanup = runEffect(f.box, 'void listReferenceWorkspaces()');
    await f[action](info.path);
    gate.resolve(action === 'removeReferenceWorkspace' ? [info] : []);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(f.box.referenceWorkspaces.length, action === 'removeReferenceWorkspace' ? 0 : 1);
    cleanup();
  }
});
test('桌面参考列表关闭后的响应和旧错误不更新列表或提示', async () => {
  for (const condition of ['closed-success', 'closed-error', 'stale-error', 'current-error', 'current-success']) {
    const gate = deferred(); const f = fixture({ listReferenceWorkspaces: () => gate.promise });
    const cleanup = runEffect(f.box, 'void listReferenceWorkspaces()');
    if (condition.startsWith('closed')) cleanup();
    if (condition === 'stale-error') f.box.referenceRevision.current++;
    if (condition.endsWith('success')) gate.resolve([info]); else gate.reject(new Error('LIST_FAILED'));
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    assert.equal(f.log.referenceUpdates, condition === 'current-success' ? 1 : 0, condition);
    assert.equal(f.log.toast.length, condition === 'current-error' ? 1 : 0, condition);
    cleanup();
  }
});

test('展示对副本脱敏，普通路径/状态码保留，原始错误不变', async () => {
  const { presentWorkspaceFailure } = await import('../src/api/workspaceFailurePresentation.ts');
  const secrets = ['credential-111', 'credential-222', 'credential-333', 'credential-444'];
  const raw = `EACCES 5 D:/项目/demo Authorization: Bearer ${secrets[0]}\napi_key=${secrets[1]}\nhttps://user:${secrets[2]}@proxy.test/p\ntool --token ${secrets[3]}`;
  const error = Object.freeze(new Error(raw)); const result = presentWorkspaceFailure(error);
  assert.equal(result.summary, '这个文件夹打不开或不能写入。'); assert.equal(result.label, '换一个文件夹');
  assert.ok(result.summary.length <= 25); assert.match(result.detail, /EACCES 5 D:\/项目\/demo/);
  for (const secret of secrets) assert.ok(!JSON.stringify(result).includes(secret));
  assert.match(result.detail, /proxy.test\/p/); assert.equal(error.message, raw);
  assert.deepEqual(presentWorkspaceFailure(error), result);
  assert.equal(presentWorkspaceFailure('ENOENT D:/ordinary').detail, 'ENOENT D:/ordinary');
  for (const input of [null, undefined, {}, '']) assert.doesNotMatch(presentWorkspaceFailure(input).detail, /undefined|\[object Object\]/);
});
test('真实组件默认折叠详情、唯一动作带 Tooltip、禁用状态可见', async () => {
  const require = createRequire(import.meta.url);
  const component = fs.readFileSync(new URL('../src/components/WorkspaceFailureNotice.tsx', import.meta.url), 'utf8');
  const exported = {};
  const compiled = ts.transpileModule(component, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } }).outputText;
  const tooltips = [];
  vm.runInNewContext(compiled, { exports: exported, require: id => {
    if (id.endsWith('.css')) return {};
    if (id === './Tooltip') return { Tooltip: props => { tooltips.push(props); return props.children; } };
    return require(id);
  } });
  const { presentWorkspaceFailure } = await import('../src/api/workspaceFailurePresentation.ts');
  const failure = presentWorkspaceFailure(new Error('EACCES Authorization: Bearer secret-value'));
  let actions = 0;
  for (const disabled of [false, true]) {
    const html = renderToStaticMarkup(exported.WorkspaceFailureNotice({ failure, disabled, onChoose: () => { actions++; } }));
    assert.match(html, /这个文件夹打不开或不能写入/); assert.match(html, /换一个文件夹/);
    assert.match(html, /<details[^>]*>/); assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
    assert.equal((html.match(/<button\b/g) || []).length, 1); assert.equal(/<button[^>]*disabled/.test(html), disabled);
    assert.doesNotMatch(html, /secret-value/); assert.match(html, /EACCES/);
  }
  assert.equal(actions, 0); assert.equal(tooltips.length, 2); assert.ok(tooltips.every(row => row.description));
});
test('Chat 输入区卡按会话隔离，切换清除且换目录禁用覆盖全部入口', () => {
  const reset = effectContaining('const starting = startingSessionDraft.current');
  assert.ok(ts.isArrayLiteralExpression(reset.arguments[1]));
  assert.ok(reset.arguments[1].elements.some(node => node.getText(ast) === 'draftKey'), '清卡 effect 必须跟随会话草稿身份');
  assert.ok(reset.arguments[0].body.statements.some(node => ts.isExpressionStatement(node)
    && ts.isCallExpression(node.expression) && node.expression.expression.getText(ast) === 'setWorkspaceFailure'
    && node.expression.arguments[0]?.kind === ts.SyntaxKind.NullKeyword), '切会话直接清卡，不依赖旧 effect 排版或依赖项数量');
  assert.match(source, /workspaceFailure\?\.epoch === sessionEpoch.current.value/);
  assert.match(source, /<WorkspaceFailureNotice[\s\S]*?disabled=\{workspaceChangeDisabled\}/);
  const disabled = declaration('workspaceChangeDisabled').getText(ast);
  for (const term of ['isArchived', 'sessionSending', 'sendPreparing', 'workspaceSelecting']) assert.ok(disabled.includes(term));
  const workspaceButtons = [];
  function visit(node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'button') {
      const text = node.getText(ast);
      // 引用文件也会关闭菜单，但不会切换工作区；切换按钮及菜单触发器仍全部检查。
      if (/selectRecentWorkspace|chooseWorkspace/.test(text)
        || /setWorkspaceMenuOpen/.test(text) && /workspace-session/.test(text)) workspaceButtons.push(text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(workspaceButtons.length >= 5);
  assert.ok(workspaceButtons.every(text => text.includes('disabled={workspaceChangeDisabled}')));
});
