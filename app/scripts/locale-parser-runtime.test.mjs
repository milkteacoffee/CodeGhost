import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { localeParserEnvironment, resolveLocalePython } from './locale-parser-runtime.ts';

test('维护者专项 Python 仅允许显式路径，不是平台随包依赖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeghost-parser-runtime-'));
  try {
    const bundledNode = join(root, 'runtimes', 'node', 'node.exe');
    const bundledPython = join(root, 'runtimes', 'python', 'python.exe');
    const explicitPython = join(root, '显式 Python 目录', 'python.exe');
    for (const filename of [bundledNode, bundledPython, explicitPython]) {
      await mkdir(dirname(filename), { recursive: true });
      await writeFile(filename, 'selection fixture only; never executed');
    }
    const implicit = resolveLocalePython({ env: {} });
    assert.equal(implicit.status, 'unavailable');
    assert.equal(implicit.source, 'none', '即使存在历史随包 Python，也不自动选择');
    assert.match(implicit.error, /不是平台随包依赖/);
    assert.deepEqual(resolveLocalePython({ env: { CODEGHOST_LOCALE_PYTHON: explicitPython } }),
      { status: 'ready', source: 'explicit', executable: explicitPython });
    for (const invalid of ['', ' ', 'python', 'python.exe', './python', '../python.exe']) {
      const result = resolveLocalePython({ env: { CODEGHOST_LOCALE_PYTHON: invalid } });
      assert.equal(result.status, 'unavailable', invalid);
      assert.equal(result.source, 'explicit');
      assert.match(result.error, /绝对路径/);
    }
    for (const invalid of [root, join(root, 'not-present.exe')]) {
      const result = resolveLocalePython({ env: { CODEGHOST_LOCALE_PYTHON: invalid } });
      assert.equal(result.status, 'unavailable');
      assert.equal(result.source, 'explicit', '显式选择不可用时不回退任何历史随包或系统 Python');
    }
    const missing = resolveLocalePython({ env: {} });
    assert.equal(missing.status, 'unavailable');
    assert.equal(missing.source, 'none');
    assert.match(missing.error, /不是平台随包依赖/);
    const ambient = resolveLocalePython({ env: { PATH: dirname(explicitPython), PYTHONHOME: root } });
    assert.equal(ambient.status, 'unavailable', '不从环境或其他产品安装中寻找 Python');
  } finally {
    const local = relative(resolve(tmpdir()), resolve(root));
    assert.ok(local && !local.startsWith('..') && !local.includes(':'));
    await rm(root, { recursive: true });
  }
});

test('解析子进程只继承必要系统变量，不继承 Provider 或语言启动注入变量', () => {
  const input = { SYSTEMROOT: 'system', windir: 'windows', TEMP: 'temp', TMP: 'tmp', LANG: 'zh_CN', LC_ALL: 'C',
    CODEGHOST_LOCALE_API_KEY: 'test-secret', OTHER_PROVIDER_API_KEY: 'other-secret', PATH: 'other-tools',
    NODE_OPTIONS: '--import=bad.mjs', NODE_PATH: 'bad', PYTHONPATH: 'bad', PYTHONHOME: 'bad', CUSTOM: 'private' };
  assert.deepEqual(localeParserEnvironment(input),
    { SYSTEMROOT: 'system', windir: 'windows', TEMP: 'temp', TMP: 'tmp', LANG: 'zh_CN', LC_ALL: 'C' });
  assert.equal(input.CODEGHOST_LOCALE_API_KEY, 'test-secret', '不修改调用者环境');
});
