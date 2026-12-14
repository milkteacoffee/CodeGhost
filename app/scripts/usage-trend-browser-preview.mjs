import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
export async function startUsageTrendPreview(port = 5186) {
  const server = await createServer({ root, appType: 'custom', server: { host: '127.0.0.1', port, strictPort: true } });
  server.middlewares.use('/usage-trend-preview', async (_request, response, next) => {
    try {
      const html = await server.transformIndexHtml('/usage-trend-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="/src/__tests__/usage-trend.browser.tsx"></script></html>');
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(html);
    } catch (error) { next(error); }
  });
  await server.listen();
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await startUsageTrendPreview();
  process.stdout.write('仅使用合成本地记录的用量页：http://127.0.0.1:5186/usage-trend-preview' + String.fromCharCode(10));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await server.close(); process.exit(0); });
}
