import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = await build({
  absWorkingDir: root, entryPoints: ['src/__tests__/composer-submission.browser.tsx'],
  bundle: true, write: false, outdir: 'memory-composer', format: 'esm', target: 'es2023',
  jsx: 'automatic', loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{ name: 'isolated-send-boundaries', setup(builder) {
    builder.onLoad({ filter: /[\\/]api[\\/](agent|sessionTurn)\.ts$/ }, args => {
      let contents = readFileSync(args.path, 'utf8');
      if (basename(args.path) === 'agent.ts') {
        const marker = 'export async function runAgent(userMessage: string, options: AgentOptions): Promise<AgentRunResult> {';
        assert.ok(contents.includes(marker));
        contents = contents.replace(marker, `${marker}\nreturn (window as any).__composerFixture.runAgent(userMessage, options);`);
      } else {
        const marker = '): Promise<PreparedTurn> {';
        assert.ok(contents.includes(marker));
        contents = contents.replace(marker, `${marker}\nawait (window as any).__composerFixture.beforeTurn();`);
      }
      return { contents, loader: 'ts' };
    });
  } }],
});
const resources = new Map(result.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
const js = [...resources.keys()].find(path => path.endsWith('.js'));
const css = [...resources.keys()].find(path => path.endsWith('.css'));
assert.ok(js);
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>发送草稿保护 · 隔离验收</title>${css ? `<link rel="stylesheet" href="${css}">` : ''}</head><body><div id="root"></div><script type="module" src="${js}"></script></body></html>`;
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'");
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/') { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html); return; }
  const content = resources.get(path);
  if (!content) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
  response.end(content);
});
server.listen(0, '127.0.0.1', () => console.log(`composer fixture: http://127.0.0.1:${server.address().port}/`));
