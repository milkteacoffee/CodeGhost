import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { executeActionPrompt, parseActionPrompt, restoreActionPrompt } from '../api/actionPrompt';
import { ActionPromptCard } from '../components/ActionPromptCard';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { classifyToolFailure, createToolRepeatGuard, executeWithReadRecovery } from '../api/toolRecovery';
import { formatToolResults } from '../api/toolOutput';
import { inlineCodeKind } from '../api/markdownSemantics';
import { checkpointRelativePath } from '../api/checkpoint';

Object.assign(globalThis, { React });
const prompt = { question: '要记录这个待办吗？', actions: [{ label: '确认记下', value: 'yes', variant: 'primary' }, { label: '暂不处理', value: 'no', variant: 'ghost' }] };
const call = { name: 'web_fetch', arguments: { url: 'https://example.com' } };
const failure = { success: false, error: '网页连接或读取失败，请检查地址、DNS 与网络' };

test('检查点IPC把当前项目绝对目标变为原生相对路径，保留文件名并拒绝越界', () => {
  assert.equal(checkpointRelativePath('D:/Project', 'D:/Project/sub/File.ts'), 'sub/File.ts');
  assert.equal(checkpointRelativePath('D:/Project', 'd:\\project\\src\\ file .ts'), 'src/ file .ts');
  assert.equal(checkpointRelativePath('/project', './sub/file.ts'), 'sub/file.ts');
  assert.equal(checkpointRelativePath('D:/Project', '\\\\?\\D:\\Project\\file.ts'), 'file.ts');
  for (const path of ['D:/Project-other/file.ts', 'D:/outside/file.ts', '../file.ts', 'sub/../file.ts', 'D:/Project', 'file.ts:stream']) assert.throws(() => checkpointRelativePath('D:/Project', path));
  assert.throws(() => checkpointRelativePath('/Project', '/project/file.ts'));
});

test('提问参数有界、唯一；真实回答作为工具结果返回，不创建任何执行授权', async () => {
  const parsed = parseActionPrompt(prompt);
  assert.equal(parsed.actions.length, 2);
  const result = await executeActionPrompt(prompt, async () => 'yes');
  assert.equal(result.success, true); assert.equal(result.result?.authorization, 'answer-only');
  assert.equal(result.result?.text, '用户选择了：确认记下');
  assert.equal((await executeActionPrompt(prompt)).success, false);
  assert.equal((await executeActionPrompt(prompt, async () => 'unknown')).success, false);
  for (const invalid of [null, {}, { ...prompt, actions: [] }, { ...prompt, question: 'x'.repeat(1201) }, { ...prompt, actions: [prompt.actions[0], prompt.actions[0]] }, { ...prompt, actions: [{ label: 'x', value: 'x', variant: 'execute' }] }]) {
    assert.throws(() => parseActionPrompt(invalid));
  }
});

test('自动决策只用唯一推荐，保留回答边界和停止信号', async () => {
  const manual = async () => { throw new Error('不应等待用户'); };
  for (const actions of [[...prompt.actions].reverse(), [{ label: '暂缓', value: 'no' }, { label: '记下（推荐）', value: 'yes' }], [prompt.actions[0]]]) {
    const answer = await executeActionPrompt({ ...prompt, actions }, manual, undefined, true);
    assert.equal(answer.result?.value, 'yes');
    assert.equal(answer.result?.authorization, 'answer-only');
    assert.equal(answer.result?.type, 'action_prompt_decision');
  }
  for (const variant of ['primary', 'ghost']) {
    const answer = await executeActionPrompt({ ...prompt, actions: prompt.actions.map(action => ({ ...action, variant })) }, manual, undefined, true);
    assert.equal(answer.result?.value, undefined);
    assert.match(answer.result?.text ?? '', /自主决定/);
  }
  await assert.rejects(executeActionPrompt(prompt, manual, AbortSignal.abort(), true), /abort/i);
  await assert.rejects(executeActionPrompt({ ...prompt, actions: [] }, manual, undefined, true), /格式无效/);
});

test('停止可取消未响应宿主，历史导入不恢复pending回调', async () => {
  const controller = new AbortController();
  const waiting = executeActionPrompt(prompt, () => new Promise(() => {}), controller.signal);
  controller.abort(); await assert.rejects(waiting);
  const restored = restoreActionPrompt({ ...prompt, id: 'prompt-1', status: 'pending' })!;
  assert.equal(restored.status, 'cancelled');
  const answered = restoreActionPrompt({ ...prompt, id: 'prompt-1', status: 'answered', selected: 'yes' })!;
  const html = renderToStaticMarkup(<ActionPromptCard prompt={answered} />);
  assert.match(html, /您已确认：确认记下/); assert.equal((html.match(/<button/g) ?? []).length, 0);
  assert.doesNotMatch(html, /暂不处理|cg-action-prompt-actions/);
  assert.throws(() => restoreActionPrompt({ ...answered, selected: 'unlisted' }));
});

