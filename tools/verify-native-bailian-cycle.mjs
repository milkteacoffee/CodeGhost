// Release EXE + actual Bailian API. Credentials stay in the existing OS vault/environment.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
const binary = resolve(process.argv[2] || 'app/src-tauri/target/release/codeghost.exe');
const output = resolve(process.argv[3] || '../outputs');
const root = await mkdtemp(join(output, 'bailian-release-cycle-'));
const workspace = join(root, 'workspace');
const home = join(root, 'data');
const data = join(home, 'com.codeghost.dev', 'persistent-kv');
await mkdir(workspace, { recursive: true });
await mkdir(data, { recursive: true });
const model = process.env.CODEGHOST_TEST_MODEL || 'qwen3.8-max-0902';
const baseUrl = process.env.CODEGHOST_TEST_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
await save('codeghost.prefs.v1', { providerId: 'qwen', model, mode: 'fullauto' });
await save('codeghost.provider-config.v1', { providers: { qwen: { baseUrl, protocol: 'openai', enabled: true, models: [model], flagshipModel: model } }, failoverEnabled: false });
const nonce = createHash('sha256').update(root).digest('hex').slice(0, 16);
await writeFile(join(workspace, 'input.json'), JSON.stringify({ nonce, values: [13, 27, 42] }));
const prompt = '必须实际读取工作区 input.json，用文件写入工具创建 result.json，内容为 {"nonce":输入文件中的原值,"sum":values的总和,"count":values长度}，随后用文件读取工具读回确认，最终用中文报告结果。禁止子Agent、命令执行、安装、媒体生成和访问工作区外文件。不要猜测nonce，不要只在回复中给代码。';
const env = { ...process.env, LOCALAPPDATA: home, CODEGHOST_HOME: home };
const secrets = Object.entries(env).filter(([key]) => /API_KEY|BAILIAN_KEY/i.test(key)).map(([, value]) => value).filter(value => value && value.length >= 12);
const redact = text => secrets.reduce((value, secret) => value.split(secret).join('[REDACTED]'), String(text)).replace(/sk-(?:ws-|sp-)?[A-Za-z0-9._-]{12,}/g, '[REDACTED]');
const started = Date.now();
const child = spawn(binary, ['run', '-p', prompt, '-w', workspace, '--allow-write', '--max-rounds', '8', '-o', 'stream-json'], { cwd: workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '', stderr = '', timedOut = false;
child.stdout.setEncoding('utf8').on('data', part => { stdout += part; });
child.stderr.setEncoding('utf8').on('data', part => { stderr += part; });
const timer = setTimeout(() => { timedOut = true; child.kill(); }, 240000);
let code;
try { code = await new Promise((done, fail) => { child.once('error', fail); child.once('close', done); }); }
finally { clearTimeout(timer); }
await writeFile(join(root, 'events.ndjson'), redact(stdout));
await writeFile(join(root, 'stderr.log'), redact(stderr));
const events = stdout.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
const result = events.findLast(event => event.type === 'result');
let failure;
try {
  assert.equal(code, 0, 'EXE exit');
  assert.equal(result?.success, true, 'Agent result');
  assert.deepEqual(JSON.parse(await readFile(join(workspace, 'result.json'), 'utf8')), { nonce, sum: 82, count: 3 });
} catch (error) { failure = error.message; }
const report = { passed: !failure && !timedOut, failure, timedOut, code, model, baseUrl, binary, sha256: createHash('sha256').update(await readFile(binary)).digest('hex'), elapsedMs: Date.now() - started, events: events.length, result, boundary: '真实百炼API、release模式EXE、内嵌Agent文件读写；不涵盖Low IL命令执行或桌面交互。' };
await writeFile(join(root, 'report.json'), redact(JSON.stringify(report, null, 2)));
console.log(redact(JSON.stringify({ ...report, result: undefined, root }, null, 2)));
process.exitCode = report.passed ? 0 : 1;
