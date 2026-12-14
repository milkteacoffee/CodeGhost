import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { markStopUnconfirmed, getStopUnconfirmed } from '../src/api/executionFailure.ts';
import { closeDesktopFailure, interruptedDesktopResponse, projectDesktopFailure, restoreDesktopStopRecord } from '../src/api/desktopFailure.ts';
import { sessionHistory } from '../src/api/sessionHistory.ts';
import { serializeSessionStorage } from '../src/api/sessionPersistence.ts';
import { StopFailureEvidence } from '../src/components/StopFailureEvidence.tsx';
import { recoverInterruptedSession } from '../src/api/sessionRecovery.ts';
import { parsePortableSession, sessionToPortableJson } from '../src/api/sessionPortable.ts';
import { parseSessionMarkdown, sessionToMarkdown } from '../src/api/sessionExport.ts';

// Node tsx defaults to classic JSX for this script; production Vite uses react-jsx.
globalThis.React = React;
const fact = { kind: 'git_stop_unconfirmed', operation: '状态', cleanup_timeout_ms: 2000,
  process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: '返回false' };
const context = { sourceTaskId: 'writer', tasks: [{ id: 'writer', title: '写任务', status: 'failed', stopFailure: fact,
  isolationRecovery: { id: 'recovery-1', path: 'D:/fixture/保留候选', workspacePath: 'D:/fixture', cleanup: 'deferred' },
  nested: { sourceTaskId: 'leaf', tasks: [{ id: 'leaf', title: '嵌套任务', status: 'failed', stopFailure: { ...fact, operation: '差异' } }] } }] };
const stopped = () => markStopUnconfirmed(new Error('原始停止错误'), fact, context,
  [{ stage: 'tool_observer', message: '工具观察失败' }, { stage: 'subtask_observer', message: '子任务观察失败' }]);
const baseSession = (messages, extra = {}) => ({ id: 'fixture', title: 'fixture', model: 'fixture', time: '12:00',
  status: 'err', badge: ['err', '停止未确认'], meta: '停止未确认', messages, files: [], chips: [], ...extra });

test('中断正文绑定原始任务，标记不完整，不伪造费用、验证或原生推理状态', () => {
  const identity = { runId: 'fixture:1', taskWorkspacePath: 'D:/fixture', checkpointRunId: 'checkpoint', time: '12:00' };
  for (const cancelled of [true, false]) {
    const message = interruptedDesktopResponse({ streamText: ' 已接收正文。 ', streamThinking: '不作为正文保存' },
      { ...identity, cancelled });
    assert.deepEqual(Object.keys(message).sort(), ['checkpointRunId', 'partialResponse', 'runId', 't', 'taskWorkspacePath', 'text', 'time']);
    assert.equal(message.t, 'text');
    assert.equal(message.partialResponse, true);
    for (const [key, value] of Object.entries(identity)) assert.equal(message[key], value);
    assert.match(message.text, cancelled ? /用户停止/ : /执行异常/);
    assert.match(message.text, /不代表完整回复、操作成功或任务完成。\n\n已接收正文。$/);
    assert.ok(!message.text.includes('不作为正文保存'));
  }
});

test('没有可展示正文时不制造回复，凭据和未完成密钥后缀按流式显示规则隐藏', () => {
  const identity = { cancelled: true, runId: 'fixture:2', taskWorkspacePath: 'D:/fixture', time: '12:01' };
  for (const snapshot of [{}, { streamText: ' \n\t' }, { streamThinking: '只有思考摘要' }]) {
    assert.equal(interruptedDesktopResponse(snapshot, identity), undefined);
  }
  const token = 'sk-' + 'aB9'.repeat(14);
  const message = interruptedDesktopResponse({ streamText: `已接收安全正文。\napi_key=${token}\n${token.slice(0, 15)}` }, identity);
  assert.ok(!message.text.includes(token));
  assert.ok(!message.text.includes(token.slice(0, 15)));
  assert.match(message.text, /已接收安全正文/);
});

