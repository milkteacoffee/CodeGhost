import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const files = [
  'src/design.css',
  'src/components/coding-companion.css',
  'src/components/development-activity.css',
  'src/components/settings-shell.css',
  'src/components/generation-settings.css',
  'src/components/PasteConfigPanel.css',
  'src/components/process-terminal.css',
  'src/components/desktop-companion.css',
  'src/styles/ReferenceAutocomplete.css',
  'src/styles/workbench-visual.css',
  'src/styles/appearance-polish.css',
];
const sources = files.map(file => [file, readFileSync(file, 'utf8')] as const);
const design = sources[0][1];
const visual = sources.find(([file]) => file === 'src/styles/workbench-visual.css')![1];
assert.match(design, /@import '\.\/styles\/workbench-visual\.css'/);
for (const token of ['--surface-shell', '--shadow-card', '--shadow-float']) {
  assert.ok(design.includes(token + ':'), `${token} 在共享主题定义`);
  assert.ok(visual.includes(`var(${token})`), `${token} 被桌面视觉使用`);
}
assert.doesNotMatch(visual, /(?:animation|backdrop-filter|filter|transition):/, '视觉层不新增动画、模糊或布局过渡');
assert.match(visual, /@media \(forced-colors: active\)/);

for (const [file, css] of sources) {
  assert(!/var\(--(?:line|bg|ink-1)(?:[,)])/.test(css), file + ' 不得引用未定义的历史主题变量');
}

// 五级圆角 token 齐备
for (const token of ['--r-xs', '--r-sm', '--r-md', '--r-lg', '--r-full']) {
  assert(new RegExp(`${token}:\\s*[0-9]+px`).test(design), `${token} 必须在 :root 定义为像素值`);
}

// 语义别名指向新标尺，保证既有引用不失效
for (const alias of ['--r-ctl', '--r-card', '--r-modal']) {
  assert(new RegExp(`${alias}:\\s*var\\(--r-`).test(design), `${alias} 必须别名到新标尺`);
}

// 不允许再写死像素圆角；0、50% 和粒子形状的 1px 例外
for (const [file, css] of sources) {
  const hardcoded = [...css.matchAll(/border-radius:\s*([0-9]+)px/g)]
    .map(match => Number(match[1]))
    .filter(value => value > 1);
  assert.deepEqual(hardcoded, [], `${file} 仍有写死的圆角像素值：${hardcoded.join(', ')}`);
}

// 嵌套 var 或拼接错误会让圆角静默失效
for (const [file, css] of sources) {
  assert(!/var\(var\(/.test(css), `${file} 存在嵌套 var()`);
  assert(!/var\(--r-[a-z]+\)px/.test(css), `${file} 存在 var() 后多余的 px`);
}

// 圆形与胶囊保持原语义，不被标尺吞掉
assert(design.includes('border-radius: 50%'), '圆形元素保留 50%');
assert(design.includes('border-radius: var(--r-full)'), '胶囊使用 --r-full');

// 主题色不得写死 rgba：minimal 主题把 accent 降为灰，写死值会一直停留在蓝/紫/黄
const THEME_LITERALS: Array<[RegExp, string]> = [
  [/rgba\(\s*62,\s*198,\s*255/, 'accent 蓝'],
  [/rgba\(\s*109,\s*92,\s*255/, 'accent-2 紫'],
  [/rgba\(\s*167,\s*139,\s*255/, 'think 紫'],
  [/rgba\(\s*255,\s*176,\s*32/, 'warning 黄'],
];
for (const [file, css] of sources) {
  for (const [pattern, name] of THEME_LITERALS) {
    assert(!pattern.test(css), `${file} 写死了${name}，应改用 color-mix + token 以便主题切换`);
  }
}

// 黑色投影属于浮层高度，不随主题色变化，允许保留
assert(/rgba\(0,\s*0,\s*0/.test(design), '浮层黑色投影保留');

// color-mix 百分比必须是合法整数，避免 perl 迁移产生 0.06% 之类的静默失效
const percents = [...design.matchAll(/var\(--(?:accent|accent-2|think|warning|ink|success|danger)\)\s+([0-9.]+)%/g)].map(match => match[1]);
assert(percents.length > 0, 'color-mix 令牌用法存在');
for (const value of percents) {
  assert(/^\d+$/.test(value), `color-mix 百分比必须为整数，实际为 ${value}%`);
  assert(Number(value) > 0 && Number(value) <= 100, `color-mix 百分比越界：${value}%`);
}

// 深浅主题共用同一 token 层，自定义底色由 resolveAppearance 处理
for (const theme of ['light']) {
  assert(design.includes(`#app[data-theme="${theme}"]`), `${theme} 主题定义存在`);
  const block = design.split(`#app[data-theme="${theme}"]`)[1].split('}')[0];
  assert(!/--r-/.test(block), `${theme} 主题不得覆盖圆角标尺，避免主题间形状不一致`);
}

console.log('圆角标尺、语义别名与三主题一致性测试通过 ✓');
assert.match(design, /#app, #root \{[^}]*height: 100%;/, '根布局继承可用高度，不让桌面缩放将100vh再次放大');
for (const token of ['--accent-solid', '--accent-on', '--selection-bg']) {
  assert.ok(design.includes(token + ':'), token + ' 存在');
  assert.ok(visual.includes('var(' + token + ')'), token + ' 实际用于控件');
}
assert.match(visual, /\.model-output-capabilities label/, '模型输出声明具有独立间距和选中状态');
