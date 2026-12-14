import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { browserTestEnvironment } from './browser-test-environment.mjs';

test('浏览器验收使用当前仓库与当前 Node，仅接受显式已有依赖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-browser-env-'));
  try {
    const appRoot = join(root, '含空格 项目', 'app');
    await mkdir(join(appRoot, 'scripts'), { recursive: true });
    const modulePath = join(root, 'explicit-module.mjs');
    const browserPath = join(root, 'explicit-browser.exe');
    const versionHistory = join(appRoot, 'src', 'data', 'versionHistory.generated.ts');
    await mkdir(join(appRoot, 'src', 'data'), { recursive: true });
    await writeFile(versionHistory, 'export const VERSION_HISTORY = [];');
    await writeFile(modulePath, 'throw new Error("selection-only; do not import");');
    await writeFile(browserPath, 'selection-only; do not execute');
    const scriptUrl = pathToFileURL(join(appRoot, 'scripts', 'fixture.mjs'));
    const env = { CODEGHOST_BROWSER_MODULE: modulePath, CODEGHOST_BROWSER_EXE: browserPath };
    assert.deepEqual(browserTestEnvironment(scriptUrl, env), { appRoot, repositoryRoot: resolve(appRoot, '..'),
      node: process.execPath, moduleUrl: pathToFileURL(modulePath).href, browser: browserPath, versionHistory });
    assert.throws(() => browserTestEnvironment(scriptUrl, {}), /CODEGHOST_BROWSER_MODULE.*显式/);
    assert.throws(() => browserTestEnvironment(scriptUrl, { CODEGHOST_BROWSER_MODULE: modulePath }), /CODEGHOST_BROWSER_EXE/);
    for (const name of ['CODEGHOST_BROWSER_MODULE', 'CODEGHOST_BROWSER_EXE']) {
      for (const invalid of ['', ' ', 'relative-file', './relative-file', '../relative-file']) {
        assert.throws(() => browserTestEnvironment(scriptUrl, { ...env, [name]: invalid }), /绝对路径/);
      }
      assert.throws(() => browserTestEnvironment(scriptUrl, { ...env, [name]: root }), /不能指向目录/);
      assert.throws(() => browserTestEnvironment(scriptUrl, { ...env, [name]: join(root, 'missing') }), /文件不可用/);
    }
    assert.equal(browserTestEnvironment(scriptUrl, { ...env, CODEGHOST_VERSION_HISTORY_PATH: modulePath }).versionHistory,
      modulePath, '显式生成元数据路径覆盖默认值');
    for (const invalid of ['', 'relative.ts', join(root, 'missing-version.ts')]) {
      assert.throws(() => browserTestEnvironment(scriptUrl, { ...env, CODEGHOST_VERSION_HISTORY_PATH: invalid }),
        /CODEGHOST_VERSION_HISTORY_PATH/);
    }
  } finally {
    const local = relative(resolve(tmpdir()), resolve(root));
    assert.ok(local && !local.startsWith('..') && !local.includes(':'));
    await rm(root, { recursive: true });
  }
});

test('两个旧浏览器入口统一使用显式环境，不绑定个人或竞品安装', async () => {
  for (const name of ['semantic-ui-browser.test.mjs', 'ui-boundaries-browser.test.mjs']) {
    const source = await readFile(new URL(name, import.meta.url), 'utf8');
    assert.match(source, /browserTestEnvironment\(import\.meta\.url\)/);
    assert.doesNotMatch(source, /workbuddy|C:\/Users|D:\/Projects/i);
  }
});