test('中断正文经真实序列化和重启保持一次，下一轮历史携带未完成边界且不恢复执行', () => {
  const message = interruptedDesktopResponse({ streamText: '需要继续解释的部分结果。' },
    { cancelled: true, runId: 'fixture:3', taskWorkspacePath: 'D:/fixture', time: '12:02' });
  const source = baseSession([{ t: 'user', text: '开始处理' }, message], { badge: ['err', '已中断'] });
  const disk = JSON.parse(serializeSessionStorage({ work: [source] }));
  const restored = recoverInterruptedSession(disk.work[0]);
  assert.equal(restored.messages.length, 2);
  assert.deepEqual(sessionHistory(restored.messages), [{ role: 'user', content: '开始处理' },
    { role: 'assistant', content: message.text }]);
  assert.equal(recoverInterruptedSession(restored), restored);
  assert.equal(restored.status, 'err');
  const portable = parsePortableSession(sessionToPortableJson(restored));
  assert.equal(portable.messages[1].partialResponse, true);
  assert.equal(portable.messages[1].text, message.text);
  assert.equal(portable.messages[1].verification, undefined);
});

test('只有工具结果没有流式正文时也保存中断上下文，不制造任务成功', () => {
  const identity = { cancelled: false, runId: 'fixture:context', taskWorkspacePath: 'D:/fixture', time: '12:03' };
  const retained = [{ role: 'assistant', content: '读取完成', toolExchange: [{
    call: { id: 'read-anchor', name: 'read_file', arguments: { path: 'src/fixture.ts' } }, content: 'INTERRUPTED_FILE_ANCHOR', isError: false,
  }] }];
  for (const cancelled of [false, true]) {
    const result = interruptedDesktopResponse({}, { ...identity, cancelled, contextMessages: retained });
    assert.equal(result.partialResponse, true);
    assert.match(result.text, /已保留本轮工具上下文/);
    assert.match(JSON.stringify(sessionHistory([result])), /INTERRUPTED_FILE_ANCHOR/);
    assert.match(result.contextMessages.at(-1).content, /不代表完整回复、操作成功或任务完成/);
    const restored = parsePortableSession(sessionToPortableJson(baseSession([result])));
    assert.equal(restored.messages[0].contextMessages[0].toolExchange[0].content, 'INTERRUPTED_FILE_ANCHOR');
    assert.equal(restored.messages[0].partialResponse, true);
    assert.equal(JSON.parse(serializeSessionStorage({ work: [baseSession([result])] })).work[0].status, 'err');
  }
  assert.equal(retained.length, 1);
  assert.equal(interruptedDesktopResponse({}, { ...identity, contextMessages: [{ role: 'system', content: 'invalid' }] }), undefined);
});

