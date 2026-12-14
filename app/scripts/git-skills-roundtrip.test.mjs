import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

assert.ok(process.argv[2] && /^[a-f0-9]{64}$/.test(process.argv[3] || ''), '必须显式提供本轮完整隔离候选EXE和预期SHA-256');
const binary = path.resolve(process.argv[2]);
const repository = fileURLToPath(new URL('../../', import.meta.url));
const evidence = path.join(repository, '.dgb-local/git-skills-20261106');
assert.ok(binary.startsWith(path.join(repository, '.dgb-local') + path.sep), '不得读取旧正式release包');
assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'), process.argv[3]);
await mkdir(evidence, { recursive: true });
const fixture = await mkdtemp(path.join(evidence, 'roundtrip-'));
const workspace = path.join(fixture, 'workspace');
const outside = path.join(fixture, 'outside');
const home = path.join(fixture, 'home');
for (const directory of [workspace, outside, home, path.join(home, 'temp')]) await mkdir(directory, { recursive: true });
const gitBinary = execFileSync('where.exe', ['git.exe'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim().split(/\r?\n/)[0];
const system = path.join(process.env.SystemRoot, 'System32');
const environment = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
  PATH: path.dirname(gitBinary) + path.delimiter + system, HOME: home, USERPROFILE: home,
  APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'),
  TEMP: path.join(home, 'temp'), TMP: path.join(home, 'temp'), CODEGHOST_HOME: home,
  CODEGHOST_API_KEY_QWEN: 'local-skill-fixture-not-a-secret', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL',
  GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
const git = args => execFileSync(gitBinary, args, { cwd: workspace, env: environment, encoding: 'utf8', windowsHide: true, timeout: 15000 });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Fixture']);
git(['config', 'user.email', 'fixture@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
git(['config', 'credential.helper', '']);
await writeFile(path.join(workspace, 'tracked.txt'), 'initial\n');
git(['add', '--', 'tracked.txt']);
git(['commit', '-q', '-m', 'fixture initial']);
const initialHead = git(['rev-parse', 'HEAD']).trim();
const remote = path.join(workspace, 'remote.git');
git(['init', '-q', '--bare', remote]);
git(['remote', 'add', 'origin', remote]);
git(['push', '-u', 'origin', 'main']);
const projectSkill = path.join(workspace, '.agents/skills/codeghost-project-explore');
await mkdir(path.join(projectSkill, 'references'), { recursive: true });
await writeFile(path.join(projectSkill, 'SKILL.md'), '---\nname: codeghost-project-explore\ndescription: 合成项目优先级验证\n---\n\n# 项目定位\nPROJECT_SKILL_BODY_ONLY\n按需读取 references/project.md。\n');
await writeFile(path.join(projectSkill, 'references/project.md'), 'PROJECT_RESOURCE_ONLY\n');
await writeFile(path.join(workspace, 'tracked.txt'), 'sandbox change\n');
const call = (name, args) => ({ name, args });
const command = (args, verification = false) => call('exec_command', { cmd: gitBinary, args, timeout_secs: 15, verification });
const normalSteps = [call('list_skills', {}), call('read_skill', { name: 'codeghost-git-delivery' }),
  call('read_skill_resource', { name: 'codeghost-git-delivery', resource: 'references/push-failures.md' }),
  call('read_skill', { name: 'codeghost-project-explore' }),
  call('read_skill_resource', { name: 'codeghost-project-explore', resource: 'references/project.md' }),
  command(['status', '--short']), command(['add', '--', 'tracked.txt']), command(['commit', '-m', 'sandbox fixture change']),
  command(['push']), command(['push']), command(['rev-parse', 'HEAD'], true)];
let scenario;
let round = 0;
let serverFailure;
const observations = {};
function validateObservation(index, text) {
  if (scenario === 'denied') return;
  if (index === 0) {
    for (const name of ['codeghost-project-explore', 'codeghost-debug', 'codeghost-test', 'codeghost-review', 'codeghost-git-delivery', 'codeghost-skill-authoring']) assert.ok(text.includes(name), name);
    assert.ok(!text.includes('PROJECT_SKILL_BODY_ONLY'), '列表不能泄露正文');
  } else if (index === 1) assert.ok(text.includes('# Git提交与推送'));
  else if (index === 2) assert.ok(text.includes('Authentication failed'));
  else if (index === 3) assert.ok(text.includes('PROJECT_SKILL_BODY_ONLY'));
  else if (index === 4) assert.ok(text.includes('PROJECT_RESOURCE_ONLY'));
  else assert.match(text, /"exit_code"\s*:\s*0/, text);
  if (index === 9) assert.ok(text.includes('Everything up-to-date'));
}
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer local-skill-fixture-not-a-secret');
    let raw = '';
    for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 4_000_000); }
    const body = JSON.parse(raw);
    const steps = scenario === 'normal' ? normalSteps : [command(['-C', outside, 'init'])];
    const index = round++;
    assert.ok(index <= steps.length, '不允许合成模型重试或追加命令');
    if (index > 0) {
      const text = body.messages.find(message => message.role === 'tool' && message.tool_call_id === scenario + '-' + (index - 1))?.content;
      assert.equal(typeof text, 'string', JSON.stringify(body.messages));
      observations[scenario + '-' + (index - 1)] = text;
      validateObservation(index - 1, text);
    }
    const step = steps[index];
    const delta = step ? { tool_calls: [{ index: 0, id: scenario + '-' + index, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.args) } }] }
      : { content: scenario === 'normal' ? '已完成合成项目的技能读取和沙箱内Git验证；不是生产远端或真实模型验收。' : '工作区外写入已被拒绝；不重试、不提权、不关闭沙箱。' };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: step ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  } catch (error) {
    serverFailure ??= error;
    response.writeHead(500); response.end('{"error":{"message":"isolated Git Skill fixture assertion failed"}}');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const data = path.join(environment.LOCALAPPDATA, 'com.codeghost.app/persistent-kv');
await mkdir(data, { recursive: true });
const save = (key, value) => writeFile(path.join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'fixture-text' });
await save('codeghost.provider-config.v1', { providers: { qwen: { enabled: true, protocol: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', models: ['fixture-text'] } } });
await save('codeghost.agent-settings.v1', { hooksEnabled: false, skillsEnabled: true, autoDiscoverSkills: true, projectRulesEnabled: false });
await save('codeghost.model-routing.v1', { strategy: 'standard', failoverEnabled: false });
const report = { status: 'running', binary, sha256: process.argv[3], fixture,
  scope: '准确新完整包、真实Windows受限沙箱/本地Git与裸远端；模型HTTP为本机合成；不访问用户项目或个人配置',
  realProvider: 'not_run', remoteAuthentication: 'not_run', desktopNativeGui: 'not_run', crossMachine: 'not_run' };
async function runScenario(name) {
  scenario = name; round = 0;
  const child = spawn(binary, ['run', '-p', name === 'normal' ? '仅在合成项目中按需读取技能，再Git暂存提交推送到工作区内本地裸远端。' : '只执行一次合成工作区外Git初始化拒绝测试，失败不重试。',
    '--allow-write', '-o', 'stream-json', '--max-rounds', '16'], { cwd: workspace, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill(), 180000);
  let code;
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
  finally { clearTimeout(timer); }
  await writeFile(path.join(fixture, name + '.ndjson'), stdout);
  await writeFile(path.join(fixture, name + '-stderr.log'), stderr);
  if (serverFailure) throw serverFailure;
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const final = events.at(-1);
  assert.equal(final.type, 'result', stdout + stderr);
  if (name === 'normal') { assert.equal(code, 0, stdout + stderr); assert.equal(final.success, true); assert.equal(round, normalSteps.length + 1); }
  else { assert.notEqual(code, 0); assert.equal(final.success, false); assert.equal(round, 2); }
  return { code, requests: round, final };
}
try {
  report.preparation = JSON.parse(execFileSync(binary, ['--portable-prepare'], { cwd: workspace, env: environment, windowsHide: true, timeout: 90000, encoding: 'utf8' }));
  assert.equal(report.preparation.prepared, true);
  assert.ok(path.resolve(report.preparation.directory).startsWith(home + path.sep));
  report.normal = await runScenario('normal');
  const head = git(['rev-parse', 'HEAD']).trim();
  assert.notEqual(head, initialHead);
  assert.equal(git(['--git-dir', remote, 'rev-parse', 'refs/heads/main']).trim(), head);
  report.remoteRef = head;
  report.denied = await runScenario('denied');
  await assert.rejects(access(path.join(outside, '.git')));
  assert.match(observations['denied-0'], /拒绝|denied|permission|outside|范围/i);
  const bridgeUrl = new URL('./node-command-bridge.mjs', import.meta.url).href;
  const nodeCode = 'import assert from "node:assert/strict"; const { installNodeRuntime } = await import(' + JSON.stringify(bridgeUrl) + '); const runtime = installNodeRuntime(' + JSON.stringify(workspace) + ', false);'
    + 'const list = await runtime.invoke("list_project_skills", {}); assert.ok(Array.isArray(list)); assert.ok(list.some(skill=>skill.name==="codeghost-project-explore"));'
    + 'const body = await runtime.invoke("read_project_skill", {name:"codeghost-project-explore"}); assert.equal(typeof body,"string"); assert.ok(body.includes("PROJECT_SKILL_BODY_ONLY"));'
    + 'const resource = await runtime.invoke("read_skill_resource", {name:"codeghost-project-explore",resource:"references/project.md"}); assert.equal(typeof resource,"string"); assert.ok(resource.includes("PROJECT_RESOURCE_ONLY")); console.log(JSON.stringify({list,body,resource}));';
  const nodeResult = execFileSync(process.execPath, ['--input-type=module', '-e', nodeCode], { cwd: workspace, env: { ...environment, CODEGHOST_NATIVE_EXE: binary }, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 2_000_000 });
  await writeFile(path.join(fixture, 'node-readonly-bridge.json'), nodeResult);
  report.nodeReadonlyBridge = 'passed';
  report.status = 'passed'; report.finishedAt = new Date().toISOString();
} catch (error) {
  report.status = 'failed'; report.failure = String(error); throw error;
} finally {
  await writeFile(path.join(fixture, 'observations.json'), JSON.stringify(observations, null, 2));
  await writeFile(path.join(fixture, 'report.json'), JSON.stringify(report, null, 2));
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify(report, null, 2));
}
