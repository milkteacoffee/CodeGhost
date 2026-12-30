import assert from 'node:assert/strict';
import './ssr-css-loader';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { taskResultPresentation } from '../api/taskResultPresentation';
import type { Message } from '../data/types';
import type { TaskArtifact } from '../api/artifacts';

const { TaskResultDetails } = await import('../components/TaskResultDetails');
const { TaskArtifacts } = await import('../components/TaskArtifacts');
const { ResultSummaryContext } = await import('../components/resultSummaryContext');
const { longDevelopmentPauseText } = await import('../api/longDevelopment');
const { DevelopmentActivity } = await import('../components/DevelopmentActivity');
const { createActivityStore } = await import('../api/agentActivity');

test('普通指令失败在执行过程亮黄灯，非指令失败不套用指令黄灯', () => {
  const previousDocument = globalThis.document;
  (globalThis as any).document = { hidden: false };
  try {
    const store = createActivityStore();
    const run = store.begin('command-warning', 'D:/fixture');
    for (const tool of [{ name: 'exec_command', arguments: { cmd: 'git', args: ['status'] } },
      { name: 'read_file', arguments: { path: 'missing.ts' } }]) {
      run.toolStarted(tool); run.toolFinished(tool, { success: false, error: '合成操作失败', result: { success: false, exit_code: 1 } });
    }
    run.publish({ phase: 'attention', detail: '指令警告' });
    const markup = renderToStaticMarkup(<DevelopmentActivity activity={store.get('command-warning')!} />);
    assert.match(markup, /data-status="failed" data-warning="true"[^>]*data-tool="exec_command"/);
    assert.equal((markup.match(/data-warning="true"/g) || []).length, 1);
  } finally { (globalThis as any).document = previousDocument; }
});

test('自动恢复后的执行摘要保留历史失败，但不再显示当前失败红色提示', () => {
  const previousDocument = globalThis.document;
  (globalThis as any).document = { hidden: false };
  try {
    const store = createActivityStore();
    const run = store.begin('recovered', 'D:/fixture');
    const command = { name: 'exec_command', arguments: { cmd: 'type', args: ['README.md'] } };
    run.toolStarted(command);
    run.toolFinished(command, { success: false, result: { success: false, exit_code: 1 } });
    const read = { name: 'read_file', arguments: { path: 'README.md' } };
    run.toolStarted(read); run.toolFinished(read, { success: true, result: 'complete file' });
    run.finish('done', '已完成');
    const markup = renderToStaticMarkup(<DevelopmentActivity activity={store.get('recovered')!} />);
    assert.match(markup, /development-history-failures/);
    assert.match(markup, /历史失败/);
    assert.doesNotMatch(markup, /class="development-failure"/);
  } finally {
    (globalThis as any).document = previousDocument;
  }
});

const file: TaskArtifact = { id: 'file', kind: 'change', title: 'file.ts', path: 'file.ts', status: 'ok' };
const render = (message: Message, reason?: string) => renderToStaticMarkup(<TaskResultDetails
  message={message} workspacePath="D:/synthetic" onPrepare={() => undefined} followupReason={() => reason}>
  {() => { throw new Error('默认折叠不得挂载成果、用量或文件读取'); }}
</TaskResultDetails>);

test('许愿暂停正文已说明原因时，首行仍可继续，详情不重复空成果和禁用操作', () => {
  const longDevelopment = { targetMs: 60000, elapsedMs: 60000, stages: 1, pause: 'time' as const,
    wish: { tokenLimit: 100000, usedTokens: 100000, estimated: true } };
  const message: Message = { t: 'agent', taskInterruption: 'long-development', text: longDevelopmentPauseText(longDevelopment),
    longDevelopment, durationMs: 60000, usage: { inputTokens: 95000, outputTokens: 5000, estimated: true } };
  const collapsed = render(message);
  assert.match(collapsed, /准备继续处理/);
  assert.match(collapsed, /1 分 · ≈100K Token/);
  assert.doesNotMatch(collapsed, /许愿已暂停/);
  const expanded = renderToStaticMarkup(<ResultSummaryContext.Provider value="task-resume">
    <TaskArtifacts completion={{ disabled: false, undoDisabled: true, undoReason: '无存档', onUndo() {}, onContinue() {},
      interruption: 'long-development', onPrepareResume() {} }}><span>用量与耗时</span></TaskArtifacts>
  </ResultSummaryContext.Provider>);
  assert.match(expanded, /用量与耗时/);
  assert.doesNotMatch(expanded, /交付与操作|本轮没有|打开看看|撤销这次修改|接着改|准备继续原任务|持续开发尚未/);
});