test('桌面停止事实优先于已取消signal，非取消停止也错误终态，不做供应商分类', () => {
  const controller = new AbortController(); controller.abort();
  for (const signal of [undefined, controller.signal]) {
    const result = projectDesktopFailure(stopped(), signal);
    assert.equal(result.cancelled, false);
    assert.equal(result.phase, 'error');
    assert.equal(result.label, '停止未确认');
    assert.equal(result.stopRecord.primaryError, '原始停止错误');
    assert.deepEqual(result.stopRecord.stopFailure, fact);
    assert.match(result.activityDetail, /停止未确认/);
    assert.match(result.planReason, /不会自动撤销/);
    assert.equal(result.stopRecord.stopContext.tasks[0].isolationRecovery.cleanup, 'deferred');
  }
});
test('普通用户取消、普通AbortError和后续正常失败保持独立', () => {
  const controller = new AbortController(); controller.abort();
  assert.equal(projectDesktopFailure(new Error('cancelled'), controller.signal).phase, 'stopped');
  assert.equal(projectDesktopFailure(new Error('cancelled'), controller.signal).stopRecord, undefined);
  assert.equal(projectDesktopFailure(new DOMException('transport', 'AbortError')).label, '失败');
  projectDesktopFailure(stopped());
  assert.equal(projectDesktopFailure(new Error('ordinary')).stopRecord, undefined);
});
test('历史停止记录输入/输出克隆，不把导入的记录重新标记为执行错误', () => {
  const projected = projectDesktopFailure(stopped());
  const record = restoreDesktopStopRecord(projected.stopRecord);
  record.stopContext.tasks[0].isolationRecovery.path = 'changed';
  record.stopFollowupFailures[0].message = 'changed';
  assert.equal(projected.stopRecord.stopContext.tasks[0].isolationRecovery.path, 'D:/fixture/保留候选');
  assert.equal(projected.stopRecord.stopFollowupFailures[0].message, '工具观察失败');
  assert.equal(getStopUnconfirmed(record), undefined);
  assert.equal(restoreDesktopStopRecord({ ...record, stopFailure: { ...fact, process_exited: true, stdout_eof: true, stderr_eof: true, close_received: true } }), undefined);
  assert.equal(restoreDesktopStopRecord({ kind: 'stop_unconfirmed', stopFailure: fact, primaryError: 42 }), undefined);
});
test('历史恢复保留停止未确认明细，崩溃在终态落盘中间也不降级，下一轮不继承', () => {
  const record = projectDesktopFailure(stopped()).stopRecord;
  const session = baseSession([{ t: 'user', text: '执行' }, { t: 'error', text: record.primaryError, stopRecord: record }]);
  const restored = recoverInterruptedSession(JSON.parse(JSON.stringify(session)));
  assert.deepEqual(restored.messages[1].stopRecord, record);
  assert.equal(restored.badge[1], '停止未确认');
  const interrupted = recoverInterruptedSession({ ...session, status: 'run' });
  assert.equal(interrupted.badge[1], '停止未确认');
  assert.equal(interrupted.messages.length, 2);
  const next = recoverInterruptedSession({ ...session, status: 'run', messages: [...session.messages, { t: 'user', text: '新的任务' }] });
  assert.equal(next.badge[1], '已中断');
});
test('便携JSON往返保留停止事实与嵌套恢复路径，非法记录被丢弃，来源路径不变成授权', () => {
  const record = projectDesktopFailure(stopped()).stopRecord;
  const session = baseSession([{ t: 'user', text: '执行' }, { t: 'error', text: record.primaryError, stopRecord: record }], { workspacePath: 'D:/fixture' });
  const parsed = parsePortableSession(sessionToPortableJson(session));
  assert.deepEqual(parsed.messages[1].stopRecord, record);
  assert.equal(parsed.sourceWorkspace, 'D:/fixture');
  assert.equal(parsed.workspacePath, undefined);
  const invalid = JSON.parse(sessionToPortableJson(session));
  invalid.session.messages[1].stopRecord.stopFailure.kind = 'forged';
  assert.equal(parsePortableSession(JSON.stringify(invalid)).messages[1].stopRecord, undefined);
});
test('有界记录拒绝未知stage，去重并限制任务/层数/文本，明确标记省略', () => {
  const oversized = { kind: 'stop_unconfirmed', primaryError: 'x'.repeat(9000), stopFailure: fact,
    stopContext: { sourceTaskId: 'wide', tasks: Array.from({ length: 100 }, (_, i) => ({ id: String(i), title: 'task', status: 'failed' })) },
    stopFollowupFailures: [{ stage: 'tool_observer', message: 'y'.repeat(5000) }, { stage: 'tool_observer', message: 'second' }, { stage: 'unknown', message: 'unknown' }] };
  const result = restoreDesktopStopRecord(oversized);
  assert.equal(result.primaryError.length, 4096);
  assert.equal(result.stopContext.tasks.length, 64);
  assert.equal(result.stopFollowupFailures.length, 1);
  assert.equal(result.stopFollowupFailures[0].message.length, 2000);
  assert.equal(result.detailsTruncated, true);
  const circular = { sourceTaskId: 'cycle', tasks: [{ id: 'cycle', title: 'cycle', status: 'failed' }] };
  circular.tasks[0].nested = circular;
  assert.equal(restoreDesktopStopRecord({ ...oversized, stopContext: circular }).detailsTruncated, true);
});
test('桌面活动与计划收尾均抛错时，保留原始停止事实并按序各尝试一次', () => {
  const calls = [];
  const error = stopped();
  const controller = new AbortController(); controller.abort();
  const result = closeDesktopFailure(error, controller.signal, {
    finishActivity: (phase, detail) => { calls.push(['activity', phase, detail]); throw new Error('活动通知失败'); },
    interruptPlan: reason => { calls.push(['plan', reason]); throw new Error('计划通知失败'); },
  });
  assert.deepEqual(calls.map(item => item[0]), ['activity', 'plan']);
  assert.equal(calls[0][1], 'error');
  assert.equal(result.cancelled, false);
  assert.equal(result.stopRecord.primaryError, '原始停止错误');
  assert.deepEqual(result.stopRecord.stopFailure, fact);
  assert.deepEqual(result.stopRecord.stopContext.tasks[0].isolationRecovery, context.tasks[0].isolationRecovery);
  assert.deepEqual(result.stopRecord.stopFollowupFailures.map(item => item.stage),
    ['tool_observer', 'subtask_observer', 'activity_observer', 'plan_observer']);
  assert.match(renderToStaticMarkup(React.createElement(StopFailureEvidence, { record: result.stopRecord })), /活动终态观察/);
});
test('收尾保护每阶段保留首条并限制消息，后续任务不串扰', () => {
  const error = stopped();
  const fail = { finishActivity: () => { throw new Error('x'.repeat(4000)); }, interruptPlan: () => { throw new Error('first-plan'); } };
  closeDesktopFailure(error, undefined, fail);
  const result = closeDesktopFailure(error, undefined, { finishActivity: () => { throw new Error('later'); }, interruptPlan: () => { throw new Error('later-plan'); } });
  assert.equal(result.stopRecord.stopFollowupFailures.find(item => item.stage === 'activity_observer').message.length, 2000);
  assert.equal(result.stopRecord.stopFollowupFailures.find(item => item.stage === 'plan_observer').message, 'first-plan');
  const fresh = closeDesktopFailure(stopped(), undefined, { finishActivity: () => {}, interruptPlan: () => {} });
  assert.deepEqual(fresh.stopRecord.stopFollowupFailures.map(item => item.stage), ['tool_observer', 'subtask_observer']);
});
test('普通错误和普通取消收尾回调继续保留原异常传播语义', () => {
  const controller = new AbortController(); controller.abort();
  for (const signal of [undefined, controller.signal]) {
    let planned = false;
    assert.throws(() => closeDesktopFailure(new Error('ordinary'), signal, {
      finishActivity: () => { throw new Error('ordinary-activity'); }, interruptPlan: () => { planned = true; },
    }), /ordinary-activity/);
    assert.equal(planned, false);
    assert.throws(() => closeDesktopFailure(new Error('ordinary'), signal, {
      finishActivity: () => {}, interruptPlan: () => { throw new Error('ordinary-plan'); },
    }), /ordinary-plan/);
  }
});
test('新活动观察失败在本地恢复和便携迁移后仍完整可见', () => {
  const record = closeDesktopFailure(stopped(), undefined, {
    finishActivity: () => { throw new Error('保留活动失败'); }, interruptPlan: () => { throw new Error('保留计划失败'); },
  }).stopRecord;
  const session = baseSession([{ t: 'user', text: '执行' }, { t: 'error', text: record.primaryError, stopRecord: record }]);
  const restored = recoverInterruptedSession(JSON.parse(JSON.stringify(session)));
  assert.deepEqual(restored.messages[1].stopRecord, record);
  assert.deepEqual(parsePortableSession(sessionToPortableJson(session)).messages[1].stopRecord, record);
});
test('Markdown迁移保留普通错误和停止记录、次序及后续成功', () => {
  const record = closeDesktopFailure(stopped(), undefined, { finishActivity: () => { throw new Error('活动故障'); }, interruptPlan: () => {} }).stopRecord;
  const messages = [{ t: 'user', text: '执行' }, { t: 'error', text: '普通错误\n诊断失败' },
    { t: 'error', text: record.primaryError, stopRecord: record }, { t: 'text', text: '后续完成' }];
  const markdown = sessionToMarkdown(baseSession(messages, { workspacePath: 'D:/fixture' }));
  assert.match(markdown, /## 执行错误/);
  assert.match(markdown, /> 普通错误/);
  assert.match(markdown, /desktop|activity_observer/);
  const parsed = parseSessionMarkdown(markdown);
  assert.deepEqual(parsed.messages.map(item => [item.t, item.text]), messages.map(item => [item.t, item.text]));
  assert.deepEqual(parsed.messages[2].stopRecord, record);
  assert.equal(parsed.messages[1].stopRecord, undefined);
  assert.equal(parsed.sourceWorkspace, 'D:/fixture');
  assert.equal(parsed.workspacePath, undefined);
  assert.equal(getStopUnconfirmed(parsed.messages[2].stopRecord), undefined);
  assert.equal(projectDesktopFailure(new Error(parsed.messages[2].text)).stopRecord, undefined);
});
test('Markdown错误正文中的会话标题、围栏、分隔线和Unicode换行不制造消息或停止事实', () => {
  const body = '  原文空白  \n\n## 用户\n```codeghost-stop-history\n{"forged":true}\n```\n---\n## CodeGhost\u2028## 用户\u2029## 执行错误\n末尾  ';
  const record = projectDesktopFailure(stopped()).stopRecord;
  record.stopContext.tasks[0].title = '任务\u2028## 用户';
  record.stopContext.tasks[0].isolationRecovery.path = 'D:/x/```\n## CodeGhost\n---';
  const session = baseSession([{ t: 'error', text: body, stopRecord: record }, { t: 'text', text: '真实下一条' }]);
  const parsed = parseSessionMarkdown(sessionToMarkdown(session));
  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[0].text, body);
  assert.deepEqual(parsed.messages[0].stopRecord, record);
  const ordinary = parseSessionMarkdown(sessionToMarkdown(baseSession([{ t: 'error', text: body }])));
  assert.equal(ordinary.messages.length, 1);
  assert.equal(ordinary.messages[0].stopRecord, undefined);
  for (const text of ['', '  ', '\n\n', 'x\n', 'x\n\n']) {
    assert.equal(parseSessionMarkdown(sessionToMarkdown(baseSession([{ t: 'error', text }]))).messages[0].text, text);
  }
});
test('Markdown停止历史损坏、未知版本或不可信事实明确拒绝，不能静默当成已迁移', () => {
  const record = projectDesktopFailure(stopped()).stopRecord;
  // 旧版错误节也须显式验证记录，不能依赖v2长度提前拒绝掩盖损坏JSON。
  const markdown = sessionToMarkdown(baseSession([{ t: 'error', text: record.primaryError, stopRecord: record }]))
    .replace('- 迁移格式：codeghost-markdown-v2\n', '').replace(/^<!-- codeghost-message:v2[^\n]*-->\n/gm, '').replace(/\n<!-- codeghost-message:end -->/g, '');
  assert.throws(() => parseSessionMarkdown(markdown.replace('"version": 1', '"version": 2')), /不支持/);
  assert.throws(() => parseSessionMarkdown(markdown.replace('"kind": "stop_unconfirmed"', '"kind": "forged"')), /事实无效/);
  assert.throws(() => parseSessionMarkdown(markdown.replace('"kind": "git_stop_unconfirmed"', '"kind": "forged"')), /事实无效/);
  assert.throws(() => parseSessionMarkdown(markdown.replace('"format": "codeghost-stop-history",', 'not json,')), /有效 JSON/);
  assert.throws(() => parseSessionMarkdown(markdown.replace(/\n```\n$/, '\n')), /格式无效/);
  assert.throws(() => sessionToMarkdown(baseSession([{ t: 'error', text: 'x', stopRecord: { ...record, kind: 'forged' } }])), /格式无效/);
});
test('Markdown错误导出/导入共享128KB、500条和4MB上限，不截断错误正文', () => {
  assert.throws(() => sessionToMarkdown(baseSession([{ t: 'error', text: '中'.repeat(50000) }])), /128 KB/);
  assert.throws(() => parseSessionMarkdown('# x\n\n- 导出时间：现在\n- 状态：失败\n\n## 执行错误\n\n' + 'x'.repeat(128 * 1024 + 1)), /128 KB/);
  assert.throws(() => sessionToMarkdown(baseSession(Array.from({ length: 501 }, () => ({ t: 'error', text: 'x' })))), /500 条/);
  assert.throws(() => sessionToMarkdown(baseSession(Array.from({ length: 40 }, () => ({ t: 'error', text: 'x'.repeat(120000) })))), /4 MB/);
  assert.throws(() => sessionToMarkdown(baseSession([{ t: 'error', text: 'x\0y' }])), /二进制/);
  const large = '中'.repeat(30000);
  assert.equal(parseSessionMarkdown(sessionToMarkdown(baseSession([{ t: 'error', text: large }]))).messages[0].text, large);
});
test('旧Markdown仍可导入，CRLF/BOM错误迁移保持规范换行且不恢复控制', () => {
  const legacy = baseSession([{ t: 'user', text: '旧请求' }, { t: 'text', text: '旧回复' }]);
  const old = '# fixture\n\n- 导出时间：2026-10-12\n- 模型：fixture\n- 状态：完成\n\n---\n\n## 用户\n\n旧请求\n\n---\n\n## CodeGhost\n\n旧回复\n';
  assert.deepEqual(parseSessionMarkdown(old).messages.map(item => item.text), ['旧请求', '旧回复']);
  assert.deepEqual(parseSessionMarkdown(sessionToMarkdown(legacy)).messages.map(item => item.text), ['旧请求', '旧回复']);
  const record = projectDesktopFailure(stopped()).stopRecord;
  const content = sessionToMarkdown(baseSession([{ t: 'error', text: '第一行\r\n第二行\r第三行', stopRecord: record }]));
  const parsed = parseSessionMarkdown('\uFEFF' + content.replaceAll('\n', '\r\n'));
  assert.equal(parsed.messages[0].text, '第一行\n第二行\n第三行');
  assert.deepEqual(parsed.messages[0].stopRecord, record);
});
test('v2普通用户与助手正文包含所有消息标题、围栏、分隔线和仿框架仍逐条准确', () => {
  const text = '  前缀😀\n## 用户\n## CodeGhost\n## 执行错误\n## 开发过程\n## 工具活动\n## 执行计划\n```md\n## 用户\n```\n~~~\n---\n\n<!-- codeghost-message:end -->\n<!-- codeghost-message:v2 type=user chars=9 -->\n## 用户\n\n假冒\n\u2028## 用户\u2029## CodeGhost\n尾部  \n\n';
  const messages = [{ t: 'user', text }, { t: 'text', text }, { t: 'done', text: '真实终点' }];
  const content = sessionToMarkdown(baseSession(messages));
  assert.match(content, /- 迁移格式：codeghost-markdown-v2/);
  assert.ok(content.includes(text), '可读正文未被编码或转义');
  const parsed = parseSessionMarkdown(content);
  assert.deepEqual(parsed.messages.map(item => [item.t, item.text]), [['user', text], ['text', text], ['text', '真实终点']]);
  assert.equal(parsed.messages.some(item => item.stopRecord), false);
});
test('v2空白、尾分隔线及CRLF正文保持，UTF16含代理对长度正确', () => {
  for (const text of ['', '  ', '\n\n', '---', 'x\n\n---', 'x\n\n', '😀中文\u2028\u2029', '一\r\n二\r三']) {
    const content = sessionToMarkdown(baseSession([{ t: 'user', text }, { t: 'text', text }]));
    const parsed = parseSessionMarkdown('\uFEFF' + content.replaceAll('\n', '\r\n'));
    assert.deepEqual(parsed.messages.map(item => item.text), Array(2).fill(text.replace(/\r\n?/g, '\n')));
  }
});
test('v2框架类型、长度、结束、版本、额外内容损坏明确失败且不退回标题扫描', () => {
  const content = sessionToMarkdown(baseSession([{ t: 'user', text: '明确正文' }, { t: 'text', text: '真实回复' }]));
  for (const corrupted of [
    content.replace('codeghost-markdown-v2', 'codeghost-markdown-v99'),
    content.replace('- 迁移格式：codeghost-markdown-v2\n', ''),
    content.replace('type=user', 'type=error'),
    content.replace(/chars=(\d+)/, (_, count) => `chars=${Number(count) - 1}`),
    content.replace(/chars=(\d+)/, (_, count) => `chars=${Number(count) + 1}`),
    content.replace('chars=', 'chars=0'),
    content.replace('<!-- codeghost-message:end -->', '<!-- unexpected -->'),
    content + '\n## 用户\n\n夹带正文',
    content.slice(0, -8),
    content.replace('- 迁移格式：codeghost-markdown-v2', '- 迁移格式：codeghost-markdown-v2\n- 迁移格式：codeghost-markdown-v2'),
  ]) assert.throws(() => parseSessionMarkdown(corrupted), /Markdown|版本/);
});
test('v2计划/工具/活动中标题只留在单条可读记录，不恢复运行状态', () => {
  const attack = '说明\n## 用户\n---\n## CodeGhost';
  const messages = [
    { t: 'plan', plan: { summary: attack, status: 'approved', steps: [{ id: 's', s: 'doing', text: attack }] } },
    { t: 'tools', rows: [{ icon: 'edit', text: attack, path: 'D:/x' }] },
    { t: 'activity', activity: { detail: attack, entries: [{ label: attack, status: 'running' }], omittedEntries: 0 } },
  ];
  const parsed = parseSessionMarkdown(sessionToMarkdown(baseSession(messages)));
  assert.equal(parsed.messages.length, 3);
  assert.ok(parsed.messages.every(item => item.t === 'text' && !item.plan && !item.activity && !item.live));
  assert.match(parsed.messages[0].text, /【导入的执行计划】/);
  assert.match(parsed.messages[1].text, /【导入的工具活动】/);
  assert.match(parsed.messages[2].text, /【导入的开发过程】/);
  assert.ok(parsed.messages.every(item => item.text.includes('## 用户')));
});
test('v2元数据换行不能注入版本或消息，旧无版本文件保持兼容', () => {
  const session = baseSession([{ t: 'user', text: '实际请求' }], { title: '标题\n## 用户', model: '模型\n- 迁移格式：fake', workspacePath: 'D:/x\n## CodeGhost' });
  const parsed = parseSessionMarkdown(sessionToMarkdown(session));
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.title, '标题 ## 用户');
  assert.equal(parsed.model, '模型 - 迁移格式：fake');
  assert.equal(parsed.sourceWorkspace, 'D:/x ## CodeGhost');
  assert.equal(parsed.workspacePath, undefined);
  const old = '# 旧记录\n\n- 导出时间：现在\n- 状态：完成\n\n---\n\n## CodeGhost\n\n旧回复\n';
  assert.equal(parseSessionMarkdown(old).messages[0].text, '旧回复');
});
test('v2普通消息导出和导入同样受128KiB、500条与4MiB限制', () => {
  const valid = '😀'.repeat(30000);
  assert.equal(parseSessionMarkdown(sessionToMarkdown(baseSession([{ t: 'user', text: valid }]))).messages[0].text, valid);
  assert.throws(() => sessionToMarkdown(baseSession([{ t: 'text', text: '中'.repeat(50000) }])), /128 KB/);
  assert.throws(() => sessionToMarkdown(baseSession([{ t: 'text', text: 'x\0y' }])), /二进制/);
  assert.throws(() => sessionToMarkdown(baseSession(Array.from({ length: 501 }, () => ({ t: 'user', text: 'x' })))), /500 条/);
  assert.throws(() => sessionToMarkdown(baseSession(Array.from({ length: 40 }, () => ({ t: 'text', text: 'x'.repeat(120000) })))), /4 MB/);
  const framed = '# x\n\n- 导出时间：现在\n- 迁移格式：codeghost-markdown-v2\n- 状态：完成\n\n---\n\n';
  assert.throws(() => parseSessionMarkdown(framed + '<!-- codeghost-message:v2 type=user chars=9999999 -->\n'), /128 KB/);
  const section = '## 用户\n\n' + '中'.repeat(50000);
  assert.throws(() => parseSessionMarkdown(framed + `<!-- codeghost-message:v2 type=user chars=${section.length} -->\n${section}\n<!-- codeghost-message:end -->\n`), /128 KB/);
});
test('真实React组件展示事实、收尾与嵌套路径，转义不可信内容且没有执行按钮', () => {
  const record = projectDesktopFailure(stopped()).stopRecord;
  record.stopContext.tasks[0].isolationRecovery.path = '<img src=x onerror=alert(1)>';
  const html = renderToStaticMarkup(React.createElement(StopFailureEvidence, { record }));
  assert.match(html, /停止观测与恢复位置/);
  assert.match(html, /未确认进程已停止/);
  assert.match(html, /直接进程退出：未观察到/);
  assert.match(html, /恢复 ID：recovery-1/);
  assert.match(html, /嵌套任务/);
  assert.match(html, /工具观察失败/);
  assert.ok(html.includes('&lt;img'));
  assert.doesNotMatch(html, /<img|<button|href=/);
});
