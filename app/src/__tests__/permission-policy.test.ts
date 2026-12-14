import assert from 'node:assert/strict';
import {
  EMPTY_POLICY,
  callShape,
  evaluatePolicy,
  explainDecision,
  matchesCommand,
  matchesDomain,
  matchesGlob,
  parsePermissionPolicy,
  policySummary,
  type PermissionPolicy,
} from '../api/permissionPolicy';

// ---------- glob ----------
assert(matchesGlob('src/**', 'src/api/agent.ts'), '** 跨目录');
assert(matchesGlob('src/*', 'src/api/agent.ts') === false, '* 不跨目录');
assert(matchesGlob('*.env', '.env'), '段内通配可匹配空前缀');
assert(matchesGlob('**/*.test.ts', 'app/src/__tests__/a.test.ts'), '前导 ** 匹配任意前缀');
assert(matchesGlob('src/**', 'src'), '** 命中的目录本身也算');
assert(matchesGlob('app/src/api/*.ts', 'app/src/api/tools.ts'));
assert(matchesGlob('app/src/api/*.ts', 'app/src/api/nested/tools.ts') === false, '单段不跨越嵌套');
assert(matchesGlob('**', 'anything/at/all') === true);

// ---------- command ----------
assert(matchesCommand('git push*', 'git push origin main'));
assert(matchesCommand('git push', 'git push origin main'), '无通配按前缀');
assert(matchesCommand('git push', 'git push'), '完全相等命中');
assert(matchesCommand('git push', 'git pushx') === false, '前缀必须在词边界');
assert(matchesCommand('rm -rf*', 'rm   -rf   /tmp'), '空白归一化');
assert(matchesCommand('*', 'anything') === true);

// ---------- domain ----------
assert(matchesDomain('evil.com', 'evil.com'));
assert(matchesDomain('evil.com', 'api.evil.com'), '裸域名覆盖子域');
assert(matchesDomain('evil.com', 'notevil.com') === false, '不做后缀误匹配');
assert(matchesDomain('*.evil.com', 'api.evil.com'));
assert(matchesDomain('*.evil.com', 'evil.com') === false, '显式通配不含裸域');
assert(matchesDomain('evil.com:8443', 'evil.com'), '端口被剥离');

// ---------- 策略求值：deny 优先 ----------
const policy: PermissionPolicy = {
  version: 1,
  deny: [{ tool: 'exec_command', match: { kind: 'command', value: 'rm -rf*' }, note: '禁止递归删除' }],
  ask: [{ tool: 'git_push', match: { kind: 'any' } }],
  allow: [
    { tool: 'read_file', match: { kind: 'glob', value: 'src/**' } },
    { tool: 'web_fetch', match: { kind: 'domain', value: 'docs.example.com' } },
  ],
};

assert.equal(evaluatePolicy(policy, { name: 'exec_command', command: 'rm -rf /' }).decision, 'deny');
assert.equal(evaluatePolicy(policy, { name: 'exec_command', command: 'rm -rf /' }).bucket, 'deny');
assert.equal(evaluatePolicy(policy, { name: 'exec_command', command: 'ls -la' }).decision, 'ask', '未列命令默认需确认');
assert.equal(evaluatePolicy(policy, { name: 'git_push' }).decision, 'ask');
assert.equal(evaluatePolicy(policy, { name: 'read_file', path: 'src/api/agent.ts' }).decision, 'allow');
assert.equal(evaluatePolicy(policy, { name: 'read_file', path: 'README.md' }).decision, 'ask', '未命中 glob 回落');
assert.equal(evaluatePolicy(policy, { name: 'web_fetch', url: 'https://docs.example.com/a' }).decision, 'allow');
assert.equal(evaluatePolicy(policy, { name: 'web_fetch', url: 'https://evil.com/a' }).decision, 'ask');

// deny 与 allow 同时命中时，deny 必须赢。
const conflicting: PermissionPolicy = {
  version: 1,
  deny: [{ tool: 'exec_command', match: { kind: 'command', value: 'sudo*' } }],
  ask: [],
  allow: [{ tool: 'exec_command', match: { kind: 'any' } }],
};
assert.equal(evaluatePolicy(conflicting, { name: 'exec_command', command: 'sudo rm -rf /' }).decision, 'deny');
assert.equal(evaluatePolicy(conflicting, { name: 'exec_command', command: 'echo hi' }).decision, 'allow');