test('只读短暂失败最多三次，有回执；持续失败和Retry-After超预算不提前重试', async () => {
  let count = 0; const delays: number[] = [];
  const wait = async (ms: number) => { delays.push(ms); };
  const result = await executeWithReadRecovery(call, async () => ++count < 3 ? failure : { success: true, result: 'body' }, undefined, undefined, wait);
  assert.equal(count, 3); assert.equal(result.success, true); assert.equal(result.recovery?.attempts, 3);
  assert.equal(result.recovery?.failures?.length, 2); assert.deepEqual(delays, [400, 800]);
  count = 0;
  const exhausted = await executeWithReadRecovery(call, async () => { count++; return failure; }, undefined, undefined, wait);
  assert.equal(count, 3); assert.equal(exhausted.success, false);
  assert.match(formatToolResults([exhausted], [call]), /transient-read/);
  count = 0;
  await executeWithReadRecovery(call, async () => { count++; return { success: false, error: 'HTTP 429', retryAfterMs: 60_000 }; }, undefined, undefined, wait);
  assert.equal(count, 1);
  delays.length = 0;
  await executeWithReadRecovery(call, async () => ++count === 2 ? { success: false, error: 'HTTP 429', retryAfterMs: 1200 } : { success: true }, undefined, undefined, wait);
  assert.deepEqual(delays, [1200]);
});

test('权限、取消、参数和写操作不自动重放；成功读取不能重置相同失败签名', async () => {
  for (const error of ['Permission denied', 'HTTP 403', '网页不能访问本机', 'SANDBOX_PREPARATION_TIMEOUT', '参数错误']) {
    let count = 0; await executeWithReadRecovery(call, async () => { count++; return { success: false, error }; }); assert.equal(count, 1, error);
  }
  for (const name of ['exec_command', 'delete_file', 'git_commit', 'git_push', 'mcp_call_tool']) {
    let count = 0; const write = { name, arguments: { cmd: 'git', args: ['push'] } };
    await executeWithReadRecovery(write, async () => { count++; return { success: false, error: 'network timeout' }; });
    assert.equal(count, 1); assert.equal(classifyToolFailure(write, { success: false, error: 'network timeout' }), 'outcome-unknown');
    const guard = createToolRepeatGuard(); guard.observe(write, { success: false, error: 'network timeout' });
    guard.observe({ name: 'read_file', arguments: { path: 'other' } }, { success: true });
    assert.match(guard.before(write)!.error!, /REPEATED_TOOL_FAILURE/);
  }
  const local = { name: 'exec_command', arguments: { cmd: 'cmd', args: ['rmdir'] } }, guard = createToolRepeatGuard();
  guard.observe(local, { success: false, error: 'WINDOWS_SHELL_ARGUMENTS_REQUIRED' }); assert.equal(guard.before(local), undefined);
  guard.observe(local, { success: false, error: 'WINDOWS_SHELL_ARGUMENTS_REQUIRED' }); assert(guard.before(local));
  assert.equal(guard.before({ ...local, arguments: { cmd: 'cmd', args: ['/c', 'echo', 'fixed'] } }), undefined);
  const controller = new AbortController(); let count = 0;
  await assert.rejects(executeWithReadRecovery(call, async () => { count++; return failure; }, controller.signal, undefined, async () => { controller.abort(); }));
  assert.equal(count, 1);
});

test('Markdown分开指令、路径和明确错误，保留链接、围栏和安全转义', () => {
  assert.equal(inlineCodeKind('git clone'), 'command'); assert.equal(inlineCodeKind('src/App.tsx'), 'path');
  assert.equal(inlineCodeKind('project could not be found'), 'error'); assert.equal(inlineCodeKind('1/2'), 'command');
  const html = renderToStaticMarkup(<ResponseMarkdown text={'执行 `git clone`，读取 `src/App.tsx` 和 ./src/main.ts。\n\n`EACCES`：project could not be found or you don\'t have permission\n\ngit.inboyu.com\n\n不会失败。<script>alert(1)</script>\n\n```text\nEACCES src/main.ts\n```'} />);
  assert.match(html, /md-inline-command/); assert.match(html, /md-inline-path/); assert.match(html, /md-inline-error/);
  assert.match(html, /md-semantic-path/); assert.match(html, /md-semantic-error/);
  assert.match(html, /response-link-mark/); assert.match(html, /href="https:\/\/git.inboyu.com"/);
  assert.doesNotMatch(html, /<script>/); assert.match(html, /不会失败/);
});
