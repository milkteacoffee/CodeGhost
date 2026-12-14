import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildWebview } from './build-webview.mjs';

test('插件独立生成版本元数据且不把生成源码留在交付目录', async () => {
  const evidence = fileURLToPath(new URL('../../../.dgb-local/', import.meta.url));
  const output = await mkdtemp(path.join(evidence, 'version-metadata-regression-'));
  try {
    const result = await buildWebview(output);
    const html = await readFile(path.join(output, 'index.html'), 'utf8');
    assert.ok(result.scriptBytes > 0 && result.styleBytes > 0);
    assert.equal(result.htmlBytes, Buffer.byteLength(html));
    assert.ok(html.includes('<div id="app"></div>'));
    assert.ok(html.includes('/*CODEGHOST_BRIDGE*/'));
    const files = await readdir(output);
    assert.ok(files.includes('index.html'));
    for (const transient of ['versionHistory.generated.ts', 'workbench.js', 'workbench.css']) {
      assert.ok(!files.includes(transient), transient);
    }
    assert.ok(!html.includes('src="../data/versionHistory.generated'));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
