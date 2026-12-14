import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {
  MAX_RECENT_WORKSPACES,
  deriveProjectFolderName,
  canAutoCreateWorkspace,
  parseWorkspacePathInput,
  forgetUnavailableDefaultWorkspace,
  rememberWorkspacePath,
  resolveWorkspacePath,
  sanitizeWorkspacePaths,
  workspacePathKey,
} from '../api/workspacePreferences';

assert.equal(workspacePathKey(' D:\\Projects\\Demo\\ '), 'd:/projects/demo');
assert.equal(workspacePathKey('D:/'), 'd:/');
assert.equal(parseWorkspacePathInput(' "D:\\Projects\\我的项目" '), 'D:\\Projects\\我的项目');
assert.equal(parseWorkspacePathInput('\\\\server\\share\\repo'), '\\\\server\\share\\repo');
assert.equal(parseWorkspacePathInput('/tmp/project'), '/tmp/project');
for (const path of ['', '.', '../repo', 'D:repo', 'https://example.com', 'file:///D:/repo', 'D:/repo\nother']) {
  assert.throws(() => parseWorkspacePathInput(path), Error, `拒绝无效路径 ${path}`);
}

assert.deepEqual(
  sanitizeWorkspacePaths([
    'D:\\Projects\\Demo',
    'd:/projects/demo/',
    '',
    42,
    'D:\\Projects\\Other',
  ]),
  ['D:\\Projects\\Demo', 'D:\\Projects\\Other'],
  '工作区偏好会过滤无效值并去重',
);

const remembered = rememberWorkspacePath(
  Array.from({ length: MAX_RECENT_WORKSPACES }, (_, index) => `D:/workspace-${index}`),
  'D:/workspace-new',
);
assert.equal(remembered[0], 'D:/workspace-new', '最近工作区插入首位');
assert.equal(remembered.length, MAX_RECENT_WORKSPACES, '最近工作区数量有上限');

assert.deepEqual(
  resolveWorkspacePath({
    hasSession: true,
    sessionWorkspacePath: 'D:/bound-session',
    defaultWorkspacePath: 'D:/default',
  }),
  { path: 'D:/bound-session', source: 'session' },
  '已有会话绑定优先于默认工作区',
);
assert.deepEqual(
  resolveWorkspacePath({ hasSession: false, draftWorkspacePath: 'D:/explicit', defaultWorkspacePath: 'D:/default' }),
  { path: 'D:/explicit', source: 'explicit' },
  '新会话显式选择优先于默认工作区',
);
assert.deepEqual(
  resolveWorkspacePath({ hasSession: false, defaultWorkspacePath: 'D:/default' }),
  { path: 'D:/default', source: 'default' },
  '新会话没有显式选择时继承默认工作区',
);
assert.deepEqual(
  resolveWorkspacePath({ hasSession: false }),
  { path: '', source: 'none' },
  '没有默认值时继续要求用户选择工作区',
);
assert.deepEqual(
  forgetUnavailableDefaultWorkspace('D:\\Projects\\Default', [
    'D:/projects/default/',
    'D:/projects/other',
  ], 'd:/PROJECTS/default'),
  { defaultWorkspacePath: '', recentWorkspacePaths: ['D:/projects/other'] },
  '失效默认目录会从默认值和最近列表同时移除',
);
assert.deepEqual(
  forgetUnavailableDefaultWorkspace('D:/projects/default', ['D:/projects/other'], 'D:/projects/missing'),
  { defaultWorkspacePath: 'D:/projects/default', recentWorkspacePaths: ['D:/projects/other'] },
  '其他目录失效不会误清除默认工作空间',
);

const storage = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear(),
  key: (index: number) => Array.from(storage.keys())[index] ?? null,
  get length() { return storage.size; },
};
const { initialState, reducer } = await import('../store/store');
const withWorkspacePrefs = reducer(initialState, {
  type: 'SET',
  payload: {
    defaultWorkspacePath: 'D:/default',
    recentWorkspacePaths: ['D:/default', 'D:/other'],
  },
});
const persisted = JSON.parse(storage.get('codeghost.prefs.v1') || '{}');
assert.equal(withWorkspacePrefs.defaultWorkspacePath, 'D:/default');
assert.equal(persisted.defaultWorkspacePath, 'D:/default', '默认工作空间写入本地偏好');
assert.deepEqual(persisted.recentWorkspacePaths, ['D:/default', 'D:/other'], '最近工作空间写入本地偏好');

