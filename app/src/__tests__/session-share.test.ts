import assert from 'node:assert/strict';
import test from 'node:test';
import { generateShareContent, inspectSharePrivacy, redactShareContent } from '../api/sessionShare';
import type { Session } from '../data/types';

const session = (): Session => ({ id: 'share-fixture', title: '合成会话', model: 'fixture', time: '12:00', status: 'done', badge: ['done', '完成'], meta: '不要导出这个内部字段', files: [], chips: [],
  messages: [{ t: 'user', text: '制作合成示例' }, { t: 'text', text: '较早回复' }, { t: 'agent', text: '完成合成示例\n\nconsole.log("safe")', thinking: '不分享的思考', verification: { status: 'passed', exitCode: 0 },
    artifacts: [{ id: 'a', kind: 'change', path: 'src/demo.ts', title: '写入', status: 'ok' }, { id: 'b', kind: 'change', path: 'src/demo.ts', title: '重复', status: 'ok' }, { id: 'c', kind: 'attempt', path: 'no.ts', title: '未成功', status: 'failed' }] }] });

test('摘要使用初始需求、最后回复与成功变更，不导出思考、内部字段或失败写入', () => {
  const input = session(), before = JSON.stringify(input), text = generateShareContent(input, new Date('2026-12-11T00:00:00Z'));
  assert.match(text, /用户需求[\s\S]*制作合成示例/); assert.match(text, /Agent 结论[\s\S]*完成合成示例/);
  assert.match(text, /文件共 1 个/); assert.match(text, /已通过/);
  assert.doesNotMatch(text, /较早回复|不分享的思考|内部字段|no\.ts/); assert.equal(JSON.stringify(input), before);
});
test('旧验证、模型自述成功和矛盾退出码不能导出为通过', () => {
  const input = session(); input.lastVerification = { status: 'passed', exitCode: 0 };
  input.messages.at(-1)!.verification = undefined; assert.match(generateShareContent(input), /验证状态\*\*：未验证/);
  input.messages.at(-1)!.verification = { status: 'passed', exitCode: 1, checks: [{ status: 'passed', exitCode: 0 }] };
  assert.match(generateShareContent(input), /未确认通过/);
  input.status = 'run'; assert.match(generateShareContent(input), /本轮尚未完成/);
  input.status = 'done'; input.messages.push({ t: 'user', text: '新的需求' }); assert.match(generateShareContent(input), /本轮尚未完成/);
});
test('敏感检测覆盖嵌入式 Key、密码及私网地址，确认界面只获得类别，脱敏不改原文', () => {
  const text = '合成样例 sk-fixtureAbcDEF123456789 PASSWORD="synthetic value" 192.168.1.2 10.0.0.8 172.20.1.1';
  const categories = inspectSharePrivacy(text); assert(categories.includes('API Key')); assert(categories.includes('密码字段')); assert(categories.includes('内网 IP'));
  assert.doesNotMatch(JSON.stringify(categories), /fixtureAbc|synthetic value|192\.168/);
  const redacted = redactShareContent(text); assert.doesNotMatch(redacted, /sk-fixture|synthetic value|192\.168|10\.0\.0|172\.20/);
  assert.equal(inspectSharePrivacy('普通合成正文 8.8.8.8').length, 0);
});
test('历史未完整读取与超长正文明确失败，长文件列表声明省略', () => {
  const input = session(); input.messages[0].historyRef = { page: 1 } as never; assert.throws(() => generateShareContent(input), /历史/);
  delete input.messages[0].historyRef; input.messages.at(-1)!.text = '中'.repeat(400000); assert.throws(() => generateShareContent(input), /没有截断/);
  input.messages.at(-1)!.text = '合成结论'; input.messages.at(-1)!.artifacts = Array.from({ length: 70 }, (_, n) => ({ id: String(n), kind: 'change', path: 'src/' + n + '.ts', status: 'ok', title: '修改' }));
  assert.match(generateShareContent(input), /另有 6 个未展开/);
});
