import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAgentSettings, isAutomaticallyManagedLanguageServer, languageServerConfigurationSignature, saveAgentSettings, type AgentSettings, type LanguageServerConfig } from '../api/agentSettings';
import { automaticLanguageServers, editLanguageServer, localComponentStatus, reconcileLocalComponents, removeLanguageServer, type LocalComponent, type LocalComponentReport } from '../api/localComponentConfiguration';
import { languageServerForPath, findSemanticDefinition, fetchFileDiagnostics } from '../api/lsp';

const events = new EventTarget();
const storage = new Map<string, string>();
Object.assign(globalThis, { window: events, localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
const base = (): AgentSettings => structuredClone({ ...getAgentSettings(), languageServers: [], ignoredLocalComponents: [], autoDetectLocalComponents: true });
const server = (id = 'typescript-language-server', extensions = ['.ts', '.tsx']): LocalComponent => ({ id, name: id,
  kind: 'languageServer', command: 'C:/工具 空格/' + id + '.cmd', args: ['--stdio'], extensions, source: 'local' });
const runtime: LocalComponent = { ...server('java', []), kind: 'runtime' };
const report = (components = [runtime, server()]): LocalComponentReport => ({ workspacePath: 'D:/project', components,
  warnings: [], checkedDirectories: 1, omittedDirectories: 0 });
const configured = () => reconcileLocalComponents(base(), report());
const manual = (extensions = '.ts'): LanguageServerConfig => ({ id: 'manual', name: '手动', extensions, command: 'custom-lsp', args: '', enabled: true });

test('已有运行工具无需伪造LSP，自动服务器接入现有扩展名路由', () => {
  const settings = configured();
  assert.equal(settings.languageServers.length, 1);
  const native = languageServerForPath(settings.languageServers, 'src/VIEW.TSX')!;
  assert.equal(native.command, server().command);
  assert.equal(native.id, 'auto-local-lsp-typescript-language-server');
  assert.equal(native.args, '"--stdio"');
  assert.equal(native.enabled, true);
  assert.equal(isAutomaticallyManagedLanguageServer(native), true);
  assert.match(localComponentStatus(runtime, settings), /已接入命令解析/);
  assert.match(localComponentStatus(server(), settings), /已自动配置.*按需启动验证/);
  assert.equal(automaticLanguageServers(settings).length, 1);
});

test('重复扫描幂等，不改其他Agent、MCP或用户设置', () => {
  const settings = configured();
  const before = structuredClone(settings);
  assert.deepEqual(reconcileLocalComponents(settings, report()), settings);
  assert.deepEqual(settings, before);
  assert.deepEqual(settings.mcpServers, base().mcpServers);
});

test('手动扩展名优先，包括已停用与空命令配置', () => {
  for (const override of [manual(), { ...manual(), enabled: false }, { ...manual(), command: '' }]) {
    const settings = reconcileLocalComponents({ ...base(), languageServers: [override] }, report());
    assert.equal(settings.languageServers[0], override);
    assert.equal(settings.languageServers[1].extensions, '.tsx');
    assert.equal(languageServerForPath(settings.languageServers, 'view.ts')?.id, override.enabled && override.command ? 'manual' : undefined);
    assert.equal(languageServerForPath(settings.languageServers, 'view.tsx')?.autoDetected?.available, true);
  }
});

test('新手动设置立即阻断旧自动匹配，不等待下次扫描', () => {
  const settings = configured();
  const disabled = { ...manual(), enabled: false };
  assert.equal(languageServerForPath([...settings.languageServers, disabled], 'view.ts'), undefined);
  const next = reconcileLocalComponents({ ...settings, languageServers: [...settings.languageServers, manual('.ts .tsx')] }, report());
  assert.equal(next.languageServers[0].autoDetected?.available, false);
  assert.equal(languageServerForPath(next.languageServers, 'view.ts')?.id, 'manual');
  assert.equal(automaticLanguageServers(next).length, 0);
});

test('重叠组件有稳定优先级，停用不偷偷切换另一个服务器', () => {
  const candidates = report([server('pyright-langserver', ['.py']), server('pylsp', ['.py'])]);
  const settings = reconcileLocalComponents(base(), candidates);
  assert.equal(settings.languageServers.length, 1);
  settings.languageServers[0].enabled = false;
  const next = reconcileLocalComponents(settings, candidates);
  assert.equal(next.languageServers.length, 1);
  assert.equal(languageServerForPath(next.languageServers, 'file.py'), undefined);
  assert.match(localComponentStatus(candidates.components[0], next), /用户已停用/);
  const disappeared = reconcileLocalComponents(next, report(candidates.components.map(item => ({ ...item, command: null }))));
  assert.equal(disappeared.languageServers.length, 1);
  assert.equal(disappeared.languageServers[0].autoDetected?.available, false);
});

test('组件消失后不可路由，重新出现更新绝对路径但保留停用选择', () => {
  const settings = configured();
  const missing = reconcileLocalComponents(settings, report([{ ...server(), command: null, source: null }]));
  assert.equal(languageServerForPath(missing.languageServers, 'view.ts'), undefined);
  assert.equal(missing.languageServers[0].enabled, true);
  const moved = { ...server(), command: 'D:/new/tools/typescript-language-server.cmd' };
  const restored = reconcileLocalComponents(missing, report([moved]));
  assert.equal(languageServerForPath(restored.languageServers, 'view.ts')?.command, moved.command);
  restored.languageServers[0].enabled = false;
  assert.equal(reconcileLocalComponents(restored, report()).languageServers[0].enabled, false);
});

test('自动配置关闭时不新建且所有自动组件停止路由，手动配置保留', () => {
  const settings = configured();
  const next = reconcileLocalComponents({ ...settings, autoDetectLocalComponents: false, languageServers: [...settings.languageServers, manual('.rs')] }, report());
  assert.equal(next.languageServers.length, 2);
  assert.equal(languageServerForPath(next.languageServers, 'view.ts'), undefined);
  assert.equal(languageServerForPath(next.languageServers, 'main.rs')?.id, 'manual');
  assert.match(localComponentStatus(server(), { ...base(), autoDetectLocalComponents: false }), /关闭/);
  assert.deepEqual(automaticLanguageServers({ ...settings, autoDetectLocalComponents: false }), []);
});

test('删除记住忽略项，扫描不复活；清空忽略后允许恢复', () => {
  const settings = configured();
  const removed = { ...settings, ...removeLanguageServer(settings, settings.languageServers[0].id) };
  assert.deepEqual(removed.ignoredLocalComponents, ['typescript-language-server']);
  assert.equal(reconcileLocalComponents(removed, report()).languageServers.length, 0);
  assert.match(localComponentStatus(server(), removed), /已忽略/);
  assert.equal(reconcileLocalComponents({ ...removed, ignoredLocalComponents: [] }, report()).languageServers.length, 1);
  assert.deepEqual(removeLanguageServer({ ...base(), languageServers: [manual()] }, 'manual').ignoredLocalComponents, []);
});

test('编辑自动配置转为手动且保留React条目ID，自动扫描不覆盖', () => {
  const settings = configured();
  const id = settings.languageServers[0].id;
  for (const patch of [{ command: 'D:/custom/lsp.exe' }, { args: '--custom' }, { extensions: '.other' }]) {
    const edited = { ...settings, ...editLanguageServer(settings, id, patch) };
    assert.equal(edited.languageServers[0].id, id);
    assert.equal(edited.languageServers[0].autoDetected, undefined);
    assert.deepEqual(reconcileLocalComponents(edited, report()), edited);
    assert.ok(edited.ignoredLocalComponents?.includes('typescript-language-server'));
  }
  const renamed = { ...settings, ...editLanguageServer(settings, id, { name: '自己的名字', enabled: false }) };
  assert.equal(isAutomaticallyManagedLanguageServer(renamed.languageServers[0]), true);
  assert.equal(reconcileLocalComponents(renamed, report()).languageServers[0].name, '自己的名字');
  assert.equal(editLanguageServer(base(), 'missing', {}).languageServers?.length, 0);
});

test('从外部改过的配置视为手动，不因旧来源标记被覆盖', () => {
  const settings = configured();
  settings.languageServers[0].command = 'custom-tool';
  assert.equal(isAutomaticallyManagedLanguageServer(settings.languageServers[0]), false);
  assert.deepEqual(reconcileLocalComponents(settings, report()), settings);
  assert.match(localComponentStatus(server(), settings), /手动配置/);
  assert.equal(languageServerConfigurationSignature(manual()), JSON.stringify(['custom-lsp', '', '.ts']));
});

test('缺失与被其他配置覆盖的状态不伪装成已自动配置', () => {
  assert.match(localComponentStatus({ ...server(), command: null }, base()), /未发现/);
  assert.match(localComponentStatus(server(), { ...base(), languageServers: [manual('.ts .tsx')] }), /保留现有/);
});

test('历史设置兼容并保留自动来源，关闭开关从存储读取也不能启用自动组件', () => {
  const settings = configured();
  saveAgentSettings(settings);
  assert.equal(getAgentSettings().languageServers[0].autoDetected?.available, true);
  saveAgentSettings({ ...settings, autoDetectLocalComponents: false });
  assert.equal(getAgentSettings().languageServers[0].autoDetected?.available, false);
  saveAgentSettings({ ...base(), autoDetectLocalComponents: undefined, ignoredLocalComponents: undefined });
  assert.equal(getAgentSettings().autoDetectLocalComponents, true);
  assert.deepEqual(getAgentSettings().ignoredLocalComponents, []);
});

test('自动条目与手动接管的原生请求ID不同，诊断复用相同规则', async () => {
  const calls: Array<{ command: string; args: any }> = [];
  const automatic = configured().languageServers[0];
  Object.assign(globalThis.window, { __TAURI_INTERNALS__: { invoke: async (command: string, args: any) => { calls.push({ command, args }); return []; } } });
  await findSemanticDefinition(automatic, { path: 'file.ts', line: 1, workspacePath: 'D:/project' });
  assert.equal(calls[0].args.request.server_id, automatic.id);
  assert.deepEqual(calls[0].args.request.args, ['--stdio']);
  const edited = { ...automatic, command: 'custom-lsp', autoDetected: undefined };
  await findSemanticDefinition(edited, { path: 'file.ts', line: 1 });
  await fetchFileDiagnostics(edited, { path: 'file.ts' });
  assert.equal(calls[1].args.request.server_id, 'manual-' + automatic.id);
  assert.equal(calls[2].args.request.server_id, 'manual-' + automatic.id);
  delete (globalThis.window as any).__TAURI_INTERNALS__;
});