const chatSource = fs.readFileSync('src/components/Chat.tsx', 'utf8').replace(/\r\n/g, '\n');
function matchingNodes<NodeType extends ts.Node>(root: ts.Node, predicate: (node: ts.Node) => node is NodeType): NodeType[] {
  const matches: NodeType[] = [];
  const visit = (node: ts.Node) => {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return matches;
}

function arrowBody(source: ts.SourceFile, name: string): ts.Block {
  const declarations = matchingNodes(source, ts.isVariableDeclaration)
    .filter(node => ts.isIdentifier(node.name) && node.name.text === name);
  assert.equal(declarations.length, 1, `唯一目录处理器 ${name}`);
  const initializer = declarations[0].initializer;
  assert.ok(initializer && ts.isArrowFunction(initializer), `${name} 必须是箭头处理器`);
  assert.ok(ts.isBlock(initializer.body), `${name} 必须有可检查的函数体`);
  return initializer.body;
}

const compact = (node: ts.Node) => node.getText().replace(/\s+/g, '');

function alternatives(expression: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(expression)) return alternatives(expression.expression);
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    return [...alternatives(expression.left), ...alternatives(expression.right)];
  }
  return [compact(expression)];
}

function assertWorkspaceLocks(text: string): ts.SourceFile {
  const source = ts.createSourceFile('Chat.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  for (const name of ['chooseWorkspace', 'selectRecentWorkspace']) {
    const body = arrowBody(source, name);
    const guard = body.statements[0];
    assert.ok(ts.isIfStatement(guard) && ts.isReturnStatement(guard.thenStatement), `${name} 必须同步拒绝并发入口`);
    const conditions = alternatives(guard.expression);
    for (const condition of ['isArchived', 'workspaceSelectionPending.current', 'checkpointOperation.current']) {
      assert.ok(conditions.includes(condition), `${name} 缺少 ${condition} 保护`);
    }
    const lockIndex = body.statements.findIndex(statement => compact(statement) === 'workspaceSelectionPending.current=true;');
    assert.ok(lockIndex > 0, `${name} 必须取得同步锁`);
    assert.equal(body.statements.slice(0, lockIndex).flatMap(statement => matchingNodes(statement, ts.isAwaitExpression)).length, 0,
      `${name} 取得锁前不得异步让出`);
    const operation = body.statements.find((statement, index) => index > lockIndex && ts.isTryStatement(statement));
    assert.ok(operation && ts.isTryStatement(operation) && operation.finallyBlock, `${name} 必须在finally释放锁`);
    assert.ok(operation.finallyBlock.statements.some(statement => compact(statement) === 'workspaceSelectionPending.current=false;'),
      `${name} 成功、失败和提前返回均释放同步锁`);
  }
  const send = arrowBody(source, 'send');
  const awaits = matchingNodes(send, ts.isAwaitExpression);
  assert.ok(awaits.length, '发送处理器仍有异步执行链路');
  const firstAwait = Math.min(...awaits.map(node => node.getStart(source)));
  for (const condition of ['checkpointOperation.current', 'workspaceSelectionPending.current']) {
    const guard = send.statements.find(statement => ts.isIfStatement(statement) && compact(statement.expression) === condition);
    assert.ok(guard && ts.isIfStatement(guard) && ts.isReturnStatement(guard.thenStatement), `发送入口必须拒绝 ${condition}`);
    assert.ok(guard.getStart(source) < firstAwait, '发送锁检查必须在任何异步执行之前');
  }
  return source;
}

const chatAst = assertWorkspaceLocks(chatSource);
assertWorkspaceLocks(chatSource.replaceAll('workspaceSelectionPending.current = false;', 'workspaceSelectionPending.current\n = false;'));
for (const [name, from, to] of [
  ['处理器缺失', 'const selectRecentWorkspace = async', 'const unrelatedWorkspace = async'],
  ['目录入口丢锁检查', 'isArchived || workspaceSelectionPending.current || checkpointOperation.current', 'isArchived || checkpointOperation.current'],
  ['目录入口不取锁', 'workspaceSelectionPending.current = true;', 'workspaceSelectionPending.current = false;'],
  ['finally不释放锁', 'workspaceSelectionPending.current = false;', 'workspaceSelectionPending.current = true;'],
  ['发送入口丢锁检查', 'if (workspaceSelectionPending.current) return toast', 'if (false) return toast'],
  ['取锁前异步让出', 'const chooseWorkspace = async (sendToken?: symbol) => {', 'const chooseWorkspace = async (sendToken?: symbol) => { await Promise.resolve();'],
]) {
  assert.notEqual(chatSource.replace(from, to), chatSource, `${name} 负控制必须命中源码`);
  assert.throws(() => assertWorkspaceLocks(chatSource.replace(from, to)), { name: 'AssertionError' }, name);
}
const settingsSource = fs.readFileSync('src/components/Modals.tsx', 'utf8');
const workspaceApiSource = fs.readFileSync('src/api/workspace.ts', 'utf8');
assert(chatSource.includes('resolveWorkspacePath({') && chatSource.includes('workspaceSourceRef'), '发送链路区分会话、显式选择和默认工作区');
assert(chatSource.includes('forgetUnavailableDefaultWorkspace('), '失效默认工作空间会自动清理并提示用户');
assert(chatSource.includes('workspace-menu') && chatSource.includes('recentWorkspacePaths'), '对话框提供最近工作空间快速切换');
assert(settingsSource.includes('默认项目文件夹') && settingsSource.includes('authorizeWorkspace(selected)'), '设置页验证目录后保存默认项目文件夹');
assert(workspaceApiSource.includes("invoke<WorkspaceInfo>('authorize_workspace'"), '默认目录授权不会依赖界面伪校验');