// ask 优先级高于 allow：强制确认不能被 allow 吃掉。
const askWins: PermissionPolicy = {
  version: 1,
  deny: [],
  ask: [{ tool: 'exec_command', match: { kind: 'command', value: 'git commit*' } }],
  allow: [{ tool: 'exec_command', match: { kind: 'any' } }],
};
assert.equal(evaluatePolicy(askWins, { name: 'exec_command', command: 'git commit -m x' }).decision, 'ask');
assert.equal(evaluatePolicy(askWins, { name: 'exec_command', command: 'echo hi' }).decision, 'allow');

// 通配工具名 `*` 可以把整类操作拉进 deny。
const starDeny: PermissionPolicy = {
  version: 1,
  deny: [{ tool: '*', match: { kind: 'domain', value: 'internal.corp' } }],
  ask: [], allow: [],
};
assert.equal(evaluatePolicy(starDeny, { name: 'web_fetch', url: 'http://internal.corp/x' }).decision, 'deny');
assert.equal(evaluatePolicy(starDeny, { name: 'mcp_call_tool', url: 'http://internal.corp/x' }).decision, 'deny');
assert.equal(evaluatePolicy(starDeny, { name: 'read_file', path: 'src/a.ts' }).decision, 'ask', '无 url 时不误命中');

// ---------- 解析与容错 ----------
const parsed = parsePermissionPolicy(JSON.stringify({
  version: 1,
  deny: ['exec_command(command:rm -rf*)', 'write_file(path:.git/**)'],
  allow: ['read_file(src/**)', 'web_fetch(domain:docs.example.com)', 'git_status'],
  ask: ['git_push(git push*)'],
}));
assert.equal(parsed.deny.length, 2);
assert.equal(parsed.allow.length, 3);
assert.equal(parsed.ask.length, 1);
assert.equal(parsed.allow[2].match?.kind, 'any');
assert.equal(parsed.deny[0].match?.kind, 'command');

// 非法规则整体拒绝，禁止通过丢弃deny规则让任务继续执行。
assert.throws(() => parsePermissionPolicy(JSON.stringify({
  version: 1,
  deny: [42, '', 'UPPER_CASE', 'bad tool name', 'read_file(src/**)'],
  allow: null,
  ask: undefined,
})), /权限策略/);

// 括号不闭合 / 空匹配器同样拒绝。
assert.throws(() => parsePermissionPolicy(JSON.stringify({ version: 1, deny: ['read_file(src/**', 'read_file()'], allow: [], ask: [] })), /规则无效/);

assert.throws(() => parsePermissionPolicy('{"version":2}'), /version/);
assert.throws(() => parsePermissionPolicy('[]'.repeat(1)), /对象/);

// ---------- 调用形状抽取 ----------
assert.deepEqual(callShape('exec_command', { command: 'npm test' }), { name: 'exec_command', command: 'npm test' });
assert.deepEqual(callShape('write_file', { path: 'src/a.ts', content: 'x' }), { name: 'write_file', path: 'src/a.ts' });
assert.deepEqual(callShape('web_fetch', { url: 'https://a.com' }), { name: 'web_fetch', url: 'https://a.com' });
assert.deepEqual(callShape('git_status', undefined), { name: 'git_status' });
assert.equal(callShape('read_file', { file_path: 'src/a.ts' }).path, 'src/a.ts', '兼容 file_path 别名');
assert.equal(callShape('read_file', { paths: ['src/a.ts', 'src/b.ts'] }).path, 'src/a.ts', '数组取首个');

// ---------- 解释与摘要 ----------
const denied = evaluatePolicy(policy, { name: 'exec_command', command: 'rm -rf /' });
assert.match(explainDecision(denied, { name: 'exec_command' }), /不可被自动模式绕过/);
assert.match(explainDecision(denied, { name: 'exec_command' }), /禁止递归删除/);
assert.match(explainDecision(evaluatePolicy(EMPTY_POLICY, { name: 'read_file' }), { name: 'read_file' }), /未在允许列表/);
assert.equal(explainDecision(evaluatePolicy(policy, { name: 'read_file', path: 'src/a.ts' }), { name: 'read_file' }), '');

assert.equal(policySummary(policy), '禁止 1 条 · 强制确认 1 条 · 允许 2 条');
assert.equal(policySummary(EMPTY_POLICY), '禁止 0 条 · 强制确认 0 条 · 允许 0 条');

// 空策略必须是「全部需确认」，绝不能是「全部放行」。
assert.equal(evaluatePolicy(EMPTY_POLICY, { name: 'exec_command', command: 'anything' }).decision, 'ask');
assert.equal(evaluatePolicy(EMPTY_POLICY, { name: 'delete_file', path: '.git/config' }).decision, 'ask');

console.log('声明式权限策略测试通过：glob/命令/域名匹配、deny 优先、强制确认与容错解析');