test('无文件的调研可查命令及费用，不提示补交，不隐藏有效撤销入口', () => {
  const message: Message = { t: 'agent', runId: 'inspection', delivery: { required: false, changedPaths: [] },
    artifacts: [{ id: 'check', kind: 'command', title: '核对目录', status: 'failed' }] };
  const collapsed = render(message);
  assert.match(collapsed, /1 条命令/);
  assert.doesNotMatch(collapsed, /准备补交|尚未交付/);
  const expanded = renderToStaticMarkup(<ResultSummaryContext.Provider value="summary">
    <TaskArtifacts artifacts={message.artifacts} completion={{ disabled: false, undoDisabled: false, undoReason: '可撤销', onUndo() {}, onContinue() {} }} />
  </ResultSummaryContext.Provider>);
  assert.match(expanded, /撤销这次修改/);
  assert.match(expanded, /执行历史（1 条命令，1 条含失败）/);
  assert.doesNotMatch(expanded, /打开看看|接着改/);
  const costOnly: Message = { t: 'agent', requestCosts: { cost: 0, requests: 1, unknownRequests: 1, retryRequests: 0, failureRetryCost: 0, failureRetryUnknownRequests: 0 } };
  assert.match(render(costOnly), /用量详情/);
  assert.doesNotMatch(render({ t: 'agent', taskInterruption: 'stalled' }), /<details/);
  const both = render({ t: 'agent', runId: 'paused', taskInterruption: 'stalled', delivery: { required: true, changedPaths: [] } });
  assert.match(both, /准备继续处理/);
  assert.match(both, /交付与操作/);
});

test('待检查与待补交的按钮标明各自用途', () => {
  assert.match(render({ t: 'text', verification: { status: 'not-run' } }), />准备检查<\/button>/);
  assert.match(render({ t: 'text', delivery: { required: true, changedPaths: [] } }), />准备补交<\/button>/);
});

test('纯聊天不产生空交付卡，有用量时只提供轻量入口', () => {
  assert.equal(render({ t: 'text', text: '你好', runId: 'chat' }), '');
  const message: Message = { t: 'text', runId: 'chat', usage: { inputTokens: 2, outputTokens: 1 } };
  assert.equal(taskResultPresentation(message).hasExecution, false);
  assert.match(render(message), /用量详情/);
  assert.doesNotMatch(render(message), /打开看看|撤销|准备继续处理|交付与操作/);
  assert.match(render({ t: 'text', durationMs: 0 }), /用量详情/);
});

test('普通成功结果默认不挂载重型内容，不自行发送或修改消息', () => {
  const message: Message = { t: 'agent', runId: 'one', artifacts: [file], verification: { status: 'passed' } };
  const before = JSON.stringify(message);
  assert.match(render(message), /执行详情.*1 个文件/);
  assert.doesNotMatch(render(message), /task-result-warning|task-artifacts|准备继续处理/);
  assert.equal(JSON.stringify(message), before);
});

test('六种执行中断与真实验证失败在折叠外保留，草稿原因禁用而不自动续做', () => {
  for (const taskInterruption of ['execution-limit', 'stalled', 'command-failed', 'edit-failed', 'steps-incomplete', 'summary-failed'] as const) {
    const message: Message = { t: 'text', taskInterruption, verification: { status: 'failed' } };
    assert.equal(taskResultPresentation(message).followup, taskInterruption === 'command-failed' ? 'verification' : 'task-resume');
    const markup = render(message, '请先处理当前草稿');
    assert.match(markup, /role="status"/); assert.match(markup, /验证未通过/);
    assert.match(markup, /disabled=""/); assert.doesNotMatch(markup, /请先处理当前草稿/);
  }
  const invalid = { t: 'text', taskInterruption: '__proto__' } as unknown as Message;
  assert.equal(taskResultPresentation(invalid).hasDetails, false);
});

test('缺交付、未复验、旧产物失败和未完成不会被折叠成成功', () => {
  const missing: Message = { t: 'text', delivery: { required: true, changedPaths: [] } };
  assert.equal(taskResultPresentation(missing).followup, 'delivery'); assert.match(render(missing), /本次文件尚未交付/);
  const pending: Message = { t: 'agent', delivery: { required: true, changedPaths: ['file.ts'] } };
  assert.equal(taskResultPresentation(pending).followup, 'verification-check'); assert.match(render(pending), /尚未验证/);
  assert.equal(taskResultPresentation({ t: 'text', verification: { status: 'failed' } }).followup, 'verification');
  const artifacts: TaskArtifact[] = [{ ...file, status: 'failed' }, { ...file, id: 'pending', status: 'pending' },
    { id: 'verify', kind: 'verification', title: '验证', status: 'pending' }];
  assert.match(render({ t: 'text', artifacts }), /尚未验证.*1 项操作失败.*1 项操作未完成/);
  assert.match(render({ t: 'text', artifacts: [{ ...artifacts[2], status: 'failed' }] }), /验证未通过/);
});

test('图片音视频成果保持对话直显，前八份以外保留在详情不重复挂载', () => {
  const media: TaskArtifact[] = Array.from({ length: 10 }, (_, index) => ({ ...file, id: `media-${index}`, path: `media-${index}.png`,
    generated: { path: `media-${index}.png`, kind: index === 1 ? 'video' : index === 2 ? 'audio-speech' : 'image', bytes: 128,
      sha256: 'a'.repeat(64), mime: 'image/png', endpointId: 'synthetic', model: 'synthetic', prompt: 'synthetic', costBasis: 'unknown' } }));
  const presentation = taskResultPresentation({ t: 'agent', artifacts: [...media, file] });
  assert.equal(presentation.generated.length, 8); assert.equal(presentation.detailArtifacts.length, 3);
  assert.equal(presentation.detailArtifacts[0], media[8]); assert.equal(presentation.detailArtifacts[2], file);
  const markup = render({ t: 'agent', artifacts: media });
  assert.match(markup, /多模态生成成果/); assert.match(markup, /data-kind="视频"/); assert.match(markup, /data-kind="音频"/);
  assert.equal((markup.match(/class="generated-result"/g) ?? []).length, 8);
  assert.match(markup, /10 个文件/);
});
