import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_COMPANION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'companion-animation-20261110', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实精灵组件与SVG；任务状态/原生事件合成，不调用模型或操作项目文件', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { console.log('CHECK ' + name); await run(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, cacheDir: path.join(output, 'vite-cache'), configFile: false, envDir: false, publicDir: false, plugins: [react()], appType: 'custom',
    optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/companion-animation.browser.tsx')], include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', '@tauri-apps/api/core', '@tauri-apps/api/event'] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/companion-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/companion-preview', '<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/companion-animation.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  console.log('READY ' + origin);
  browser = await chromium.launch({ executablePath: environment.browser, headless: true, timeout: 30000 });
  report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    window.isTauri = true;
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__petMessages = []; window.__petActions = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'plugin:event|emit_to') {
        window.__petMessages.push(args.payload);
        for (const item of window.__interactionBackend.handlers.values()) if (item.event === args.event) item.callback({ event: args.event, id: 1, payload: args.payload });
        return null;
      }
      if (command === 'desktop_companion_action') { window.__petActions.push(args); return null; }
      return original(command, args);
    };
  });
  page = await context.newPage();
  console.log('BROWSER ' + report.browser);
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/companion-preview');

  const lab = page.locator('#animation-lab');
  const sprite = page.locator('#sprite-lab svg');
  const choose = async (phase, reaction = 'none', movement = 'none') => {
    await page.getByLabel('实验互动').selectOption('none');
    await page.getByLabel('实验阶段').selectOption(phase);
    await page.getByLabel('实验移动').selectOption(movement);
    if (reaction !== 'none') await page.getByLabel('实验互动').selectOption(reaction);
    await page.waitForFunction(() => document.querySelector('#sprite-lab svg').dataset.choreography === 'active');
    await page.waitForFunction(() => document.querySelector('#sprite-lab svg').dataset.blending !== 'true');
  };
  await check('七组肢体144采样且思考/工作/走跑动作有实质差异', async () => {
    const observed = {};
    for (const [phase, movement] of [['thinking', 'none'], ['coding', 'none'], ['reading', 'none'], ['verifying', 'none'], ['idle', 'walk'], ['idle', 'run'], ['idle', 'run-in-place'], ['idle', 'jump'], ['idle', 'stretch']]) {
      await choose(phase, 'none', movement);
      observed[phase + movement] = await sprite.evaluate(svg => {
        const limbs = ['body', 'shell', 'hand-left', 'hand-right', 'foot-left', 'foot-right', 'shadow'];
        return Object.fromEntries(limbs.map(limb => {
          const part = svg.querySelector('.ghost-' + limb);
          const animation = part.getAnimations().find(item => item.effect.getKeyframes().length === 144);
          if (!animation) throw new Error('缺少144采样:' + limb);
          animation.pause(); animation.currentTime = animation.effect.getTiming().duration * .25;
          return [limb, { frames: animation.effect.getKeyframes().length, transform: getComputedStyle(part).transform }];
        }));
      });
    }
    assert.notDeepEqual(observed.thinkingnone['hand-right'], observed.codingnone['hand-right']);
    assert.notDeepEqual(observed.idlerun['foot-left'], observed.thinkingnone['foot-left']);
    report.sampledMotion = observed;
  });
  await check('动作切换从当前姿态混合，接入同步前进的循环且重复切换无动画积累', async () => {
    await choose('idle', 'none', 'walk');
    const previous = await sprite.evaluate(svg => {
      for (const animation of svg.getAnimations({ subtree: true })) {
        if (animation.effect.getKeyframes().length === 144) { animation.pause(); animation.currentTime = 497; }
      }
      window.__gaitTransition = undefined;
      const observer = new MutationObserver(() => {
        if (svg.dataset.blending !== 'true') return;
        window.__gaitTransition = Object.fromEntries(['body', 'hand-left', 'foot-left'].map(limb => {
          const animations = svg.querySelector('.ghost-' + limb).getAnimations();
          const entry = animations.find(animation => animation.effect.getKeyframes().length === 25);
          const loop = animations.find(animation => animation.effect.getKeyframes().length === 144);
          if (!entry || !loop) throw new Error('缺少当前姿态混合');
          return [limb, { first: [...new DOMMatrixReadOnly(entry.effect.getKeyframes()[0].transform).toFloat64Array()],
            startDifference: Math.abs(entry.startTime - loop.startTime) }];
        }));
        observer.disconnect();
      });
      observer.observe(svg, { attributes: true, attributeFilter: ['data-blending'] });
      return Object.fromEntries(['body', 'hand-left', 'foot-left'].map(limb => [limb,
        [...new DOMMatrixReadOnly(getComputedStyle(svg.querySelector('.ghost-' + limb)).transform).toFloat64Array()]]));
    });
    await page.getByLabel('实验移动').selectOption('run-in-place');
    await page.waitForFunction(() => window.__gaitTransition !== undefined);
    const transition = await page.evaluate(() => window.__gaitTransition);
    for (const [limb, value] of Object.entries(transition)) {
      value.first.forEach((coordinate, index) => assert(Math.abs(coordinate - previous[limb][index]) < .02));
      assert.equal(value.startDifference, 0);
    }
    for (let index = 0; index < 12; index++) await page.getByLabel('实验移动').selectOption(index % 2 ? 'stretch' : 'jump');
    await page.waitForFunction(() => document.querySelector('#sprite-lab svg').dataset.blending !== 'true');
    const remaining = await sprite.evaluate(svg => svg.getAnimations({ subtree: true }).map(animation => animation.effect.getKeyframes().length));
    assert.equal(remaining.filter(length => length === 144).length, 7);
    assert.equal(remaining.filter(length => length === 25).length, 0);
    report.livePoseTransition = transition;
  });
  await check('高兴连跳有限播放，隐藏和切换动画不重新庆祝，警告不自动庆祝', async () => {
    await choose('done', 'celebrate');
    const timings = await sprite.evaluate(svg => [...svg.querySelectorAll('.ghost-body, .ghost-hand, .ghost-foot')].map(part => {
      const animation = part.getAnimations().find(item => item.effect.getKeyframes().length === 144);
      const timing = animation.effect.getTiming(); animation.finish(); return timing.iterations;
    }));
    assert(timings.every(value => value === 1));
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => document.querySelector('#sprite-lab svg').dataset.choreography === 'paused');
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    assert.equal(await sprite.getAttribute('data-choreography'), 'paused');
    await page.getByRole('button', { name: '切换动画', exact: true }).click();
    await page.getByRole('button', { name: '切换动画', exact: true }).click();
    assert.equal(await sprite.getAttribute('data-choreography'), 'paused');
    await choose('attention');
    assert.equal(await sprite.getAttribute('data-reaction'), 'none');
    assert.equal(await sprite.evaluate(svg => svg.querySelector('.ghost-body').getAnimations()[0].effect.getTiming().iterations), Infinity);
  });
  await check('真实活动插值限于可用舞台，靠近/聚焦暂停，旋转与摸头不互抢', async () => {
    await choose('idle');
    await page.mouse.move(1040, 20); await page.getByLabel('实验阶段').focus();
    await page.waitForFunction(() => document.querySelector('#animation-lab svg').dataset.locomotion === 'walk', null, { timeout: 10000 });
    const before = await lab.locator('.companion-wanderer').evaluate(element => getComputedStyle(element).transform);
    await page.waitForTimeout(300);
    const after = await lab.locator('.companion-wanderer').evaluate(element => ({ transform: getComputedStyle(element).transform, x: element.getBoundingClientRect().x, right: element.getBoundingClientRect().right, parent: element.parentElement.getBoundingClientRect().toJSON() }));
    assert.notEqual(before, after.transform);
    assert(after.x >= after.parent.x && after.right <= after.parent.right);
    await lab.locator('.companion-wanderer').evaluate(element => element.getAnimations()[0].finish());
    await page.waitForFunction(() => document.querySelector('#animation-lab svg').dataset.locomotion === 'run', null, { timeout: 10000 });
    await lab.evaluate(element => { element.style.width = '160px'; });
    await page.waitForFunction(() => document.querySelector('#animation-lab svg').dataset.locomotion === 'none');
    assert.equal(await lab.locator('.companion-wanderer').evaluate(element => element.getAnimations().length), 0);
    await lab.evaluate(element => { element.style.width = '300px'; });
    const body = lab.locator('.companion-character');
    await body.hover();
    await page.waitForFunction(() => document.querySelector('#animation-lab svg').dataset.locomotion === 'none');
    assert.equal(await lab.locator('.companion-wanderer').evaluate(element => element.getAnimations().length), 0);
    await body.click(); assert.equal(await page.locator('#pats').innerText(), '1');
    const box = await body.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 24); await page.mouse.up();
    assert.equal(await page.locator('#pats').innerText(), '1');
    assert(Number(await body.getAttribute('data-view-yaw')) > 5);
    await body.press('Home');
    await page.waitForFunction(() => document.querySelector('#animation-lab .companion-character').dataset.viewYaw === '-7');
    assert.equal(await body.getAttribute('data-view-yaw'), '-7');
  });
  await check('关闭动画/减少动态效果/隐藏均取消连续动画与活动', async () => {
    await page.getByRole('button', { name: '切换动画', exact: true }).click();
    assert.equal(await sprite.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    assert.equal(await lab.locator('.companion-wanderer').evaluate(element => element.getAnimations().length), 0);
    await page.getByRole('button', { name: '切换动画', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.querySelector('#sprite-lab svg').dataset.choreography === 'paused');
    assert.equal(await sprite.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => document.querySelector('#sprite-lab svg').dataset.choreography === 'active');
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
    assert.equal(await sprite.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    await choose('coding');
  });
  await check('自主活动包含原地跑跳与伸展，窄舞台不位移仍可运动', async () => {
    await choose('coding'); await choose('idle');
    await page.mouse.move(1040, 20); await page.getByLabel('实验阶段').focus();
    for (const movement of ['walk', 'run', 'run-in-place', 'jump', 'stretch']) {
      await page.waitForFunction(value => document.querySelector('#animation-lab svg').dataset.locomotion === value, movement, { timeout: 10000 });
      if (['run-in-place', 'jump', 'stretch'].includes(movement)) {
        const position = await lab.locator('.companion-wanderer').evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41);
        await page.waitForTimeout(120);
        const next = await lab.locator('.companion-wanderer').evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41);
        assert(Math.abs(next - position) < .01);
      }
      await lab.locator('.companion-wanderer').evaluate(element => element.getAnimations()[0].finish());
    }
    await choose('coding'); await lab.evaluate(element => { element.style.width = '160px'; }); await choose('idle');
    await page.waitForFunction(() => document.querySelector('#animation-lab svg').dataset.locomotion === 'run-in-place', null, { timeout: 10000 });
    assert.equal(await lab.locator('.companion-wanderer').evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41), 0);
    await choose('coding'); await lab.evaluate(element => { element.style.width = '300px'; });
  });
  await check('工作台活动偏好可关闭并保存在本机，菜单不被跑动干扰', async () => {
    const companion = page.locator('.coding-companion');
    await companion.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
    await companion.locator('.companion-character').click();
    const toggle = companion.getByRole('button', { name: '关闭精灵自由活动', exact: true });
    await toggle.click();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('codeghost.companion.v1')).roaming), false);
    assert.equal(await companion.getByRole('button', { name: '开启精灵自由活动', exact: true }).getAttribute('aria-pressed'), 'false');
    assert.equal(await companion.locator('.companion-wanderer').evaluate(element => element.getAnimations().length), 0);
    await companion.getByRole('button', { name: '开启精灵自由活动', exact: true }).click();
    await companion.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
  });
  await check('桌面活动默认关闭，显式开启后靠近/菜单/减少动态效果暂停，原生拖动保留', async () => {
    const startCount = await page.evaluate(() => window.__petActions.filter(item => item.action === 'roam-start').length);
    await page.getByRole('button', { name: '切换桌面', exact: true }).click();
    const desktop = page.locator('.desktop-pet');
    await desktop.waitFor();
    await desktop.locator('.desktop-pet-body').click();
    await desktop.getByText('小幽收到摸摸头啦。', { exact: true }).waitFor();
    await desktop.locator('.desktop-pet-body').click({ button: 'right' });
    await desktop.locator('.desktop-pet-body').press('Escape');
    await page.evaluate(() => {
      for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'companion:state') item.callback({ event: item.event, id: 1, payload: { name: '桌面搭档', phase: 'idle', motion: true, theme: 'dark', reaction: 'none' } });
    });
    assert.equal(await page.evaluate(() => window.__petActions.filter(item => item.action === 'roam-start').length), startCount);
    await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
    const toggle = desktop.getByRole('button', { name: '桌面精灵自由活动', exact: true });
    const menuBounds = await desktop.locator('.desktop-pet-menu').boundingBox();
    const bodyBounds = await desktop.locator('.desktop-pet-body').boundingBox();
    assert(menuBounds.y > bodyBounds.y + bodyBounds.height / 2, '菜单不遮挡精灵拖动中心');
    assert.equal(await desktop.locator('.desktop-pet-menu-toggle').evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    }), true, '菜单打开时关闭按钮仍可点击');
    await desktop.screenshot({ path: path.join(output, 'desktop-menu.png') });
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await toggle.click(); await page.mouse.move(1040, 20); await page.getByLabel('实验阶段').focus();
    await page.waitForFunction(count => window.__petActions.filter(item => item.action === 'roam-start').length > count, startCount);
    assert.equal(await desktop.locator('svg').getAttribute('data-locomotion'), 'walk');
    for (const pose of ['climb', 'cling', 'perch']) {
      await page.evaluate(value => { for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'companion:locomotion') item.callback({ event: item.event, id: 1, payload: value }); }, pose);
      await page.waitForFunction(value => document.querySelector('.desktop-pet svg').dataset.locomotion === value, pose);
    }
    await page.evaluate(() => { for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'companion:locomotion') item.callback({ event: item.event, id: 1, payload: 'invalid' }); });
    assert.equal(await desktop.locator('svg').getAttribute('data-locomotion'), 'perch');
    await desktop.locator('.desktop-pet-body').hover();
    await page.waitForFunction(() => document.querySelector('.desktop-pet svg').dataset.locomotion === 'none');
    assert.equal(await page.evaluate(() => window.__petActions.at(-1).action), 'roam-stop');
    for (const [label, movement] of [['原地奔跑', 'run-in-place'], ['蓄力跳跃', 'jump'], ['伸展放松', 'stretch']]) {
      await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
      await desktop.getByRole('button', { name: label, exact: true }).click();
      await page.waitForFunction(value => document.querySelector('.desktop-pet svg').dataset.locomotion === value, movement);
      await desktop.locator('.desktop-pet-body').hover();
      await page.waitForFunction(() => document.querySelector('.desktop-pet svg').dataset.locomotion === 'none', null, { timeout: 5000 });
    }
    await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
    await desktop.getByRole('button', { name: '蓄力跳跃', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.querySelector('.desktop-pet svg').dataset.locomotion === 'none');
    await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
    assert.equal(await desktop.getByRole('button', { name: '原地奔跑', exact: true }).isDisabled(), true);
    await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const body = desktop.locator('.desktop-pet-body'), box = await body.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 15, box.y + box.height / 2 + 8); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__petActions.filter(item => item.action === 'drag').length), 1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await desktop.locator('svg').evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => { for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'companion:roam-stopped') item.callback({ event: item.event, id: 1, payload: null }); });
    await desktop.getByRole('button', { name: '桌面精灵菜单', exact: true }).click();
    assert.equal(await desktop.getByRole('button', { name: '桌面精灵自由活动', exact: true }).getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, args) => command === 'desktop_companion_action' && args.action === 'roam-start' ? Promise.reject(new Error('合成原生活动失败')) : original(command, args);
    });
    await desktop.getByRole('button', { name: '桌面精灵自由活动', exact: true }).click();
    await page.mouse.move(1040, 20); await page.getByLabel('实验阶段').focus();
    await desktop.getByText('自由活动暂不可用，可继续手动拖动。', { exact: true }).waitFor();
    await page.getByRole('button', { name: '切换桌面', exact: true }).click();
  });
  await check('现有动作预览可选原地奔跑、蓄力跳跃与伸展，真实任务仍优先', async () => {
    const panel = page.locator('.coding-companion');
    await panel.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
    await panel.getByRole('button', { name: '预览精灵动作', exact: true }).click();
    for (const [label, movement] of [['连贯行走', 'walk'], ['轻快奔跑', 'run'], ['原地奔跑', 'run-in-place'], ['蓄力跳跃', 'jump'], ['伸展放松', 'stretch']]) {
      await panel.getByRole('combobox', { name: '选择精灵预览动作' }).click();
      await page.getByRole('option', { name: label, exact: true }).click();
      await page.waitForFunction(value => document.querySelector('.coding-companion svg.codeghost-sprite').dataset.locomotion === value, movement);
      assert.equal(await panel.locator('.companion-wanderer').evaluate(element => element.getAnimations().length), 0);
    }
    await page.evaluate(() => window.companionGaitFixture.begin());
    await page.waitForFunction(() => document.querySelector('.coding-companion svg.codeghost-sprite').dataset.phase === 'coding');
    assert.equal(await panel.locator('.companion-character svg').getAttribute('data-locomotion'), 'none');
    assert.equal(await panel.getByRole('button', { name: '预览精灵动作', exact: true }).isDisabled(), true);
    await page.evaluate(() => window.companionGaitFixture.finish());
    await panel.getByRole('button', { name: '精灵操作菜单', exact: true }).click();
  });
  await check('原生监听/停止失败与非原生预览均安全降级；缺少动画API保留静态角色', async () => {
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__animationInvoke = original;
      window.__TAURI_INTERNALS__.invoke = (command, args) => (command === 'plugin:event|listen' && ['companion:roam-stopped', 'companion:locomotion'].includes(args.event)) || (command === 'desktop_companion_action' && args.action === 'roam-stop') ? Promise.reject(new Error('合成取消/监听失败')) : original(command, args);
    });
    await page.getByRole('button', { name: '切换桌面', exact: true }).click();
    await page.locator('.desktop-pet').waitFor();
    await page.getByRole('button', { name: '切换桌面', exact: true }).click();
    await page.evaluate(() => { window.isTauri = false; });
    await page.getByRole('button', { name: '切换桌面', exact: true }).click();
    await page.locator('.desktop-pet').waitFor();
    await page.getByRole('button', { name: '切换桌面', exact: true }).click();
    await page.evaluate(() => { window.isTauri = true; window.__TAURI_INTERNALS__.invoke = window.__animationInvoke; window.__savedAnimate = Element.prototype.animate; Element.prototype.animate = undefined; });
    await page.getByRole('button', { name: '切换挂载', exact: true }).click();
    await page.getByRole('button', { name: '切换挂载', exact: true }).click();
    assert.equal(await lab.locator('svg').getAttribute('data-choreography'), null);
    await page.evaluate(() => { Element.prototype.animate = window.__savedAnimate; });
    await page.getByRole('button', { name: '切换挂载', exact: true }).click();
    await page.getByRole('button', { name: '切换挂载', exact: true }).click();
  });
  await check('插值不逐帧写DOM，卸载取消动画和活动', async () => {
    await choose('coding');
    const mutations = await sprite.evaluate(async svg => {
      let count = 0; const observer = new MutationObserver(records => { count += records.length; });
      observer.observe(svg, { subtree: true, attributes: true, childList: true });
      await new Promise(resolve => setTimeout(resolve, 400)); observer.disconnect(); return count;
    });
    assert.equal(mutations, 0); report.domWritesDuring400ms = mutations;
    await lab.locator('svg').evaluate(svg => { window.__oldAnimations = svg.getAnimations({ subtree: true }); });
    await page.getByRole('button', { name: '切换挂载', exact: true }).click();
    assert.equal(await lab.locator('svg').count(), 0);
    assert.equal(await page.evaluate(() => window.__oldAnimations.filter(animation => animation.playState !== 'idle').length), 0);
    await page.getByRole('button', { name: '切换挂载', exact: true }).click();
  });
  await check('三角色思考/工作/高兴/奔跑连续姿态联图与桌面布局', async () => {
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.querySelector('#app').dataset.theme = theme; }, theme);
      for (const [label, phase, reaction, movement] of [['thinking', 'thinking', 'none', 'none'], ['coding', 'coding', 'none', 'none'], ['happy', 'done', 'celebrate', 'none'], ['walk', 'idle', 'none', 'walk'], ['run', 'idle', 'none', 'run'], ['run-in-place', 'idle', 'none', 'run-in-place'], ['jump', 'idle', 'none', 'jump'], ['stretch', 'idle', 'none', 'stretch']]) {
        await choose(phase, reaction, movement);
        await page.locator('#animation-sheet').evaluate(sheet => {
          [...sheet.querySelectorAll('svg')].forEach((svg, index) => {
            for (const animation of svg.getAnimations({ subtree: true })) {
              animation.pause(); animation.currentTime = Number(animation.effect.getTiming().duration) * (index % 6) / 6;
            }
          });
        });
        await page.locator('#animation-sheet').screenshot({ path: path.join(output, 'motion-' + theme + '-' + label + '.png') });
      }
    }
    await page.setViewportSize({ width: 1100, height: 960 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(output, 'desktop-1100.png'), fullPage: true });
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await page.screenshot({ path: path.join(output, 'failed.png'), fullPage: true }); throw error; }
finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }, null, 2));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
}
