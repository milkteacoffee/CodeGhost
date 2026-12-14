import React from 'react';
import { createRoot } from 'react-dom/client';
import { UsageBudgetSettings } from '../components/UsageBudgetSettings';
import { ModalApproval } from '../components/ModalApproval';
import { persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { USAGE_BUDGET_KEY } from '../api/usageBudget';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { taskBudgetApprovalRequest } from '../api/taskBudgetApproval';
const invoke = createPersistentKvFixture(async () => null);
Object.assign(window, { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } } });
const host = document.createElement('main'); document.body.append(host);
const result = document.createElement('div'); result.id = 'result'; document.body.append(result);
const root = createRoot(host);
const wait = () => new Promise(resolve => setTimeout(resolve, 100));
const check = (condition: unknown, reason: string) => { if (!condition) throw new Error(reason); };
async function test() {
  persistentStorage.setItem(USAGE_BUDGET_KEY, '{}'); await flushPersistentKv();
  root.render(<UsageBudgetSettings />); await wait();
  const label = [...host.querySelectorAll('label')].find(item => item.textContent?.includes('每个任务花费上限'))!;
  const input = label.querySelector('input')!;
  check(input, '每个任务花费上限输入未渲染');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2.5');
  input.dispatchEvent(new Event('input', { bubbles: true })); await wait();
  [...host.querySelectorAll('button')].find(item => item.textContent === '保存花费上限')!.click(); await wait();
  check(JSON.parse(persistentStorage.getItem(USAGE_BUDGET_KEY)!).task === 2.5, '点击保存未生效');
  let approved = 0; let rejected = 0;
  const approval = taskBudgetApprovalRequest({ spent: 2.5, limit: 2.5, increment: 2.5, unpriced: 0 });
  root.render(<ModalApproval pending={{ toolName: approval.tool.name, summary: approval.summary, detail: '', highRisk: approval.highRisk }}
    onApprove={() => { approved++; }} onReject={() => { rejected++; }} onApproveAll={() => { throw new Error('不允许全部放行'); }} />);
  await wait();
  check(host.textContent?.includes(approval.summary), '生产费用摘要未完整显示');
  check(host.textContent?.includes('本机已记录花费 ¥2.5000'), '当前已记录花费不可见');
  check(!host.textContent?.includes('全部放行'), '花费上限确认出现全部放行');
  check(host.textContent?.includes('只允许当前这一次请求，下一次仍会询问'), '零额度说明缺失');
  const buttons = [...host.querySelectorAll('button')];
  check(buttons.find(item => item.textContent === '确认并继续')?.getAttribute('aria-label') === '确认并继续', '继续按钮无障碍名称不一致');
  check(buttons.find(item => item.textContent === '停止任务')?.getAttribute('aria-label') === '停止任务', '停止按钮无障碍名称不一致');
  buttons.find(item => item.textContent === '确认并继续')!.click();
  buttons.find(item => item.textContent === '停止任务')!.click();
  check(approved === 1 && rejected === 1, '确认/拒绝事件未绑定');
  const dialog = host.querySelector('[role="dialog"]')!;
  check(dialog.getBoundingClientRect().width > 0 && getComputedStyle(dialog).display !== 'none', '确认框不可见');
  const samples = [
    { spent: 1.25, limit: 1, increment: 1, unpriced: 3, requested: 0.2 },
    { spent: 1e-7, limit: 1e-7, increment: 1e-7, unpriced: 0, requested: 1e-9 },
    { spent: 0, limit: 0, increment: 0, unpriced: 0 },
  ];
  const summaries: string[] = [];
  for (const sample of samples) {
    const request = taskBudgetApprovalRequest(sample);
    root.render(<ModalApproval pending={{ toolName: request.tool.name, summary: request.summary, detail: '', highRisk: request.highRisk }}
      onApprove={() => { approved++; }} onReject={() => { rejected++; }} />);
    await wait();
    check(host.textContent?.includes(request.summary), '费用摘要分支在真实页面中丢失');
    check(!host.textContent?.includes('全部放行'), '费用确认不应出现批量授权');
    summaries.push(request.summary);
  }
  result.textContent = 'BUDGET_BEGIN' + JSON.stringify({ passed: true, savedTask: 2.5, approved, rejected, summaries, dialogVisible: true, ipc: 'explicit-fixture' }) + 'BUDGET_END';
}
test().catch(error => { result.textContent = 'BUDGET_BEGIN' + JSON.stringify({ passed: false, error: String(error) }) + 'BUDGET_END'; });
