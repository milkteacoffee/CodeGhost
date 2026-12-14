import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I, IconSprite } from '../components/Icons';

test('桌面、前端和插件均嵌入用户指定新品牌原PNG，保留来源散列', () => {
  const publicIcon = readFileSync(new URL('../../public/icon-codeghost.svg', import.meta.url), 'utf8');
  const desktopIcon = readFileSync(new URL('../../src-tauri/icons/icon.svg', import.meta.url), 'utf8');
  assert.equal(readFileSync(new URL('../../public/favicon.svg', import.meta.url), 'utf8'), publicIcon);
  const manifest = JSON.parse(readFileSync(new URL('../../public/brand-assets.json', import.meta.url), 'utf8'));
  for (const [path, entry] of Object.entries(manifest.outputs) as Array<[string, { source: string; sha256: string }]>) {
    if (!path.startsWith('client/')) { continue; }
    const svg = readFileSync(new URL('../../../' + path.slice('client/'.length), import.meta.url), 'utf8');
    const embedded = svg.match(/xlink:href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
    assert.ok(embedded, path);
    assert.equal(createHash('sha256').update(Buffer.from(embedded[1], 'base64')).digest('hex'), manifest.sources[entry.source].sha256);
    assert.equal(createHash('sha256').update(svg.replace(/\r\n/g, '\n')).digest('hex'), entry.sha256);
    assert.doesNotMatch(svg, /<script\b|<foreignObject\b|href="https?:/);
  }
  assert.ok(desktopIcon.includes('width="512"'));
});

test('品牌仅按位置缩放，同一图形不受主题色和图标雪碧图加载影响', () => {
  for (const size of [16, 18, 20, 30, 40, 48]) {
    const html = renderToStaticMarkup(createElement(I, { name: 'i-logo', size, className: 'fixture-brand' }));
    assert.ok(html.includes('<img '));
    assert.ok(html.includes('src="/icon-codeghost.svg"'));
    assert.ok(html.includes('width="' + size + '" height="' + size + '"'));
    assert.ok(html.includes('class="ic codeghost-mark fixture-brand"'));
    assert.match(html, /alt=""/); assert.match(html, /aria-hidden="true"/);
    assert.doesNotMatch(html, /<use|<svg/);
  }
  assert.doesNotMatch(renderToStaticMarkup(createElement(IconSprite)), /id="i-logo"|lg-logo/);
});

test('功能图标使用Lucide纤细描边，默认尺寸和无障碍保持一致', () => {
  const html = renderToStaticMarkup(createElement(I, { name: 'i-folder' }));
  assert.ok(html.includes('lucide-folder'));
  assert.ok(html.includes('stroke-width="1.5"'));
  assert.doesNotMatch(html, /<use/);
  assert.match(html, /width[:=]["']?14/);
  assert.ok(html.includes('aria-hidden="true"'));
  assert.ok(!html.includes('<img'));
});
