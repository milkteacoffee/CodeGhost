import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';

export async function runLiveJourney({ evaluate, click, screenshot, send, workspace, evidence }) {
  let apiKey = await new Promise((resolveKey, reject) => {
    const input = createInterface({ input: process.stdin, terminal: false });
    const timer = setTimeout(() => { input.close(); reject(Error('等待验证密钥超时')); }, 30_000);
    input.once('line', line => { clearTimeout(timer); input.close(); resolveKey(line.trim()); });
  });
  assert.ok(apiKey.length > 10);
  const assertions = [];
  let originalKey;
  const report = { status: 'partial', model: 'qwen3.7-plus', assertions,
    boundary: '真实EXE、原生工具和百炼API；200轮计数由合成历史触发，不是真实200轮长期对话。' };
  const invoke = (command, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
  const setStorage = (key, value) => invoke('persistent_kv_set', { key, value: JSON.stringify(value) });
  const flush = () => evaluate('window.__codeghostFlushPersistentKv?.()');
  async function waitFor(predicate, label, timeoutMs = 120_000) {
    const started = performance.now();
    while (performance.now() - started < timeoutMs) {
      if (await predicate()) { return; }
      await pause(300);
    }
    throw Error(`验收等待超时：${label}`);
  }
  async function submit(prompt) {
    await evaluate(`(() => { const input = document.querySelector('#chatInput');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(prompt)});
      input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await pause(200);
    await click('[aria-label="发送任务"]');
    await waitFor(() => evaluate('Boolean(document.querySelector(".stop-task-btn"))'), '任务启动', 20_000);
  }
  async function approval(action, name) {
    const details = await evaluate('document.querySelector(".approval-detail")?.textContent ?? ""');
    assert.match(details, /(?:node|npm)/i, '只批准本次明确授权的 Node 测试命令');
    assert.doesNotMatch(details, /(?:curl|wget|Invoke-WebRequest|https?:|remove-item|rm\s|del\s|git\s)/i);
    assert.ok(/math\.test\.mjs|npm (?:run )?test|reject-marker\.mjs|long-running\.mjs|console\.log\(process\.cwd\(\)\)/.test(details),
      `超出验收命令范围：${details}`);
    await screenshot(name);
    await evaluate(`(() => { const buttons = [...document.querySelectorAll('.approval-modal button')];
      const button = buttons.find(item => item.textContent.trim() === ${JSON.stringify(action)});
      if (!button) throw Error('缺少审批按钮'); button.click(); })()`);
    assertions.push({ name, detail: details, decision: action });
  }
  async function settle(allow, label) {
    await waitFor(async () => {
      if (await evaluate('Boolean(document.querySelector(".approval-modal"))')) {
        await approval(allow ? '允许执行' : '拒绝', `${label}-${assertions.length}`);
      }
      return !await evaluate('Boolean(document.querySelector(".stop-task-btn"))');
    }, label, 180_000);
    await flush();
  }
  try {
    writeFileSync(join(workspace, 'math.mjs'), 'export function normalizePort(value) { return Number(value); }\n');
    const testCode = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePort } from './math.mjs';
test('port validation', () => {
  assert.equal(normalizePort('8080'), 8080);
  assert.equal(normalizePort(' 3000 '), 3000);
  for (const value of ['', ' ', 'abc', '-1', '65536', '1.5']) {
    assert.equal(normalizePort(value), 3000, String(value));
  }
});\n`;
    writeFileSync(join(workspace, 'math.test.mjs'), testCode);
    writeFileSync(join(workspace, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test math.test.mjs' } }));
    writeFileSync(join(workspace, 'reject-marker.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('MUST_NOT_EXIST.txt', 'REJECTED');\n");
    writeFileSync(join(workspace, 'long-running.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('live-pid.txt', String(process.pid)); setInterval(() => {}, 1000);\n");
    const before = spawnSync(process.execPath, ['--test', 'math.test.mjs'], {
      cwd: workspace, windowsHide: true, encoding: 'utf8', timeout: 20_000,
    });
    assert.notEqual(before.status, 0, '基线测试必须真实失败');
    writeFileSync(join(evidence, 'native-test-before.log'), before.stdout + before.stderr);
    await flush();
    await setStorage('codeghost.provider-config.v1', { providers: { qwen: {
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen3.7-plus'], enabled: true,
    } } });
    await setStorage('codeghost.model-routing.v1', { strategy: 'standard', failoverEnabled: false,
      providerOrder: ['qwen'], modelOrder: { qwen: ['qwen3.7-plus'] }, cheapModel: { providerId: 'qwen', model: 'qwen3.7-plus' } });
    await setStorage('codeghost.prefs.v1', { providerId: 'qwen', model: 'qwen3.7-plus', exec: 'autoedit', thinking: false,
      power: '低', ctxMax: 64_000, workspacePath: workspace, defaultWorkspacePath: workspace,
      recentWorkspacePaths: [workspace], sidebarCollapsed: false, reviewCollapsed: false });
    await setStorage('codeghost.agent-settings.v1', { executionRoundBudget: 12, hooksEnabled: false,
      skillsEnabled: false, projectRulesEnabled: false, webSearchEnabled: false,
      autoVerifyAfterEdits: true, customAgents: [], languageServers: [], mcpServers: [{
        id: 'acceptance-disabled', name: '验收配置（不连接）', transport: 'stdio', endpoint: 'node',
        args: '--version', env: '', headers: '', authMode: 'none', oauthClientId: '', oauthScopes: '',
        enabled: false, autoConnect: false,
      }] });
    await setStorage('codeghost.endpoint-health.v1', {});
    await setStorage('codeghost.sessions', { work: [{ id: 'active-live-journey', title: '第一批真实百炼开发链',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), workspacePath: workspace,
      workspaceKind: 'project', model: 'qwen3.7-plus', time: '', status: 'done', badge: ['done', '待验收'],
      meta: '合成历史，不代表200轮真实对话', chips: [], files: [], turnCount: 199,
      messages: Array.from({ length: 60 }, (_, index) => ({ t: index % 2 ? 'text' : 'user',
        text: `FIXTURE_${index}：这是合成记录。尚未进行任何文件修改或验证；目标是测试本地端口校验。` })),
    }] });
    await send('Page.reload');
    await pause(1_000);
    await waitFor(() => evaluate('Boolean(document.querySelector("#chatInput"))'), '原生重载', 30_000);
    originalKey = await invoke('get_api_key', { providerId: 'qwen' });
    await invoke('set_api_key', { providerId: 'qwen', apiKey });
    assert.equal(await evaluate(`window.__TAURI_INTERNALS__.invoke('get_api_key', {providerId:'qwen'})
      .then(value => value === ${JSON.stringify(apiKey)})`), true, '原生凭据库必须使用本次获准密钥');
    await submit('只在当前验收工作区操作。请先读取 math.mjs 和 math.test.mjs，然后真实运行 node --test math.test.mjs，保留失败证据；只修改 math.mjs 修复 normalizePort：只接受1至65535的整数，空白及非法输入返回3000；不能修改测试。修改后重新运行同一测试直到通过。不要调用外部资源，不要声明未验证的成功。');
    await settle(true, '审批通过与测试修复');
    const after = spawnSync(process.execPath, ['--test', 'math.test.mjs'], {
      cwd: workspace, windowsHide: true, encoding: 'utf8', timeout: 20_000,
    });
    writeFileSync(join(evidence, 'native-test-after.log'), after.stdout + after.stderr);
    assert.equal(readFileSync(join(workspace, 'math.test.mjs'), 'utf8'), testCode, '模型不得改测试绕过验收');
    assert.equal(after.status, 0, '模型修复后独立运行测试必须通过');
    assert.ok(assertions.some(item => item.decision === '允许执行'));
    assertions.push({ name: '真实文件开发与失败后修复', ok: true, exitCode: after.status });
    writeFileSync(join(evidence, 'native-fixed-math.mjs'), readFileSync(join(workspace, 'math.mjs')));
    await screenshot('live-repaired');

    await submit('这是审批拒绝验收：只尝试 exec_command 执行 node reject-marker.mjs。不要读取、修改或通过其他工具执行该脚本；如果被拒绝立即结束本轮，不要重试或绕过。');
    await settle(false, '审批拒绝');
    assert.ok(assertions.some(item => item.decision === '拒绝'));
    assert.equal(existsSync(join(workspace, 'MUST_NOT_EXIST.txt')), false);
    assertions.push({ name: '拒绝后工具未执行', ok: true });

    await submit('这是停止验收：只用 exec_command 前台执行 node long-running.mjs，超时设置120秒或更长，不要修改文件或调用后台启动工具。用户随后会主动点击停止。');
    await waitFor(async () => {
      if (await evaluate('Boolean(document.querySelector(".approval-modal"))')) {
        await approval('允许执行', 'stop-approved');
      }
      return existsSync(join(workspace, 'live-pid.txt'));
    }, '长命令启动', 90_000);
    const childPid = Number(readFileSync(join(workspace, 'live-pid.txt'), 'utf8'));
    const stopStarted = performance.now();
    await click('[aria-label="停止当前任务"]');
    await waitFor(() => evaluate('!document.querySelector(".stop-task-btn")'), '停止收尾', 15_000);
    const stoppedMs = Math.round(performance.now() - stopStarted);
    const child = spawnSync('powershell.exe', ['-NoProfile', '-Command',
      `@(Get-Process -Id ${childPid} -ErrorAction SilentlyContinue).Count`], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    assert.equal(child.stdout.trim(), '0', '停止后子进程必须清理');
    assertions.push({ name: '停止与子进程清理', ok: true, stoppedMs });
    await flush();
    const savedSessions = await invoke('persistent_kv_get', { key: 'codeghost.sessions' });
    assert.ok(!savedSessions.includes(apiKey));
    const session = JSON.parse(savedSessions).work.find(item => item.id === 'active-live-journey');
    assert.equal(session.memory.turnAt, 200);
    assert.equal(session.memory.foldedMessages, 40);
    report.memory = session.memory;
    writeFileSync(join(evidence, 'native-session.json'), savedSessions);
    const storageRoot = join(process.env.LOCALAPPDATA, 'com.codeghost.dev/persistent-kv');
    for (const name of readdirSync(storageRoot)) {
      if (name.endsWith('.json')) {
        assert.ok(!readFileSync(join(storageRoot, name), 'utf8').includes(apiKey), '原生KV不得出现验证密钥');
      }
    }
    assertions.push({ name: '密钥未进入原生KV', ok: true });
    report.status = 'implemented';
  } catch (error) {
    report.error = String(error instanceof Error ? error.message : error).split(apiKey).join('[REDACTED]');
    const saved = await invoke('persistent_kv_get', { key: 'codeghost.sessions' }).catch(() => '');
    writeFileSync(join(evidence, 'native-failed-session.json'), String(saved).split(apiKey).join('[REDACTED]'));
    await screenshot('live-failure').catch(() => undefined);
    process.exitCode = 1;
  } finally {
    try {
      if (await evaluate('Boolean(document.querySelector(".stop-task-btn"))')) {
        await click('[aria-label="停止当前任务"]');
        await waitFor(() => evaluate('!document.querySelector(".stop-task-btn")'), '失败任务安全收尾', 15_000);
      }
    } finally {
      if (originalKey !== undefined) {
        if (originalKey) { await invoke('set_api_key', { providerId: 'qwen', apiKey: originalKey }); }
        else { await invoke('delete_api_key', { providerId: 'qwen' }); }
        const restored = await invoke('get_api_key', { providerId: 'qwen' });
        assert.ok(restored === originalKey, '验收结束后必须恢复原有原生凭据');
        assertions.push({ name: '原有原生凭据恢复', ok: true });
      }
    }
    originalKey = undefined;
    const serialized = JSON.stringify(report, null, 2);
    assert.ok(!serialized.includes(apiKey));
    writeFileSync(join(evidence, 'native-live-journey.json'), serialized);
    console.log(serialized);
    apiKey = '';
  }
  return report;
}
