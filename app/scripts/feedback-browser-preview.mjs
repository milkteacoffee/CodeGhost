import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({ root, appType: 'custom', server: { host: '127.0.0.1', port: 5184, strictPort: true } });
server.middlewares.use('/feedback-preview', async (_request, response, next) => {
  try {
    const html = await server.transformIndexHtml('/feedback-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="/src/__tests__/feedback.browser.tsx"></script></html>');
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  } catch (error) { next(error); }
});
await server.listen();
process.stdout.write('合成身份、无外网请求的反馈表单：http://127.0.0.1:5184/feedback-preview\n');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await server.close(); process.exit(0); });
