import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parsePortableSession, portableSessionFileName, sessionToPortableJson } from '../api/sessionPortable';
import { parseSessionMarkdown, sessionToMarkdown } from '../api/sessionExport';
import type { Session } from '../data/types';

const session: Session = {
  id: 'work-1',
  title: '修复 / 登录',
  model: 'test-model',
  workspacePath: 'D:\\Projects\\private',
  time: '12:00',
  status: 'done',
  badge: ['done', '完成'],
  meta: '完成 · 2 次工具调用',
  chips: [],
  files: [],
  messages: [
    { t: 'user', text: '修复登录', attachments: [{ name: '截图.png', kind: 'image', size: 1234 }] },
    { t: 'plan', plan: { summary: '修复并验证', status: 'approved', steps: [{ id: '1', text: '修改', s: 'doing' }] } },
    { t: 'tools', live: true, rows: [{ icon: 'edit', text: 'write_file', path: 'src/login.ts' }] },
    { t: 'text', text: '已经完成', thinking: '先确认修改，再运行验证。', usage: { inputTokens: 12345, outputTokens: 678 }, durationMs: 4321 },
  ],
};

session.lastVerification = { status: 'passed', command: 'npm test', exitCode: 0, attempts: 2,
  checks: [{ status: 'passed', command: 'npm test', cmd: 'npm', args: ['test'], cwd: 'D:/Projects/private' },
    { status: 'passed', command: 'npm run check', cmd: 'npm', args: ['run', 'check'], cwd: 'D:/Projects/private' }] };
session.messages[3].verification = session.lastVerification;

session.messages[3].usageByRoute = [
  { providerId: 'qwen', model: 'flagship', phase: 'architect', inputTokens: 1000, outputTokens: 200 },
  { providerId: 'deepseek', model: 'executor', phase: 'executor', inputTokens: 11345, outputTokens: 478 },
];
const content = sessionToPortableJson(session);
session.messages[0].references = [{ sessionId: 'work-1', messageId: 'origin', runId: 'run-1', block: 'text', text: '来源摘要', role: 'assistant', context: 'history' }];
assert.deepEqual(parsePortableSession(sessionToPortableJson(session)).messages[0].references, session.messages[0].references,
  '迁移保留引用角色、轮次和续做标识');
