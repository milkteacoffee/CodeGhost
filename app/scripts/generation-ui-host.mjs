import { createServer } from 'vite';

const server = await createServer({ appType: 'custom', server: { host: '127.0.0.1', port: 5197, strictPort: true } });
server.middlewares.use('/__generation_test__', async (_request, response, next) => {
  try {
    const html = await server.transformIndexHtml('/__generation_test__', '<!doctype html><meta charset="utf-8"><script type="module" src="/src/__tests__/generation-settings.browser.tsx"></script>');
    response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html);
  } catch (error) { next(error); }
});
await server.listen();
console.log('Generation browser fixture: http://127.0.0.1:5197/__generation_test__');
process.once('SIGINT', async () => { await server.close(); process.exit(0); });
