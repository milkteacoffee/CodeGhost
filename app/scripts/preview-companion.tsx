import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CodeGhostSprite } from '../src/components/CodeGhostSprite';
import { COMPANION_PREVIEW_PHASES, COMPANION_STATES } from '../src/data/companion';
import type { ActivityPhase } from '../src/api/agentActivity';

// 离线预览直接复用生产组件，避免维护第二套插画。
const directory = new URL('../../.dgb-local/companion-design/', import.meta.url);
mkdirSync(directory, { recursive: true });
const css = readFileSync(new URL('../src/components/codeghost-sprite.css', import.meta.url), 'utf8');
const sprite = (phase: ActivityPhase, prefix: string) => renderToStaticMarkup(createElement(CodeGhostSprite, { phase }), { identifierPrefix: prefix });
const states = JSON.stringify(COMPANION_STATES);
const statesHtml = COMPANION_PREVIEW_PHASES.map(phase => `<button type="button" data-action="phase" data-value="${phase}" aria-pressed="${phase === 'coding'}">${COMPANION_STATES[phase].label}</button>`).join('');
const cards = ([['thinking', '01', '把线索连起来', '托腮 · 侧倾 · 信号灯'], ['coding', '02', '把想法写出来', '悬浮终端 · 双手敲击'], ['done', '03', '这一轮，收工', '弯弯眼 · 挥手 · 完成标记']] as const).map(([phase, number, title, detail]) => `<article class="pose"><div class="pose-top"><span>${number}</span><span>${COMPANION_STATES[phase].label}</span></div>${sprite(phase, phase)}<h3>${title}</h3><p>${detail}</p></article>`).join('');
const html = `<!doctype html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>CodeGhost · 代码幽灵动态预览</title><style>
${css}
* { box-sizing: border-box; }
html { --bg:#0d1117; --surface:#131a23; --ink:#eff5fc; --secondary:#a0afc0; --line:#293340; --accent:#84e7ff; --chip:#1d2835; background:var(--bg); color:var(--ink); font-family:Inter,'Segoe UI','Microsoft YaHei UI',sans-serif; }
html[data-theme="light"] { --bg:#f0f3f7; --surface:#fafcfe; --ink:#172838; --secondary:#556777; --line:#ced8e1; --accent:#08738e; --chip:#e2edf3; color-scheme:light; }
body { margin:0; }
button { font:inherit; cursor:pointer; }
button:focus-visible { outline:2px solid var(--accent); outline-offset:4px; }
.page { max-width:1120px; margin:auto; padding:32px 32px 24px; }
header { display:flex; align-items:center; justify-content:space-between; gap:16px; padding-bottom:24px; border-bottom:1px solid var(--line); }
.brand { display:flex; align-items:center; gap:12px; }
.brand-mark { font:700 20px 'Cascadia Code',Consolas,monospace; color:var(--accent); }
.brand b { font-size:18px; letter-spacing:-.6px; }
.edition { display:block; font-size:11px; margin-top:4px; color:var(--secondary); letter-spacing:1px; }
.tools { display:flex; gap:8px; }
.tools button { border:1px solid var(--line); border-radius:8px; color:var(--secondary); background:transparent; padding:8px 12px; font-size:12px; }
.hero { display:grid; grid-template-columns:1.25fr 1fr; align-items:center; gap:36px; min-height:478px; padding:26px 0; }
.stage { position:relative; display:grid; place-items:center; min-width:0; align-self:stretch; }
.stage::after { content:''; position:absolute; width:1px; height:24px; background:var(--line); bottom:17px; }
.hero-pet { border:0; background:none; padding:0; width:100%; color:inherit; border-radius:48%; }
.hero-pet svg { display:block; width:100%; height:354px; margin:auto; }
.eyebrow { display:flex; align-items:center; gap:9px; font:11px 'Cascadia Code',Consolas,monospace; letter-spacing:2px; color:var(--accent); }
.eyebrow::before { content:''; width:6px; height:6px; background:var(--accent); border-radius:50%; }
h1 { margin:20px 0 17px; font-size:36px; line-height:1.45; font-weight:600; letter-spacing:1px; }
.intro { margin:0; max-width:310px; font-size:13px; color:var(--secondary); line-height:1.9; }
.state-line { margin:24px 0 16px; min-height:44px; border-left:2px solid var(--accent); padding-left:14px; }
.state-line b { display:block; font-size:12px; color:var(--accent); font-weight:500; }
.state-line span { display:block; margin-top:6px; font-size:13px; color:var(--ink); }
.states { display:flex; flex-wrap:wrap; gap:7px; max-width:340px; }
.states button { padding:7px 10px; border:1px solid var(--line); background:transparent; color:var(--secondary); border-radius:6px; font-size:11px; }
.states button[aria-pressed="true"] { border-color:var(--accent); color:var(--accent); background:var(--chip); }
.section-label { display:flex; justify-content:space-between; gap:16px; padding:0 0 16px; border-bottom:1px solid var(--line); color:var(--secondary); font-size:11px; letter-spacing:1px; }
.poses { display:grid; grid-template-columns:repeat(3,1fr); gap:14px; margin-top:18px; }
.pose { border:1px solid var(--line); border-radius:14px; padding:17px 20px 20px; background:var(--surface); }
.pose-top { display:flex; justify-content:space-between; color:var(--secondary); font-size:10px; }
.pose-top span:first-child { font-family:Consolas,monospace; opacity:.7; }
.pose svg { display:block; height:208px; width:100%; margin:4px auto 0; }
.pose h3 { font-size:13px; font-weight:500; margin:0 0 7px; }
.pose p { font-size:11px; color:var(--secondary); margin:0; }
.scale-proof { margin-top:18px; padding:12px 20px; border:1px solid var(--line); border-radius:12px; display:flex; align-items:center; justify-content:space-between; gap:15px; }
.scale-proof b { font-size:12px; font-weight:500; }
.scale-proof p { font-size:11px; line-height:1.8; color:var(--secondary); margin:6px 0 0; }
.scale-sample { display:flex; align-items:center; gap:12px; }
.scale-sample > div { width:105px; padding:2px; border-radius:8px; text-align:center; }
.scale-sample svg { width:100%; height:96px; display:block; }
.scale-sample span { font-size:9px; }
.sample-dark { background:#121820; color:#a2b4c5; }
.sample-light { background:#edf2f8; color:#506174; }
footer { display:flex; justify-content:space-between; gap:14px; margin-top:20px; font-size:10px; color:var(--secondary); line-height:1.8; }
@media(max-width:720px) { .page { padding:18px; }
.hero { grid-template-columns:1fr; gap:0; padding-top:0; }
.stage { height:310px; }
.hero-pet svg { height:295px; }
.stage::after { display:none; }
.hero-copy { padding:0 8px 26px; }
h1 { font-size:28px; }
.poses { grid-template-columns:1fr; }
.pose svg { height:230px; }
.scale-proof { flex-wrap:wrap; }
.edition { letter-spacing:0; }
.tools button { padding:7px; }
footer { flex-wrap:wrap; }
}
</style>
</head>
<body>
<main class="page">
<header>
<div class="brand">
<span class="brand-mark">&lt;/&gt;</span>
<div>
<b>CodeGhost</b>
<span class="edition">代码幽灵 · 形象预览</span>
</div>
</div>
<div class="tools">
<button type="button" id="theme" aria-label="切换浅色背景">浅色背景</button>
<button type="button" id="motion" aria-pressed="true">暂停动画</button>
</div>
</header>
<section class="hero">
<div class="stage">
<button class="hero-pet" id="pet" type="button" aria-label="和代码幽灵打个招呼，换一句话">${sprite('coding', 'hero')}</button>
</div>
<div class="hero-copy">
<div class="eyebrow">YOUR CODING COMPANION</div>
<h1>住在代码里的<br>小幽灵。</h1>
<p class="intro">冰白外壳，深色电子面罩。<br>把 &lt;/&gt; 化作表情，用悬浮短足与<br>一点青色微光，陪你把想法变成代码。</p>
<div class="state-line" role="status" aria-live="polite">
<b id="state">编码中</b>
<span id="caption">${COMPANION_STATES.coding.lines[0]}</span>
</div>
<div class="states" role="group" aria-label="选择预览动作">${statesHtml}</div>
</div>
</section>
<div class="section-label">
<span>同一个幽灵，不同的工作状态</span>
<span>点击上方角色 · 换一句话</span>
</div>
<section class="poses" aria-label="主要动作">${cards}</section>
<section class="scale-proof">
<div>
<b>缩小之后，也认得出我。</b>
<p>96 px 高度 · 深浅背景检查<br>角色没有方块底板，轮廓保持透明。</p>
</div>
<div class="scale-sample">
<div class="sample-dark">${sprite('idle', 'small-dark')}<span>深色背景</span>
</div>
<div class="sample-light">${sprite('idle', 'small-light')}<span>浅色背景</span>
</div>
</div>
</section>
<footer>
<span>离线设计预览 · 不调用模型 · 不修改文件</span>
<span>与应用使用同一 SVG 组件和动作样式</span>
</footer>
</main><script>
const states = ${states};
let phase = 'coding', line = 0, motion = true;
const root = document.documentElement;
const art = document.querySelector('#pet svg');
function syncMotion() {
  document.querySelectorAll('.codeghost-sprite').forEach(svg => {
    svg.dataset.motion = motion && !document.hidden ? 'on' : 'off';
  });
}
function renderLine() {
  document.getElementById('state').textContent = states[phase].label;
  document.getElementById('caption').textContent = states[phase].lines[line % states[phase].lines.length];
}
document.querySelectorAll('[data-action="phase"]').forEach(button => {
  button.addEventListener('click', () => {
    phase = button.dataset.value;
    line = 0;
    art.dataset.phase = phase;
    document.querySelectorAll('[data-action="phase"]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    renderLine();
  });
});
document.getElementById('pet').addEventListener('click', () => { line++; renderLine(); });
document.getElementById('theme').addEventListener('click', event => {
  const dark = root.dataset.theme === 'light';
  root.dataset.theme = dark ? 'dark' : 'light';
  event.currentTarget.textContent = dark ? '浅色背景' : '深色背景';
  event.currentTarget.setAttribute('aria-label', dark ? '切换浅色背景' : '切换深色背景');
});
document.getElementById('motion').addEventListener('click', event => {
  motion = !motion;
  event.currentTarget.textContent = motion ? '暂停动画' : '播放动画';
  event.currentTarget.setAttribute('aria-pressed', String(motion));
  syncMotion();
});
document.addEventListener('visibilitychange', syncMotion);
syncMotion();
</script></body></html>`;
const target = new URL('CodeGhost-精灵预览.html', directory);
writeFileSync(target, html, 'utf8');
console.log(`离线预览已生成：${fileURLToPath(target)}`);