session.messages[1].plan!.steps[0].evidence = '已核对两个模块\n等待项目测试';
const evidenceRoundTrip = parsePortableSession(sessionToPortableJson(session));
assert.equal(evidenceRoundTrip.messages[1].plan!.steps[0].evidence, '已核对两个模块\n等待项目测试');
const parsed = parsePortableSession(content);
const messageTextLimit = 128 * 1024;
const textAtLimit: Session = { ...session, messages: [{ t: 'text', text: 'x'.repeat(messageTextLimit) }] };
assert.equal(parsePortableSession(sessionToPortableJson(textAtLimit)).messages[0].text?.length, messageTextLimit, '正文恰好达到导入字节上限仍可导出并导回');
const thinkingAtLimit: Session = { ...session, messages: [{ t: 'text', text: 'ok', thinking: 'x'.repeat(messageTextLimit) }] };
assert.equal(parsePortableSession(sessionToPortableJson(thinkingAtLimit)).messages[0].thinking?.length, messageTextLimit, '思考文本恰好达到导入字节上限仍可导出并导回');
const multibyteAtLimit: Session = { ...session, messages: [{ t: 'text', text: '界'.repeat(Math.floor(messageTextLimit / 3)) + 'xx' }] };
assert.equal(new TextEncoder().encode(parsePortableSession(sessionToPortableJson(multibyteAtLimit)).messages[0].text).byteLength, messageTextLimit, '多字节正文按 UTF-8 字节限制一致往返');
const textOverLimit: Session = { ...session, messages: [{ t: 'text', text: 'x'.repeat(messageTextLimit + 1) }] };
assert.throws(() => sessionToPortableJson(textOverLimit), /消息正文超过导入上限/, '超限正文在写出便携会话前明确拒绝');
const thinkingOverLimit: Session = { ...session, messages: [{ t: 'text', text: 'ok', thinking: 'x'.repeat(messageTextLimit + 1) }] };
assert.throws(() => sessionToPortableJson(thinkingOverLimit), /思考过程超过导入上限/, '超限思考在写出便携会话前明确拒绝');
assert.equal(portableSessionFileName(session.title), '修复 _ 登录.codeghost-session.json');
assert.equal(parsed.title, session.title);
assert.equal(parsed.model, session.model);
assert.equal(parsed.sourceWorkspace, session.workspacePath, '来源路径仅供显示安全提示');
assert.deepEqual(parsed.messages.map(message => message.t), ['user', 'plan', 'tools', 'text'], '保留结构化消息类型');
assert.equal(parsed.messages[0]?.attachments?.[0]?.name, '截图.png', '保留附件展示元数据');
assert.equal(parsed.messages[1]?.plan?.status, 'rejected', '导入时终止未完成计划审批');
assert.equal(parsed.messages[1]?.plan?.steps[0]?.s, 'skipped', '导入时终止执行中的计划步骤');
assert.equal(parsed.messages[2]?.live, false, '导入工具活动不会保持运行状态');
assert.equal(parsed.messages[3]?.thinking, '先确认修改，再运行验证。', '结构化会话保留模型思考过程');
assert.deepEqual(parsed.messages[3]?.usage, { inputTokens: 12345, outputTokens: 678 }, '结构化会话保留 token 用量');
assert.equal(parsed.messages[3]?.durationMs, 4321, '结构化会话保留本轮耗时');
assert.deepEqual(parsed.messages[3]?.usageByRoute, session.messages[3].usageByRoute, '跨供应商分阶段用量在迁移后完整保留');
assert.equal(parsed.messages[3]?.verification?.status, 'passed', '结构化会话保留独立验证状态');
assert.equal(parsed.lastVerification?.command, 'npm test', '结构化会话保留最近验证命令');
assert.equal(parsed.lastVerification?.checks?.length, 2, '结构化会话保留全部检查');
assert.deepEqual(parsed.messages[3].verification?.checks?.[1].args, ['run', 'check']);
assert.equal(parsed.messages[3].verification?.checks?.[1].cwd, 'D:/Projects/private');
const markdown = sessionToMarkdown(session);
const markdownRoundTrip = parseSessionMarkdown(markdown);
assert.equal(markdownRoundTrip.lastVerification?.status, 'passed', 'Markdown 会话保留最近验证状态');
assert.equal(markdownRoundTrip.lastVerification?.command, 'npm test', 'Markdown 会话保留验证命令');
assert.throws(() => parsePortableSession('{bad json'), /有效 JSON/);
assert.throws(() => parsePortableSession(JSON.stringify({ format: 'codeghost-session', version: 2, session: {} })), /不支持/);
assert.throws(() => parsePortableSession(JSON.stringify({ format: 'codeghost-session', version: 1, session: { title: 'x', messages: [{ t: 'unknown' }] } })), /未知消息类型/);

const root = path.resolve(process.cwd(), 'src');
const sidebar = fs.readFileSync(path.join(root, 'components/Sidebar.tsx'), 'utf8');
const chat = fs.readFileSync(path.join(root, 'components/Chat.tsx'), 'utf8');
assert(sidebar.includes('parsePortableSession') && sidebar.includes('SessionListToolbar') && fs.readFileSync(path.join(root, 'components/SessionListToolbar.tsx'), 'utf8').includes('导入会话'), '侧栏识别结构化会话');
assert(sidebar.includes('原工作区未授权') && !sidebar.includes('workspacePath: imported.sourceWorkspace'), '来源工作区不会恢复为授权工作区');
assert(chat.includes('导出便携会话') && chat.includes('sessionToPortableJson'), '会话菜单支持结构化导出');
console.log('结构化会话迁移测试通过');
