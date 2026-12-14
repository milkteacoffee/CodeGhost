import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
const exec = promisify(execFile);
const binary = resolve('app/src-tauri/target/debug/codeghost.exe');
const fixture = await mkdtemp(join(tmpdir(), 'codeghost-mcp-http-'));
const data = join(fixture, 'com.codeghost.dev', 'persistent-kv'); await mkdir(data, { recursive: true });
let stream, failure, count = 0, deletes = 0;
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/sse' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: endpoint\ndata: /message\n\n'); stream = res; return;
    }
    if (req.method === 'DELETE') { deletes++; res.writeHead(204); res.end(); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (!('id' in body)) { res.writeHead(202); res.end(); return; }
    if (req.url === '/http' && body.method !== 'initialize') assert.equal(req.headers['mcp-session-id'], 'fixture-session');
    let result;
    if (body.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    else if (body.method === 'tools/list') result = { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] };
    else {
      assert.equal(body.method, 'tools/call'); count++;
      assert.equal(body.params.arguments.text, '远程鹈鹕');
      result = { content: [{ type: 'text', text: '远程鹈鹕' }] };
    }
    const reply = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
    if (req.url === '/message') { stream.write(`event: message\ndata: ${reply}\n\n`); res.writeHead(202); res.end(); }
    else { res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'fixture-session' }); res.end(reply); }
  } catch (error) { failure = error; res.writeHead(500); res.end('{}'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const port = server.address().port;
  const ids = ['http', 'sse'].map(transport => ({ id: 'fixture-' + crypto.randomUUID(), name: transport, transport,
    endpoint: `http://127.0.0.1:${port}/${transport}`, headers: '', authMode: 'headers', enabled: true }));
  await writeFile(join(data, 'codeghost__agent-settings__v1.json'), JSON.stringify({ mcpServers: ids }));
  const env = { ...process.env, APPDATA: fixture, LOCALAPPDATA: fixture, PATH: '', CODEGHOST_NODE: join(fixture, 'missing.exe') };
  for (const config of ids) {
    const result = await exec(binary, ['mcp', 'call', config.id, 'echo', '--allow-write', '--args', JSON.stringify({ text: '远程鹈鹕' })], { env, cwd: fixture, windowsHide: true, timeout: 20000 });
    const value = JSON.parse(result.stdout.trim()); assert.equal(value.exitCode, 0); assert.equal(value.result.content[0].text, '远程鹈鹕');
    if (failure) throw failure;
  }
  assert.equal(count, 2); assert.equal(deletes, 1);
  const audit = JSON.parse(await readFile(join(data, 'codeghost__mcp-audit__v1.json'), 'utf8'));
  assert.equal(audit.length, 2); assert.ok(audit.every(item => item.outcome === 'succeeded'));
  console.log(JSON.stringify({ success: true, fixture, count, deletes, boundary: '真实 EXE + 本机 HTTP/SSE fixture；不代表公网 OAuth 服务验收' }));
} finally { stream?.end(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
