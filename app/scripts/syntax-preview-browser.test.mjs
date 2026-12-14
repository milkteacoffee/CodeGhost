import { writeFile, mkdir, readdir, lstat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 仅构建/服务合成 fixture；浏览器验证由官方 browser-use MCP 完成，不导入或启动外部浏览器。
const { values } = parseArgs({ options: { out: { type: 'string' }, port: { type: 'string', default: '0' }, 'build-only': { type: 'boolean', default: false } } });
const app = fileURLToPath(new URL('../', import.meta.url));
const evidenceRoot = path.resolve(app, '../.dgb-local/java-timeline-20261208');
const round = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.resolve(values.out || path.join(evidenceRoot, 'syntax/fixture-' + round));
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('--port 必须是 0 到 65535 的整数');
const relative = path.relative(evidenceRoot, out);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error(`输出必须是本轮独立子目录：${evidenceRoot}`);
// 在任何 mkdir 前校验现有路径段，拒绝联接/符号链接把本轮输出重定向到根外。
let current = path.parse(out).root;
for (const segment of out.slice(current.length).split(path.sep)) {
  current = path.join(current, segment);
  try {
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error(`输出路径必须是普通目录，不能经过链接：${current}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
try {
  if ((await readdir(out)).length) throw Error(`拒绝覆盖非空证据目录：${out}`);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(out, { recursive: true });
const trackedSources = ['src/api/syntaxLanguage.ts', 'src/api/syntaxHighlight.ts', 'src/api/mybatisSyntax.ts', 'src/components/syntax-code.css',
  'src/__tests__/syntax-highlight.test.tsx', 'src/__tests__/syntax-preview.browser.tsx', 'scripts/syntax-preview-browser.test.mjs'];
const sourceHashes = Object.fromEntries(await Promise.all(trackedSources.map(async source => [source,
  createHash('sha256').update(await readFile(path.join(app, source))).digest('hex')])));
const sourceId = createHash('sha256').update(JSON.stringify(sourceHashes)).digest('hex');
const entry = path.join(out, 'index.html');
await writeFile(entry, '<!doctype html><html><head><meta charset="utf-8"><title>CodeGhost 合成语法 fixture</title></head><body><div id="app" data-theme="dark"></div><script type="module" src="/src/__tests__/syntax-preview.browser.tsx"></script></body></html>');
const result = await build({ root: out, envDir: false, publicDir: false, configFile: false, cacheDir: path.join(out, 'vite-cache'), plugins: [react(), tailwindcss()],
  resolve: { alias: { '/src': path.join(app, 'src'), '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, sourcemap: true, rollupOptions: { input: entry } } });
const outputs = (Array.isArray(result) ? result : [result]).flatMap(item => item.output);
const files = new Map(outputs.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
const html = [...files.keys()].find(name => name.endsWith('.html'));
if (!html) throw Error('合成 fixture 未生成 HTML 入口');
await mkdir(path.join(out, 'maps'));
for (const [name, content] of files) if (name.endsWith('.map')) await writeFile(path.join(out, 'maps', path.basename(name)), content);
const report = { status: values['build-only'] ? 'built' : 'serving', mode: 'synthetic-fixture-only', browserVerification: 'not_run',
  scope: '共享文件/Markdown 组件和合成 Java/Spring/properties/pom/Mapper 样例；非真实桌面、业务工程或 IDE 语义验收',
  out, sourceId, sourceHashes, files: [...files.keys()], origin: null };
const save = () => writeFile(path.join(out, 'fixture.json'), JSON.stringify(report, null, 2));
if (values['build-only']) {
  await save(); console.log(JSON.stringify(report));
} else {
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return; }
    let name;
    try { const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname); name = pathname === '/' ? html : pathname.slice(1); }
    catch { response.writeHead(400); response.end(); return; }
    if (name === 'favicon.ico') { response.writeHead(204); response.end(); return; }
    if (!files.has(name)) { response.writeHead(404); response.end('Not found'); return; }
    response.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript;charset=utf-8' : name.endsWith('.css') ? 'text/css;charset=utf-8' : name.endsWith('.map') ? 'application/json' : 'text/html;charset=utf-8');
    response.end(request.method === 'HEAD' ? undefined : files.get(name));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  report.origin = 'http://127.0.0.1:' + server.address().port;
  await save(); console.log('SYNTAX_FIXTURE_READY ' + JSON.stringify(report));
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    report.status = 'stopped'; await save();
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
