import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { PROVIDERS, providerById } from '../data/providers';
import { providerAvatarIdentity, providerAvatarLogoSource, providerAvatarSize, PROVIDER_AVATAR_TONES } from '../components/providerAvatarIdentity';
Object.assign(globalThis, { React });
const { ProviderAvatar } = await import('../components/ProviderAvatar');
const { ProviderBrandIcon } = await import('../components/ProviderBrandIcon');
const { ProviderMark } = await import('../components/ProviderMark');
const { ProviderOption } = await import('../components/ProviderOption');
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

test('英文、中文、数字和Unicode名称提取可辨识首字，空名称使用服务器图标', () => {
  for (const [name, initial] of [
    ['deepkey.top', 'D'], ['硅基流动', '硅'], ['3hdmx.com', '3'], ['  deep key  ', 'D'],
    ['ＤｅｅｐＫｅｙ', 'D'], ['équipe', 'É'], ['🧩 我的渠道', '我'], ['𠀀渠道', '𠀀'],
  ]) {
    assert.equal(providerAvatarIdentity(name).initial, initial);
    const html = renderToStaticMarkup(<ProviderAvatar name={name} />);
    assert.ok(html.includes('>' + initial + '</span>'));
    assert.doesNotMatch(html, /lucide-plug|lucide-server|<img/);
  }
  for (const name of [undefined, null, '', '  ', '🔌 …']) {
    const html = renderToStaticMarkup(<ProviderAvatar name={name} />);
    assert.equal(providerAvatarIdentity(name).initial, '');
    assert.match(html, /lucide-server/);
    assert.match(html, /data-avatar-tone="neutral"/);
  }
});

test('色系由规范名称稳定决定，大小写和首尾空白不引入随机差异', () => {
  assert.equal(providerAvatarIdentity('deepkey.top').tone, 'cyan');
  assert.equal(providerAvatarIdentity('3hdmx.com').tone, 'blue');
  assert.deepEqual(providerAvatarIdentity('  DEEPKEY.TOP '), providerAvatarIdentity('deepkey.top'));
  assert.deepEqual(providerAvatarIdentity('deep   key'), providerAvatarIdentity('deep key'));
  const tones = new Set(Array.from({ length: 100 }, (_, index) => providerAvatarIdentity('渠道' + index).tone));
  assert.deepEqual([...tones].sort(), [...PROVIDER_AVATAR_TONES].sort());
});

test('尺寸有界、无名称和未知ID安全回退，不把名称当作HTML或品牌ID', () => {
  assert.equal(providerAvatarSize(), 20);
  assert.equal(providerAvatarSize(NaN), 20);
  assert.equal(providerAvatarSize(Infinity), 20);
  assert.equal(providerAvatarSize(-20), 12);
  assert.equal(providerAvatarSize(10000), 48);
  assert.equal(providerAvatarSize(18.4), 18);
  const html = renderToStaticMarkup(<ProviderAvatar name={'<img src=x onerror=alert(1)>'} size={24} className="fixture" />);
  assert.match(html, /fixture/);
  assert.match(html, /width:24px;height:24px/);
  assert.doesNotMatch(html, /<img|onerror|alert/);
  for (const providerId of ['constructor', '__proto__', 'unknown']) {
    assert.match(renderToStaticMarkup(<ProviderBrandIcon providerId={providerId} />), /lucide-server/);
  }
  assert.match(renderToStaticMarkup(<ProviderBrandIcon providerId="oneapi-test" name="OpenAI中转站" />), />O<\/span>/);
});

test('所有目录官方渠道及本地Ollama使用随包SVG，未命名第三方不会误用厂商', () => {
  for (const provider of PROVIDERS.filter(item => item.type === 'official' || item.id === 'ollama')) {
    const html = renderToStaticMarkup(<ProviderBrandIcon providerId={provider.id} size={20} />);
    assert.ok(html.includes('data-provider-brand="' + provider.id + '"'));
    assert.match(html, /<svg[^>]*width="20"|<svg[\s\S]*width="20"/);
    assert.match(html, /<path/);
    assert.doesNotMatch(html, /provider-avatar|<img|lucide-plug|src="https?:/);
  }
  const relay = renderToStaticMarkup(<ProviderBrandIcon providerId="siliconflow" />);
  assert.match(relay, />硅<\/span>/);
  assert.doesNotMatch(relay, /<svg|<img/);
});

test('只接受显式本地Logo，自定义Logo优先，远程与可执行地址不产生图片请求', () => {
  assert.equal(providerAvatarLogoSource(PNG), PNG);
  assert.equal(providerAvatarLogoSource(' blob:http://localhost/test '), 'blob:http://localhost/test');
  for (const source of [undefined, '', 'https://remote.example/logo.png', 'file:///private/image.png',
    'javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/png;base64,']) {
    assert.equal(providerAvatarLogoSource(source), '');
    assert.doesNotMatch(renderToStaticMarkup(<ProviderAvatar name="渠道" logoSrc={source} />), /<img/);
  }
  const html = renderToStaticMarkup(<ProviderBrandIcon providerId="openai" logoSrc={PNG} name="自定义" />);
  assert.match(html, /<img/);
  assert.match(html, /alt=""/);
  assert.match(html, /referrerPolicy="no-referrer"/i);
  assert.doesNotMatch(html, /<svg/);
});

test('快捷选模、路由列表和设置选项共享真实名称，状态文字不参与头像哈希', () => {
  for (const [name, initial] of [['deepkey.top', 'D'], ['硅基流动', '硅'], ['3hdmx.com', '3']]) {
    const mark = renderToStaticMarkup(<ProviderMark provider={providerById('oneapi-custom')} name={name} size={16} />);
    const option = renderToStaticMarkup(<ProviderOption providerId="oneapi-custom" name={name}>{name} · 已连接</ProviderOption>);
    assert.ok(mark.includes('>' + initial + '</span>'));
    assert.ok(option.includes('>' + initial + '</span>'));
    assert.match(option, /provider-option-check/);
    assert.match(option, /已连接/);
    assert.match(mark, new RegExp('data-avatar-tone="' + providerAvatarIdentity(name).tone + '"'));
  }
  assert.match(renderToStaticMarkup(<ProviderMark provider={providerById('oneapi')} />), />O<\/span>/);
});
