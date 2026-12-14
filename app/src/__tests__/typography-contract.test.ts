import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveAppearance } from '../api/appearance';

function styleFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? styleFiles(target) : entry.name.endsWith('.css') ? [target] : [];
  });
}

test('所有界面不再使用9–11px固定小字，字号跟随语义标尺', () => {
  for (const file of styleFiles('src')) {
    const source = readFileSync(file, 'utf8');
    const small = [...source.matchAll(/\bfont(?:-size)?\s*:\s*(?:(?:normal|bold|[1-9]\d{2})\s+)?(\d+(?:\.\d+)?)px/g)]
      .filter(match => Number(match[1]) > 0 && Number(match[1]) < 12);
    assert.deepEqual(small.map(match => match[0]), [], file);
    assert.doesNotMatch(source, /-webkit-font-smoothing:\s*antialiased/, file);
  }
});

test('标准和大字号都区分辅助、控件、正文、分区、页面标题', () => {
  for (const textSize of ['standard', 'large'] as const) {
    const tokens = resolveAppearance({ themeMode: 'dark', themeColor: '#181c23', accentColor: '#3ec6ff', textSize });
    const sizes = ['caption', 'control', 'body', 'section', 'heading'].map(role => Number.parseInt(tokens['--text-' + role]));
    assert.ok(sizes[0] >= 12);
    assert.ok(sizes[1] >= 14);
    assert.ok(sizes.every((size, index) => index === 0 || size > sizes[index - 1]));
  }
});

test('官方与中转使用不同语义图形，不仅依赖颜色', () => {
  const icons = readFileSync('src/components/Icons.tsx', 'utf8');
  const direct = icons.match(/<symbol id="i-official-direct"[\s\S]*?<\/symbol>/)?.[0];
  const relay = icons.match(/<symbol id="i-relay-route"[\s\S]*?<\/symbol>/)?.[0];
  assert.ok(direct?.includes('<path'));
  assert.ok(relay?.includes('<rect'));
  assert.notEqual(direct, relay);
  const models = readFileSync('src/components/ModalModels.tsx', 'utf8');
  assert.match(models, /className="mm-grp"><I name="i-official-direct"/);
  assert.match(models, /className="mm-grp"><I name="i-relay-route"/);
  assert.ok(models.indexOf('id="mm-connect-heading"') < models.indexOf('id="mm-select-heading"'));
  assert.ok(models.indexOf('id="mm-select-heading"') < models.indexOf('id="mm-advanced-content"'));
  assert.ok(models.indexOf('id="mm-advanced-content"') < models.indexOf('className="mm-diagnostics"'));
});