// 自动项目目录必须是合法单层名称，Unicode 截断不拆分字符。
assert.equal(deriveProjectFolderName('做一个待办清单网页'), '待办清单网页');
assert.equal(deriveProjectFolderName('请帮我做一个小游戏'), '小游戏');
assert.equal(deriveProjectFolderName(' ...<>:"/\\|?*\n '), '未命名项目');
assert.equal(deriveProjectFolderName('CON.txt'), '项目-CON.txt');
assert.equal(deriveProjectFolderName('Lpt9'), '项目-Lpt9');
assert.equal(Array.from(deriveProjectFolderName('😀'.repeat(60))).length, 48);
for (const input of ['../任务/其他', '\\server\\share', 'A\x00B', 'name...']) {
  const name = deriveProjectFolderName(input);
  assert.ok(!/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name));
  assert.ok(!/^[.\s]|[.\s]$/.test(name));
}
assert.ok(canAutoCreateWorkspace({ hasSession: false, retry: false, queued: false, path: '' }));
for (const patch of [{ hasSession: true }, { retry: true }, { queued: true }, { path: 'D:/bound' }]) {
  assert.ok(!canAutoCreateWorkspace({ hasSession: false, retry: false, queued: false, path: '', ...patch }));
}
assert.deepEqual(resolveWorkspacePath({ hasSession: false, draftKind: 'default', draftWorkspacePath: 'D:/created', allowDefaultWorkspaceOverride: true, defaultWorkspacePath: 'D:/default' }),
  { path: 'D:/created', source: 'explicit' }, '自动创建后即使尚未取得模型密钥，重发也复用已建目录');

// 执行生产 API，而非仅读取源码：IPC 是可控夹具，不伪称实包调用。
let calls: Array<{ command: string; args: Record<string, unknown> }> = [];
let current = true;
let failCommand = '';
let expireCommand = '';
const info = { path: 'D:/Documents/CodeGhost 项目/待办清单网页', name: '待办清单网页', has_git: false };
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => {
  calls.push({ command, args });
  if (command === failCommand) throw new Error('fixture create/authorize failure');
  if (command === expireCommand) current = false;
  assert.ok(['create_project_workspace', 'authorize_workspace'].includes(command), '不修改全局原生 root');
  return info;
} } } });
const { prepareProjectWorkspace } = await import('../api/workspace');
assert.deepEqual(await prepareProjectWorkspace('做一个待办清单网页', () => current), info);
assert.deepEqual(calls, [
  { command: 'create_project_workspace', args: { name: '待办清单网页' } },
  { command: 'authorize_workspace', args: { path: info.path } },
]);
for (const command of ['create_project_workspace', 'authorize_workspace']) {
  calls = []; current = true; expireCommand = command;
  assert.equal(await prepareProjectWorkspace('做一个待办清单网页', () => current), null, '会话切换时丢弃过期结果');
  assert.equal(calls.length, command === 'create_project_workspace' ? 1 : 2);
}
expireCommand = '';
for (const command of ['create_project_workspace', 'authorize_workspace']) {
  calls = []; current = true; failCommand = command;
  await assert.rejects(prepareProjectWorkspace('做一个待办清单网页', () => current), /fixture create\/authorize failure/);
  assert.equal(calls.length, command === 'create_project_workspace' ? 1 : 2);
}
const workspaceBranches = matchingNodes(arrowBody(chatAst, 'send'), ts.isIfStatement)
  .filter(statement => compact(statement.expression) === '!conversationOnly&&!executionWorkspacePath');
assert.equal(workspaceBranches.length, 1, '定位真实无目录发送分支，不能切到相邻处理器');
const workspaceBranch = compact(workspaceBranches[0].thenStatement);
assert.ok(workspaceBranch.includes('canAutoCreateWorkspace({hasSession,retry:Boolean(retry),queued:Boolean(queued)'));
assert.ok(workspaceBranch.includes('workspaceSelectionPending.current=true'));
assert.ok(workspaceBranch.includes('prepareProjectWorkspace(quickStartFolderName??displayText,stillCurrent)') && workspaceBranch.includes('if(!info||!stillCurrent())return'));
assert.ok(!workspaceBranch.includes("setDraft('')"), '失败不丢弃用户输入');
assert.ok(chatSource.includes('已为你新建项目文件夹：') && chatSource.includes('换个位置'));
console.log('workspace preferences: path rules, auto-create naming/admission, IPC success/failure/stale result and send wiring passed');
