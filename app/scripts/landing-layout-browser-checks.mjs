import assert from 'node:assert/strict';
import { settleWorkbench } from './workbench-readability-browser-checks.mjs';

/** 只读取实际渲染的几何数据，不向布局注入占位或覆盖样式。 */
function readLandingGeometry() {
  const rect = node => {
    const r = node.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width,
      centerX: r.left + r.width / 2, centerY: r.top + r.height / 2 };
  };
  const main = document.querySelector('.chat');
  const frame = main.querySelector('.composer--landing');
  const heading = frame.querySelector('.new-conversation-heading');
  const bar = frame.querySelector('.ctrl-bar');
  const buttons = [...bar.querySelectorAll('button')].filter(el => el.getClientRects().length > 0);
  return {
    main: rect(main), frame: rect(frame), heading: rect(heading), viewportHeight: innerHeight,
    mark: rect(heading.querySelector('.new-conversation-mark')), copy: rect(heading.querySelector('div')),
    box: rect(frame.querySelector('.composer-box')), bar: rect(bar),
    suggestions: frame.querySelector('.quick-start-suggestions')
      ? rect(frame.querySelector('.quick-start-suggestions')) : undefined,
    controls: buttons.map(el => ({ label: el.getAttribute('aria-label') || el.textContent, ...rect(el) })),
    wrap: getComputedStyle(bar).flexWrap,
    direction: getComputedStyle(heading).flexDirection,
    pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    mainOverflow: main.scrollWidth > main.clientWidth + 1,
    barOverflow: bar.scrollWidth > bar.clientWidth + 1,
    headerReachable: heading.getBoundingClientRect().top >= main.getBoundingClientRect().top - 1,
  };
}

function assertLandingGeometry(result, zoom) {
  assert.equal(result.pageOverflow, false);
  assert.equal(result.mainOverflow, false);
  assert.equal(result.barOverflow, false);
  assert.equal(result.wrap, 'nowrap');
  assert.equal(result.direction, 'column');
  assert.equal(result.headerReachable, true);
  assert.ok(result.bar.bottom <= result.viewportHeight + 1, '发送按钮应在桌面窗口内可见');
  assert.ok(result.frame.width <= 800 * zoom + 2, '首屏整体宽度不得超过800px');
  for (const name of ['frame', 'heading', 'mark', 'copy', 'box', 'suggestions']) {
    if (!result[name]) { continue; }
    assert.ok(Math.abs(result[name].centerX - result.main.centerX) <= 2, name + '须按剩余工作区居中');
    assert.ok(result[name].left >= result.main.left - 1 && result[name].right <= result.main.right + 1, name);
  }
  const controls = [...result.controls].sort((a, b) => a.left - b.left);
  for (const [index, item] of controls.entries()) {
    assert.ok(item.width >= 20, item.label + '须保留可操作按钮');
    assert.ok(item.left >= result.bar.left - 1 && item.right <= result.bar.right + 1, item.label);
    assert.ok(Math.abs(item.centerY - result.bar.centerY) <= 2, item.label + '须保持同一行');
    if (index) { assert.ok(item.left >= controls[index - 1].right - 1, '工具按钮不可相互遮挡'); }
  }
}

async function waitForLanding(evaluate) {
  await evaluate(`new Promise((resolve,reject)=>{const end=performance.now()+10000;const check=()=>{
    if(document.querySelector('.composer--landing .quick-start-suggestions'))return resolve(true);
    if(performance.now()>end)return reject(Error('首屏未就绪'));requestAnimationFrame(check)};check()})`);
  await settleWorkbench(evaluate);
}

/** 覆盖侧栏收放、短桌面窗口、主题和缩放，原会话与IPC仍为合成夹具。 */
export async function checkLandingLayout({ evaluate, viewport, screenshot }) {
  const before = await evaluate(`(()=>{const s=window.composerNoise.snapshot();return{sessionId:s.sessionId,
    sidebarCollapsed:s.sidebarCollapsed,reviewCollapsed:s.reviewCollapsed,draftRevision:s.draftRevision,
    draftKind:s.draftKind,draftWorkspacePath:s.draftWorkspacePath,workspacePath:s.workspacePath,
    sessions:JSON.stringify(s.sessions)}})()`);
  const measurements = [];
  for (const sidebarCollapsed of [false, true]) {
    await evaluate(`window.composerNoise.dispatch({type:'SET',payload:{sessionId:'',draftKind:'default',
      draftWorkspacePath:'',draftRevision:${before.draftRevision + 1},sidebarCollapsed:${sidebarCollapsed},
      reviewCollapsed:${!viewport.review}}})`);
    await waitForLanding(evaluate);
    const result = await evaluate('(' + readLandingGeometry.toString() + ')()');
    assertLandingGeometry(result, viewport.zoom);
    measurements.push({ sidebarCollapsed, ...result });
    await screenshot(viewport.name + (sidebarCollapsed ? '-sidebar-hidden' : '-sidebar-visible'));
  }
  await evaluate(`document.querySelector('.quick-start-suggestions button').click()`);
  await settleWorkbench(evaluate);
  assert.ok(await evaluate(`document.querySelector('#chatInput').value.trim().length>0`));
  assert.equal(await evaluate(`JSON.stringify(window.composerNoise.snapshot().sessions)`), before.sessions);
  assert.equal(await evaluate(`window.composerNoise.snapshot().sessionId`), '');
  const filled = await evaluate('(' + readLandingGeometry.toString() + ')()');
  assertLandingGeometry(filled, viewport.zoom);
  await screenshot(viewport.name + '-filled-prompt');
  await evaluate(`window.composerNoise.dispatch({type:'SET',payload:${JSON.stringify({ ...before, sessions: undefined })}})`);
  await settleWorkbench(evaluate);
  assert.equal(await evaluate(`document.querySelectorAll('.composer--landing').length`), 0);
  assert.equal(await evaluate(`JSON.stringify(window.composerNoise.snapshot().sessions)`), before.sessions);
  assert.ok(await evaluate(`Boolean(document.querySelector('.chat-message-list')&&document.querySelector('.send-btn'))`));
  return { measurements, filled, promptPreserved: true, noAutomaticSend: true, historyRestored: true };
}
