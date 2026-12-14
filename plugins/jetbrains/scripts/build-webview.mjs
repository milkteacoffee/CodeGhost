import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, unlink, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const app = path.join(repository, 'app');
const resolve = createRequire(path.join(app, 'package.json')).resolve;
const { build } = await import(pathToFileURL(resolve('vite')).href);
const { default: react } = await import(pathToFileURL(resolve('@vitejs/plugin-react')).href);
const { default: tailwind } = await import(pathToFileURL(resolve('@tailwindcss/vite')).href);

/** 构建自包含页面，运行时仅通过宿主白名单桥接本地 CLI。 */
export async function buildWebview(output, { sourcemap = false } = {}) {
  await mkdir(output, { recursive: true });
  const candidates = path.join(repository, '.dgb-local/frontend-candidates');
  await mkdir(candidates, { recursive: true });
  const metadataDirectory = await mkdtemp(path.join(candidates, 'plugin-version-'));
  const versionMetadata = path.join(metadataDirectory, 'versionHistory.generated.ts');
  try {
  execFileSync(process.execPath, [path.join(app, 'scripts/generate-version-history.mjs'), '--output', versionMetadata],
    { cwd: repository, windowsHide: true, timeout: 30000, stdio: 'pipe' });
  await build({ root: app, configFile: false, envDir: false, plugins: [react(), tailwind()],
    resolve: { alias: { '@generated/version-history': versionMetadata } },
    define: { 'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.CODEGHOST_LOGO_SRC': JSON.stringify('data:image/svg+xml;base64,'
        + (await readFile(path.join(app, 'public/icon-codeghost.svg'))).toString('base64')) },
    build: { outDir: output, emptyOutDir: false, target: 'es2022', sourcemap, reportCompressedSize: false,
      lib: { entry: path.join(app, 'src/ideWorkbench/Workbench.tsx'), name: 'CodeGhostWorkbench', formats: ['iife'],
        fileName: () => 'workbench.js', cssFileName: 'workbench' },
      rolldownOptions: { output: { codeSplitting: false } } } });
  const script = await readFile(path.join(output, 'workbench.js'), 'utf8');
  const style = await readFile(path.join(output, 'workbench.css'), 'utf8');
  const policy = "default-src 'none'; script-src 'nonce-codeghost'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data:; frame-src 'self' about:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="' + policy + '"><style>' + style.replaceAll('</style', '<\\/style') + '</style>'
    + '<div id="app"></div><script nonce="codeghost">/*CODEGHOST_BRIDGE*/\n'
    + 'window.addEventListener("error",function(){window.codeghostPost&&window.codeghostPost({type:"viewError"})});'
    + 'window.addEventListener("unhandledrejection",function(){window.codeghostPost&&window.codeghostPost({type:"viewError"})});'
    + '</script><script nonce="codeghost">'
    + script.replaceAll('</script', '<\\/script') + '</script></html>';
  await writeFile(path.join(output, 'index.html'), html);
  await unlink(path.join(output, 'workbench.js'));
  await unlink(path.join(output, 'workbench.css'));
  return { scriptBytes: Buffer.byteLength(script), styleBytes: Buffer.byteLength(style), htmlBytes: Buffer.byteLength(html) };
  } finally {
    await rm(metadataDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4 || process.argv[2] !== '--out') throw new Error('请提供 --out 输出目录');
  console.log(JSON.stringify(await buildWebview(path.resolve(process.argv[3]))));
}
