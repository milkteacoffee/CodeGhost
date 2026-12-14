import React from 'react';
import { createRoot } from 'react-dom/client';
import { RefactorRecovery } from '../components/RefactorRecovery';
import type { RecoveryList } from '../api/refactor';

const output = document.createElement('pre');
output.id = 'result';
document.body.append(output);
const container = document.createElement('main');
document.body.append(container);
const root = createRoot(container);
const calls: Array<{ workspace: string; request: Record<string, unknown> }> = [];
let allowed = false;
let failList = false;
let changes = 0;
let completeRollback: ((value: unknown) => void) | undefined;
const records = (workspace: string): RecoveryList => ({
  batches: [{ id: `${workspace}-batch`, label: workspace, status: 'committed', changed: ['src/a.ts'], reverted: [], conflicts: [] }],
  isolations: workspace.endsWith('B') ? [{ id: 'leftover', taskId: '遗留候选', path: 'D:/candidate', pathIdentity: 'identity-B', paths: ['src/b.ts'], status: 'ready' }] : [],
});
window.__CODEGHOST_TEST__ = true;
window.confirm = () => allowed;
window.__TAURI_INTERNALS__ = { invoke: async (_command: string, args: any) => {
  calls.push({ workspace: args.workspacePath, request: args.request });
  if (args.request.operation === 'list_recoveries') {
    if (failList) throw new Error('本地记录损坏');
    return records(args.workspacePath);
  }
  if (args.request.operation === 'rollback_batch') return new Promise(resolve => { completeRollback = resolve; });
  if (args.request.operation === 'cleanup_isolation') return { id: 'leftover', status: 'cleaned' };
  throw new Error('意外原生命令');
} } as typeof window.__TAURI_INTERNALS__;
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
const waitFor = async (predicate: () => boolean) => {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error('组件等待超时');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};
const button = (text: string) => {
  const found = [...container.querySelectorAll('button')].find(item => item.textContent === text);
  if (!found) throw new Error(`未找到按钮：${text}`);
  return found;
};
const render = (workspace: string) => root.render(<RefactorRecovery key={workspace} workspacePath={workspace} onChanged={async () => { changes++; }} />);
async function test() {
  render('D:/A');
  await waitFor(() => container.textContent?.includes('D:/A') === true);
  assert(calls.every(call => call.request.operation === 'list_recoveries'), '挂载不得自动恢复或清理');
  button('确认回退本批').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert(!calls.some(call => call.request.operation === 'rollback_batch'), '取消确认不得写入');
  allowed = true;
  button('确认回退本批').click();
  await waitFor(() => Boolean(completeRollback));
  assert(button('确认回退本批').disabled, '运行中不得重复回退');
  render('D:/B');
  await waitFor(() => container.textContent?.includes('D:/B') === true);
  completeRollback!({ status: 'recovery_required', error: '旧工作区迟到冲突' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert(!container.textContent?.includes('旧工作区迟到冲突') && !container.textContent?.includes('D:/A'), '旧回调不得污染新工作区');
  assert(changes === 0, '旧回调不得触发新工作区刷新');
  button('确认清理隔离').click();
  await waitFor(() => changes === 1);
  const cleanup = calls.find(call => call.request.operation === 'cleanup_isolation');
  assert(cleanup?.workspace === 'D:/B' && cleanup.request.expected_identity === 'identity-B' && cleanup.request.confirmed === true, '清理必须携带当前工作区身份与确认');
  failList = true;
  button('刷新记录').click();
  await waitFor(() => container.querySelector('[role=alert]')?.textContent === 'Error: 本地记录损坏');
  render('');
  await waitFor(() => container.childElementCount === 0);
  output.textContent = JSON.stringify({ status: 'passed', boundary: '真实React DOM；原生调用为明确Mock，不等同桌面EXE端到端验收', tests: [
    '只列记录不自动恢复', '取消确认无写入', '重复点击防护', '跨工作区迟到结果隔离', '身份校验清理参数', '读取失败可见', '无工作区不显示',
  ] });
}
void test().catch(error => { output.textContent = JSON.stringify({ status: 'failed', error: String(error) }); });
