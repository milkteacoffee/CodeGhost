import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
const exec = promisify(execFile);
const binary = resolve('app/src-tauri/target/debug/codeghost.exe');
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-mcp-'));
const data = join(fixture, 'com.codeghost.dev', 'persistent-kv');
await mkdir(data, { recursive: true });
const script = join(fixture, 'server.cjs');
const calls = join(fixture, 'calls.jsonl');
await writeFile(script, `const fs=require('fs');require('readline').createInterface({input:process.stdin}).on('line',line=>{
const r=JSON.parse(line);if(!('id'in r))return;
let result=r.method==='initialize'?{capabilities:{tools:{}}}:r.method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object'}},{name:'fail',inputSchema:{type:'object'}}]}:null;
if(r.method==='tools/call'){fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(r.params)+'\\n');result={isError:r.params.name==='fail',content:[{type:'text',text:r.params.arguments.text||'fixture'}]};}
console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,result}));});`);
await writeFile(join(data, 'codeghost__agent-settings__v1.json'), JSON.stringify({ mcpServers: [
  { id: 'fixture', name: '本地测试', transport: 'stdio', endpoint: process.execPath, args: JSON.stringify(script), env: 'FIXTURE_SECRET=never-list-this', enabled: true, autoConnect: true },
  { id: 'disabled', name: '停用', transport: 'stdio', endpoint: 'must-not-start', args: '', enabled: false },
] }));
const env = { ...process.env, APPDATA: fixture, LOCALAPPDATA: fixture, PATH: '', CODEGHOST_NODE: join(fixture, 'missing-node.exe') };
async function run(args, code) {
  let result;
  try { result = await exec(binary, ['mcp', ...args], { env, cwd: fixture, windowsHide: true, timeout: 20000 }); assert.equal(code, 0); }
  catch (error) { assert.equal(error.code, code, error.stderr); result = error; }
  const value = JSON.parse(result.stdout.trim()); assert.equal(value.exitCode, code); return value;
}
const listed = await run(['list'], 0);
assert.equal(listed.servers.length, 2);
assert.ok(!JSON.stringify(listed).includes('never-list-this'));
assert.ok(!JSON.stringify(listed).includes(process.execPath));
await assert.rejects(readFile(calls));
await run(['call', 'fixture', 'echo'], 2);
await run(['call', 'disabled', 'echo', '--allow-write'], 3);
await run(['call', 'missing', 'echo', '--allow-write'], 3);
await run(['call', 'fixture', 'echo', '--allow-write', '--args', '[]'], 2);
await run(['list', '--allow-write'], 2);
await assert.rejects(readFile(calls));
const success = await run(['call', 'fixture', 'echo', '--allow-write', '--args', JSON.stringify({ text: '鹈鹕骑自行车' })], 0);
assert.equal(success.result.content[0].text, '鹈鹕骑自行车');
await run(['call', 'fixture', 'unknown', '--allow-write'], 2);
await run(['call', 'fixture', 'fail', '--allow-write'], 1);
assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 2, '不得重放调用');
const audit = JSON.parse(await readFile(join(data, 'codeghost__mcp-audit__v1.json'), 'utf8'));
assert.equal(audit.length, 2);
assert.equal(audit[0].outcome, 'failed');
assert.equal(audit[1].outcome, 'succeeded');
console.log(JSON.stringify({ success: true, fixture, note: '真实 EXE，PATH 清空；Node 仅作为显式配置的 MCP 测试服务，不作为 CLI 运行时' }));
