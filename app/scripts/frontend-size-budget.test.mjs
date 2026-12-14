import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { build } from 'vite';
import { FRONTEND_CHUNK_LIMIT_BYTES, frontendSizeBudgetPlugin, frontendSizeReport } from './frontend-size-budget.ts';

const chunk = (code, fileName = 'assets/renamed.js', moduleIds = ['D:/fixture/src/App.tsx']) => ({ code, fileName, moduleIds });

test('前端预算保持原始1200000字节，不用显示kB或压缩体积判断', () => {
  assert.equal(FRONTEND_CHUNK_LIMIT_BYTES, 1_200_000);
  const report = frontendSizeReport([chunk('中'.repeat(400_000))]);
  assert.equal(report.app.bytes, 1_200_000);
  assert.equal(report.totalJavaScriptBytes, 1_200_000);
  assert.throws(() => frontendSizeReport([chunk('中'.repeat(400_000) + 'a')]), /1200001.*1200000/);
});

for (const moduleId of ['D:/fixture/src/App.tsx', 'D:\\fixture\\src\\App.tsx', '/fixture/src/App.tsx']) {
  test('按真实模块而非chunk文件名识别App：' + moduleId, () => {
    const report = frontendSizeReport([chunk('app', 'assets/anything.js', [moduleId])]);
    assert.equal(report.app.fileName, 'assets/anything.js');
    assert.equal(report.app.bytes, 3);
  });
}

for (const chunks of [[], [chunk('other', 'other.js', ['/src/Other.tsx'])], [chunk('first'), chunk('second', 'second.js')]]) {
  test('App模块缺失或重复时失败关闭：' + chunks.length, () => {
    assert.throws(() => frontendSizeReport(chunks), /无法唯一定位/);
  });
}

for (const name of ['settings.js', 'vendor.js', 'renamed-App.js']) {
  test('移动或改名不能豁免其他超大chunk：' + name, () => {
    assert.throws(() => frontendSizeReport([chunk('app'), chunk('x'.repeat(1_200_001), name, ['/other.ts'])]), /体积超限/);
  });
}

test('报告列出所有JS块和总量，不把拆分声称为总下载体积归零', () => {
  const report = frontendSizeReport([chunk('ab', 'z.js'), chunk('中', 'a.js', ['/settings.ts'])]);
  assert.deepEqual(report.chunks, [{ fileName: 'a.js', bytes: 3 }, { fileName: 'z.js', bytes: 2 }]);
  assert.equal(report.totalJavaScriptBytes, 5);
  assert.equal(report.limitBytes, 1_200_000);
});

test('生产构建钩子超限时抛错，不发成功报告或降为警告', () => {
  const plugin = frontendSizeBudgetPlugin();
  assert.equal(plugin.apply, 'build');
  assert.equal(plugin.enforce, 'post');
  assert.equal(plugin.generateBundle.order, 'post');
  const emitted = [];
  const context = { emitFile: value => emitted.push(value), error: message => { throw new Error(message); } };
  assert.throws(() => plugin.generateBundle.handler.call(context, {}, { app: { type: 'chunk', ...chunk('x'.repeat(1_200_001)) } }), /体积超限/);
  assert.equal(emitted.length, 0);
  plugin.generateBundle.handler.call(context, {}, { app: { type: 'chunk', ...chunk('中') }, css: { type: 'asset', fileName: 'theme.css', source: 'x'.repeat(1_200_001) } });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].fileName, 'frontend-size-budget.json');
  assert.equal(JSON.parse(emitted[0].source).app.bytes, 3);
});

test('真实Vite构建输出报告，超限真实构建退出失败且不清理已有目录', async () => {
  const evidence = resolve('../.dgb-local/frontend-budget-tests');
  await mkdir(evidence, { recursive: true });
  const root = await mkdtemp(join(evidence, '含空格构建-'));
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'index.html'), '<script type="module" src="/src/App.tsx"></script>');
  await writeFile(join(root, 'src/App.tsx'), 'document.body.onclick = () => import("./Settings.js").then(module => console.log(module.default));');
  await writeFile(join(root, 'src/Settings.js'), 'import "./settings.css"; export default "预算正常";');
  await writeFile(join(root, 'src/settings.css'), 'body { color: red; }');
  const dist = join(root, 'output');
  const options = { root, configFile: false, envDir: false, logLevel: 'silent', plugins: [frontendSizeBudgetPlugin()],
    build: { outDir: dist, emptyOutDir: false, minify: false, reportCompressedSize: false } };
  await build(options);
  const report = JSON.parse(await readFile(join(dist, 'frontend-size-budget.json'), 'utf8'));
  for (const item of report.chunks) assert.equal((await readFile(join(dist, item.fileName))).byteLength, item.bytes);
  await writeFile(join(dist, 'preserve.txt'), '保留已有证据');
  await writeFile(join(root, 'src/App.tsx'), 'console.log(' + JSON.stringify('x'.repeat(1_200_001)) + ');');
  await assert.rejects(build(options), /体积超限/);
  assert.equal(await readFile(join(dist, 'preserve.txt'), 'utf8'), '保留已有证据');
});

test('预算测试独立接入原烟测前置且不放宽构建配置', async () => {
  const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.scripts['test:frontend-budget'], 'node --import tsx --test scripts/frontend-size-budget.test.mjs');
  assert.equal(packageJson.scripts['pretest:smoke'].split('npm run test:frontend-budget').length - 1, 1);
  const { resolveConfig } = await import('vite');
  const resolved = await resolveConfig({ configFile: new URL('../vite.config.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') }, 'build');
  assert(resolved.plugins.some(plugin => plugin.name === 'codeghost-frontend-size-budget'));
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(config, /chunkSizeWarningLimit|FRONTEND.*(?:DISABLE|SKIP)/);
});
