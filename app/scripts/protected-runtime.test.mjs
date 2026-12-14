import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { bundleHeadlessLoader, stageProtectedRuntime } from './protected-runtime.mjs';
import { assertProtectedAssets } from './protected-assets.mjs';

async function fixture(context) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'codeghost-protection-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('产物阻断原始源码、调试符号、敏感文件与内联/外部源码映射', async context => {
  const root = await fixture(context);
  for (const name of ['source.ts', 'bundle.js.map', 'native.rs', 'native.pdb', '.env', '.env.local', 'src/core.js', 'bundle.dSYM/info']) {
    const directory = join(root, 'case-' + Math.random().toString(36).slice(2));
    const path = join(directory, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, 'fixture');
    await assert.rejects(assertProtectedAssets(directory), /源码|敏感文件/);
  }
  for (const reference of ['//# sourceMappingURL=app.js.map', '/*# sourceMappingURL=data:application/json;base64,e30= */']) {
    const directory = await mkdtemp(join(root, 'map-')); await writeFile(join(directory, 'app.js'), reference);
    await assert.rejects(assertProtectedAssets(directory), /源码映射/);
  }
});

test('资产保留必要代码与许可证，但拒绝链接和空目录', async context => {
  const root = await fixture(context);
  await assert.rejects(assertProtectedAssets(root), /不能为空/);
  await writeFile(join(root, 'app.js'), 'const active = true;'); await writeFile(join(root, 'LICENSE.txt'), 'third-party fixture notice');
  assert.deepEqual((await assertProtectedAssets(root)).files, ['LICENSE.txt', 'app.js']);
  const external = await mkdtemp(join(tmpdir(), 'codeghost-protection-external-'));
  try {
    await symlink(external, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(assertProtectedAssets(root), /符号链接/);
  } finally { await rm(join(root, 'linked'), { force: true }); await rm(external, { recursive: true, force: true }); }
});

test('构建只转换静态已声明模块，拒绝动态、越界和缺失入口', () => {
  const source = 'async function loadTsModule(relativePath) { throw new Error("development loader"); } const first = loadTsModule("src/api/headless.ts");';
  const converted = bundleHeadlessLoader(source);
  assert.match(converted, /import\("\.\.\/src\/api\/headless\.ts"\)/); assert.doesNotMatch(converted, /development loader/);
  for (const invalid of ['', 'async function loadTsModule(relativePath) {}', source.replace('"src/api/headless.ts"', 'path'), source.replace('src/api/headless.ts', 'src/../../private.ts')]) {
    assert.throws(() => bundleHeadlessLoader(invalid), /加载器|入口/);
  }
});

test('真实兼容CLI可在无源码、无tsx/TypeScript依赖下启动并执行只读任务', async context => {
  const directory = await fixture(context); const target = join(directory, 'runtime');
  const manifest = await stageProtectedRuntime(resolve(import.meta.dirname, '..'), target);
  assert.equal(manifest.protection, 'minified-bundle-no-source-map');
  assert.deepEqual(manifest.files, ['scripts/THIRD-PARTY-NOTICES.txt', 'scripts/headless-run.mjs']);
  assert.deepEqual(await readdir(target), ['portable-runtime-manifest.json', 'scripts']);
  const entry = join(target, 'scripts/headless-run.mjs'); const content = await readFile(entry, 'utf8');
  assert.doesNotMatch(content, /tsx\/esm\/api|sourceMappingURL|用 tsx 的动态能力/);
  assert.ok((await readFile(join(target, 'scripts/THIRD-PARTY-NOTICES.txt'), 'utf8')).length > 100);
  const environment = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HOME: directory, USERPROFILE: directory };
  const bridge = spawnSync(process.execPath, [entry, '--bridge-check'], { cwd: directory, env: environment, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(bridge.status, 0, bridge.stderr); assert.match(bridge.stdout, /自检通过/);
  const parser = spawnSync(process.execPath, [entry, '--request', '{}'], { cwd: directory, env: environment, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(parser.status, 2); assert.match(parser.stderr, /无法解析任务请求/);
  const module = await import(pathToFileURL(entry)); const events = [];
  const result = await module.runHeadlessRequest({ prompt: '报告完成', workspace: directory, allowWrite: false, outputFormat: 'json' }, {
    resolveModel: () => ({ providerId: 'openai', model: 'fixture-model' }), checkpoint: false,
    run: async (_prompt, options) => {
      for (const name of ['search_history', 'read_history', 'list_project_facts', 'propose_project_fact']) {
        assert.ok(!options.allowedTools.includes(name), '一次性宿主不能广告未支持的持久记忆工具');
      }
      return { text: 'bundle-complete', providerId: 'openai', model: 'fixture-model', usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], rounds: 0, toolCalls: 0, rejectedCalls: 0, mutated: false, switched: false, contextTokens: 0 };
    }, onEvent: event => events.push(event),
  });
  assert.equal(result.exitCode, 0, result.text); assert.equal(result.text, 'bundle-complete');
  assert.equal(events.filter(event => event.type === 'result').length, 1);
  assert.ok(events.some(event => event.type === 'notice' && event.kind === 'degraded' && event.message.includes('一次性内存会话')),
    '不支持的记忆能力必须可见，不能用空事实结果假装读取成功');
  await assert.rejects(stageProtectedRuntime(resolve(import.meta.dirname, '..'), target), /全新/);
});

test('发行配置关闭调试入口和环境变量注入，Mac只允许发布构建', async () => {
  const vite = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(vite, /envPrefix: \[\]/); assert.match(vite, /sourcemap: false/); assert.match(vite, /minify: true/);
  for (const name of ['tauri.conf.json', 'tauri.macos.conf.json']) {
    const config = JSON.parse(await readFile(new URL('../src-tauri/' + name, import.meta.url), 'utf8'));
    assert.equal(config.app.windows[0].devtools, false);
    assert.doesNotMatch(config.app.windows[0].additionalBrowserArgs ?? '', /msSmartScreenProtection|disable-web-security|ignore-certificate-errors/);
  }
  for (const name of ['default.json', 'companion.json']) {
    const config = JSON.parse(await readFile(new URL('../src-tauri/capabilities/' + name, import.meta.url), 'utf8'));
    assert.equal(config.remote, undefined);
  }
  const source = await readFile(new URL('./build-macos-preview.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /'--debug'/); assert.match(source, /'target', target, 'release', 'bundle'/);
});
