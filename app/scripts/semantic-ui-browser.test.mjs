import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserTestEnvironment } from './browser-test-environment.mjs';

const { appRoot: APP, repositoryRoot: REPO, node: NODE, moduleUrl: PLAYWRIGHT, browser: CHROME,
  versionHistory: VERSION_HISTORY } =
  browserTestEnvironment(import.meta.url);
const PARENT = path.join(REPO, '.dgb-local');
const OUTPUT = path.join(PARENT, 'codeghost-ui-semantics');
const scriptPath = fileURLToPath(import.meta.url);
const fixturePath = `${APP}/src/__tests__/semantic-ui.browser.tsx`;
const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
const runDir = `${OUTPUT}/${runId}`;
const sha = value => createHash('sha256').update(value).digest('hex');
const normalize = value => value.replaceAll('\\', '/');
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', windowsHide: true });
const report = {
  schemaVersion: 1, runId, startedAt: new Date().toISOString(), status: 'running',
    scope: '真实 React 组件、真实 CSS、StrictMode；Java 预览仅允许读取合成 fixture 响应，不连接 Tauri 或真实工作区',
  environment: { appRoot: APP, activeNode: NODE, actualNode: normalize(process.execPath), nodeVersion: process.version, playwrightEntry: PLAYWRIGHT, chrome: CHROME },
  fixtureData: { artifacts: '本地合成 image/audio/video 元数据，未读取素材文件，未请求生成端点', imageRoute: '成功图片为路由注入的本地 PNG 字节；失败为本地 HTTP 503；所有其它外部地址均阻断' },
  assertions: [], screenshots: [], pageErrors: [], dialogs: [], consoleErrors: [], externalRequests: [], localRequestFailures: [],
  cleanup: {}, limitations: ['未验证真实 Provider、系统凭据库或 Tauri IPC 的业务正确性', 'Java 预览只使用本地合成 read_file 响应；未读取或验证真实工作区文件', '未连接探测或保存配置'],
  fixturePreviewReads: [],
};
let server;
let browser;
let context;
let page;
let origin;
let before;
let binding;
let sourceManifest;
let caseContext = {};
const productFiles = [
  'src/components/ResponseMarkdown.tsx', 'src/components/response-markdown.css',
  'src/components/TaskArtifacts.tsx', 'src/components/FunctionHelp.tsx', 'src/components/Tooltip.tsx',
  'src/components/GenerationSettings.tsx', 'src/components/generation-settings.css', 'src/design.css',
];

async function treeHashes(dir, base = dir) {
  const result = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(result, await treeHashes(full, base));
    else if (entry.isFile()) result[normalize(path.relative(APP, full))] = sha(await readFile(full));
  }
  return result;
}
async function gitDiffHash() {
  const hash = createHash('sha256');
  const child = spawn('git', ['-C', REPO, 'diff', '--binary', 'HEAD'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stdout.on('data', chunk => hash.update(chunk));
  child.stderr.on('data', chunk => { stderr += chunk.toString().slice(0, 2000); });
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`git diff 退出码 ${code}: ${stderr}`)));
  });
  return hash.digest('hex');
}
async function snapshot() {
  const files = { ...await treeHashes(`${APP}/src`), ...await treeHashes(`${APP}/scripts`) };
  for (const name of (await readdir(APP)).filter(name => /^(package.*\.json|tsconfig.*\.json|vite\.config\..*)$/.test(name))) {
    files[name] = sha(await readFile(`${APP}/${name}`));
  }
  files['generated/version-history'] = sha(await readFile(VERSION_HISTORY));
  return { files, head: git('rev-parse', 'HEAD').trim(), status: git('status', '--porcelain=v1', '--untracked-files=all'), trackedDiffSha256: await gitDiffHash() };
}
async function flush() {
  report.updatedAt = new Date().toISOString();
  await writeFile(`${runDir}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
}
async function screenshot(name) {
  const file = `${runDir}/${name}.png`;
  await page.screenshot({ path: file, animations: 'disabled' });
  const evidence = { path: file, sha256: sha(await readFile(file)), ...caseContext };
  report.screenshots.push(evidence);
  return evidence;
}
async function check(id, expected, fn) {
  const started = Date.now();
  const entry = { id, expected, ...caseContext, ...binding, status: 'running' };
  report.assertions.push(entry);
  try {
    const result = await fn(value => { entry.observed = value; });
    if (result !== undefined) entry.observed = result;
    entry.status = 'passed';
  } catch (error) {
    entry.status = 'failed';
    entry.error = { name: error.name, message: error.message, stack: error.stack };
    if (error.actual !== undefined) entry.error.actual = error.actual;
    if (error.expected !== undefined) entry.error.expected = error.expected;
    if (page && !page.isClosed()) {
      try { entry.failureScreenshot = await screenshot(`failure-${report.assertions.length}-${id.replaceAll(/[^a-z0-9-]/gi, '_')}`); } catch (captureError) { entry.captureError = String(captureError); }
      try {
        const file = `${runDir}/failure-${report.assertions.length}.html`;
        await writeFile(file, await page.content());
        entry.failureDom = { path: file, sha256: sha(await readFile(file)) };
      } catch (captureError) { entry.domCaptureError = String(captureError); }
    }
  }
  entry.durationMs = Date.now() - started;
  await flush();
  console.log(`${entry.status === 'passed' ? 'PASS' : 'FAIL'} ${caseContext.theme ?? 'run'} ${caseContext.width ?? ''} ${id}${entry.status === 'failed' ? `: ${entry.error.message}` : ''}`);
  return entry;
}
async function settle() {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function closed() {
  await page.waitForFunction(() => document.querySelectorAll('[role="tooltip"]').length === 0, null, { timeout: 2500 });
}
async function resetInteraction() {
  await page.keyboard.press('Escape');
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await page.locator('#semantic-fixture').evaluate(el => { el.scrollTop = 0; });
  await page.mouse.move(5, 80);
  await closed();
}
async function bubbleFor(locator, action = 'focus') {
  await resetInteraction();
  if (action === 'hover') await locator.hover();
  else await locator.focus();
  const bubble = page.locator('[role="tooltip"]');
  await bubble.waitFor({ state: 'visible', timeout: 3000 });
  await settle();
  await bubble.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {}))));
  assert.equal(await bubble.count(), 1, '同一次交互只能显示一个气泡');
  const targetId = await locator.getAttribute('aria-describedby');
  const bubbleId = await bubble.getAttribute('id');
  assert.ok(targetId?.split(/\s+/).includes(bubbleId), '触发器应引用气泡 ID');
  return { bubble, text: await bubble.innerText(), bubbleId, describedBy: targetId };
}
async function state() {
  return page.evaluate(() => ({
    attack: window.__semanticAttack, ipc: window.__semanticIpc, nativeCalls: window.__semanticNativeCalls,
    previewReads: window.__semanticPreviewReads || 0,
    bubbles: document.querySelectorAll('[role="tooltip"]').length,
  }));
}
async function layout() {
  return page.evaluate(() => {
    const scope = document.querySelector('#semantic-fixture');
    const rect = scope.getBoundingClientRect();
    const offenders = Array.from(scope.querySelectorAll('*')).filter(el => {
      if (!el.getClientRects().length) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.left < rect.left - 1 || r.right > rect.right - 1);
    }).map(el => ({ tag: el.tagName, id: el.id, className: String(el.className), width: el.getBoundingClientRect().width }));
    const panels = ['#semantic-fixture', '#markdown-fixture', '#artifacts-fixture', '#interaction-fixture', '#settings-fixture'].map(selector => {
      const el = document.querySelector(selector);
      return { selector, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, delta: el.scrollWidth - el.clientWidth };
    });
    const bounds = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width };
    };
    return { panels, offenders, checkpoint: bounds('[data-testid="checkpoint-layout-fixture"]'), composer: bounds('.composer-box'), documentWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth };
  });
}

async function themeCases(theme) {
  caseContext = { theme, width: 1440 };
  await page.setViewportSize({ width: 1440, height: 1200 });
  const externalStart = report.externalRequests.length;
  await page.goto(`${origin}/semantic-ui.html`, { waitUntil: 'networkidle' });
  await page.locator('#semantic-fixture[data-ready="true"]').waitFor();
  await page.locator('#app').evaluate((el, value) => el.dataset.theme = value, theme);
  await settle();

  await check('fixture-real-components', 'StrictMode fixture 完整挂载真实 Markdown/成果卡/生成设置/FunctionHelp/Tooltip', async () => {
    const observed = {
      theme: await page.locator('#app').getAttribute('data-theme'),
      headings: await page.locator('#markdown-fixture h2').allTextContents(),
      artifacts: await page.locator('.generated-result').count(), settings: await page.locator('.generation-settings').count(),
      javaVisible: await page.locator('.task-artifacts .artifact-row[data-kind="change"] .artifact-title[title="src/Sorts.java"]').isVisible(),
      rootDarkInitially: await page.evaluate(() => window.__semanticInitialTheme),
    };
    assert.equal(observed.theme, theme);
    assert.deepEqual(observed.headings, ['浏览器语义回归']);
      assert.equal(observed.artifacts, 3);
      assert.equal(observed.javaVisible, true, 'Java 源文件必须直接显示，不依赖详情折叠');
      assert.equal(await page.locator('.task-artifacts-attempt .artifact-row').isVisible(), true, '需检查项默认显示');
      assert.equal(await page.locator('.task-artifacts-verification .artifact-row').isVisible(), true, '验证结果默认显示');
      assert.equal(await page.locator('#activity-fixture [role="status"]').innerText(), '正在写入 src/Sorts.java');
      const processToggle = page.locator('#activity-fixture .development-process-toggle');
      assert.equal(await processToggle.getAttribute('aria-label'), '查看过程');
      assert.equal(await processToggle.getAttribute('aria-expanded'), 'false');
      await processToggle.click();
      assert.equal(await processToggle.getAttribute('aria-label'), '收起过程');
      assert.equal(await processToggle.getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('#activity-fixture .development-strip-file').innerText(), 'src/Sorts.java');
      assert.equal(await page.locator('#activity-fixture .development-strip[data-tool="write_file"][data-status="running"]').count(), 1);
      assert.equal(await page.locator('#activity-fixture .reasoning-panel').count(), 0, '没有真实思考摘要时不伪造正文');
      assert.equal(observed.settings, 1);
    assert.equal(observed.rootDarkInitially, 'dark');
    return observed;
  });

  await check('computed-semantic-colors', '正文、strong、行内代码、链接、次要信息颜色各不相同；strong 字重更高', async () => {
    const observed = await page.evaluate(() => {
      const get = selector => { const c = getComputedStyle(document.querySelector(selector)); return { color: c.color, weight: c.fontWeight, fontStyle: c.fontStyle, background: c.backgroundColor }; };
      const root = getComputedStyle(document.querySelector('#app'));
      return {
        body: get('.response-markdown > p'), strong: get('.response-markdown > p strong'),
        code: get('.response-markdown > p code'), link: get('.response-link'),
        secondary: get('.response-markdown em'), quote: get('.response-markdown blockquote'),
        heading: get('.response-markdown h2'), blockCode: get('.response-code-block pre code'),
        tokens: Object.fromEntries(['--ink-2', '--ink-3', '--content-strong', '--content-code', '--content-link', '--surface-raise'].map(name => [name, root.getPropertyValue(name).trim()])),
      };
    });
    assert.equal(new Set(['body', 'strong', 'code', 'link', 'secondary'].map(key => observed[key].color)).size, 5);
    assert.ok(Number(observed.strong.weight) >= 700 && Number(observed.strong.weight) > Number(observed.body.weight));
    assert.equal(observed.secondary.fontStyle, 'italic');
    assert.equal(observed.quote.color, observed.secondary.color);
    assert.ok(Number(observed.heading.weight) >= 700);
    assert.ok(await page.locator('.response-code-block pre').innerText().then(text => text.includes('<script>这是代码文本</script>')));
    report.themeColors ??= {};
    report.themeColors[theme] = observed;
    return observed;
  });

  await check('markdown-safe-html-and-urls', '危险 HTML/JS/协议不可执行，无原始攻击节点；安全链接具有隔离属性', async () => {
    const observed = await page.locator('#markdown-fixture').evaluate(el => ({
      executableNodes: el.querySelectorAll('script,iframe,object,embed,[onclick],[onerror]').length,
      urls: Array.from(el.querySelectorAll('[href],[src]')).map(node => node.getAttribute('href') || node.getAttribute('src')),
      unsafeAnchors: Array.from(el.querySelectorAll('a')).filter(a => !/^https:\/\//.test(a.href)).length,
      safeLink: { href: el.querySelector('a')?.getAttribute('href'), target: el.querySelector('a')?.target, rel: el.querySelector('a')?.rel },
      dangerousTextsPresent: ['危险脚本', '危险数据', '危险协议'].every(text => el.textContent.includes(text)),
    }));
    assert.equal(observed.executableNodes, 0);
    assert.equal(observed.unsafeAnchors, 0);
    assert.equal(observed.dangerousTextsPresent, true);
    assert.equal(observed.safeLink.href, 'https://example.invalid/docs');
    assert.equal(observed.safeLink.target, '_blank');
    assert.equal(await page.getByRole('link', { name: '安全链接', exact: true }).count(), 1, '链接保留可辨识的可访问名称');
    assert.ok(/noopener/.test(observed.safeLink.rel) && /noreferrer/.test(observed.safeLink.rel));
    for (const text of ['危险脚本', '危险数据', '危险协议']) await page.getByText(text, { exact: true }).click();
    const security = await state();
    assert.deepEqual(security.attack, []);
    assert.deepEqual(security.nativeCalls, []);
    assert.deepEqual(security.ipc, []);
    assert.equal(report.dialogs.length, 0);
    return { ...observed, security };
  });

  await check('remote-image-initial-no-request', '初始无 img，外部请求为零，HTTP 图片无预览按钮', async () => {
    const observed = { images: await page.locator('#markdown-fixture img').count(), requests: report.externalRequests.slice(externalStart), cards: await page.locator('.response-image').count(), insecureButtons: await page.locator('.response-image').filter({ hasText: 'HTTP图片' }).locator('button').count() };
    assert.equal(observed.images, 0);
    assert.deepEqual(observed.requests, []);
    assert.equal(observed.cards, 3);
    assert.equal(observed.insecureButtons, 0);
    return observed;
  });

  await check('java-preview-is-readonly-text', '点击 Java 预览只使用合成 read_file 响应并在 pre 中显示源码', async () => {
    const button = page.getByRole('button', { name: '预览 src/Sorts.java' });
    await button.click();
    const source = page.locator('.artifact-preview-text');
    await source.waitFor({ state: 'visible' });
    const text = await source.textContent();
    try {
      assert.ok(text.includes('public class Sorts {'));
      assert.ok(text.includes('public static void main(String[] args) {}'));
      assert.equal(text.trimEnd().split('\n').length, 3, '源码以三行纯文本展示');
      const observed = await state();
      assert.equal(observed.ipc.length, 1);
      assert.equal(observed.ipc[0].command, 'read_file');
      assert.equal(observed.ipc[0].args.path, 'src/Sorts.java');
      assert.equal(observed.ipc[0].args.workspacePath, 'D:/semantic-fixture');
      assert.equal(observed.previewReads, 1);
      report.fixturePreviewReads.push({ theme, command: observed.ipc[0].command, path: observed.ipc[0].args.path, sourceDisplayedAsText: true });
      return { text, reads: observed.previewReads, ipc: observed.ipc };
    } finally {
      await button.click().catch(() => {});
      await page.evaluate(() => { window.__semanticIpc = []; window.__semanticPreviewReads = 0; });
    }
  });

  await check('multimodal-cards-visible-and-cost', '细节折叠时三种成果卡仍可见，类型/大小/时长/费用和未知费用明确', async () => {
    assert.equal(await page.locator('.task-history').count(), 0, '纯产物结果不显示命令历史折叠区');
    const observed = [];
    for (const [kind, file, cost, meta] of [
      ['图片', 'semantic-image.png', '预估 CNY 0.1250（非实际账单）', '64 × 32'],
      ['音频', 'semantic-audio.wav', '预估 USD 0.0200（非实际账单）', '2.5 秒'],
      ['视频', 'semantic-video.mp4', '费用未知（可能已计费）', '5.0 秒'],
    ]) {
      const card = page.locator(`.generated-result[data-kind="${kind}"]`);
      assert.equal(await card.isVisible(), true);
      const text = await card.innerText();
      assert.ok(text.includes(file) && text.includes(cost) && text.includes(meta));
      assert.equal(await card.locator('.generated-kind').innerText(), kind);
      observed.push({ kind, text, visible: true });
    }
    assert.equal(await page.locator('.artifact-generation').count(), 0, '生成素材细节不重复渲染在普通文件列表');
    assert.equal(await page.locator('.generated-result:visible').count(), 3);
    for (const file of ['semantic-image.png', 'semantic-audio.wav', 'semantic-video.mp4']) {
      assert.equal(await page.locator('.task-artifacts .artifact-row').filter({ hasText: file }).count(), 0, `${file} 仅显示在多模态成果区`);
    }
    return observed;
  });

  await check('generation-data-help-and-compact-notes', '关键字段有操作/保存语义的 data-help，长说明收进 TipText，保留费用与未验证提示', async () => {
    const fields = ['生成端点ID', '生成种类', '生成请求形态', '生成端点地址', '生成下载域名', '生成模型', '生成尺寸', '生成音色', '生成时长上限', '生成批量上限', '生成单价', '生成凭据引用', '生成独立密钥'];
    const observed = [];
    for (const name of fields) {
      const field = page.getByRole(name.includes('种类') || name.includes('形态') ? 'combobox' : name.includes('上限') || name === '生成单价' ? 'spinbutton' : 'textbox', { name, exact: true });
      // 密码输入没有隐式 textbox 角色，用 aria-label 定位真实控件。
      const control = name === '生成独立密钥' ? page.locator('input[aria-label="生成独立密钥"]') : field;
      const help = await control.getAttribute('data-help');
      assert.ok(help && help.length > 20, `${name} 必须有明确说明`);
      observed.push({ name, help });
    }
    const label = page.getByLabel('生成配置说明', { exact: true });
    assert.equal(await label.innerText(), '配置说明');
    assert.equal(await label.locator('svg.help-icon[aria-hidden="true"] use').getAttribute('href'), '#i-info');
    assert.equal(await page.getByText('未配置时不生成文件；失败不落占位资源。视频须显式映射，可选同源异步轮询。', { exact: true }).count(), 0);
    const { text } = await bubbleFor(label);
    assert.ok(text.includes('失败不落占位资源'));
    await resetInteraction();
    const fieldsStyle = await page.locator('.generation-settings input:not([type="checkbox"])').evaluateAll(es => es.map(e => ({ background: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color, surface: getComputedStyle(e).getPropertyValue('--surface-2').trim() })));
    const expectedBg = await page.locator('.generated-result').first().evaluate(e => getComputedStyle(e).backgroundColor);
    assert.ok(fieldsStyle.length > 10 && fieldsStyle.every(s => s.background === expectedBg), '生成输入框遵循主题表面颜色');
    const settingsText = await page.locator('.generation-settings').innerText();
    assert.ok(settingsText.includes('供应商能力仍未实测') && settingsText.includes('配置估算，不是实际账单'));
    return { fields: observed, compactHelp: text };
  });

  await check('tooltip-theme-inheritance', '显式与自动气泡都在 #app 内，背景继承当前主题的 --surface-raise', async () => {
    const observed = [];
    for (const selector of ['#explicit-normal', '#help-input']) {
      const { bubble } = await bubbleFor(page.locator(selector));
      const colors = await bubble.evaluate(el => {
        const root = document.querySelector('#app');
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--surface-raise)';
        root.append(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const style = getComputedStyle(el);
        return { insideApp: root.contains(el), actual: style.backgroundColor, expected, foreground: style.color, theme: root.dataset.theme };
      });
      assert.equal(colors.insideApp, true);
      assert.equal(colors.actual, colors.expected);
      assert.notEqual(colors.actual, 'rgba(0, 0, 0, 0)');
      observed.push({ selector, ...colors });
    }
    return observed;
  });

  await check('field-hover-leave-aria-title', 'hover 后显示字段规则并去重 title，移开后恢复原 aria-describedby 和两级 title', async () => {
    const target = page.locator('#help-input');
    const { text, bubbleId, describedBy } = await bubbleFor(target, 'hover');
    assert.ok(text.includes('只展示规则说明') && text.includes('附近帮助规则') && text.includes('必填项'));
    assert.ok(describedBy.includes('field-description'));
    assert.equal(await target.getAttribute('title'), null);
    assert.equal(await page.locator('#field-container').getAttribute('title'), null);
    assert.ok(!/SEMANTIC_\w*PRIVATE/.test(text));
    await page.mouse.move(5, 80);
    await closed();
    assert.equal(await target.getAttribute('aria-describedby'), 'field-description');
    assert.equal(await target.getAttribute('title'), '字段原生标题');
    assert.equal(await page.locator('#field-container').getAttribute('title'), '祖先原生标题');
    return { text, bubbleId, describedBy, restored: true };
  });

  await check('field-keyboard-focus-escape', '真实 Tab 进入字段显示气泡，Escape 关闭且保留焦点，blur 恢复描述', async () => {
    await resetInteraction();
    await page.locator('#toggle-disabled').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#help-input').evaluate(el => el === document.activeElement), true);
    await page.locator('[role="tooltip"]').waitFor({ state: 'visible' });
    const text = await page.locator('[role="tooltip"]').innerText();
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await page.locator('#help-input').evaluate(el => el === document.activeElement), true);
    assert.equal(await page.locator('#help-input').getAttribute('aria-describedby'), 'field-description');
    return { text, keyboardFocus: true, restored: true };
  });

  await check('field-values-never-in-help', '输入、密码、textarea、option、contenteditable 的值均不进入气泡', async () => {
    const observed = [];
    for (const selector of ['#help-input', '#help-password', '#help-textarea', '#help-select']) {
      const { text } = await bubbleFor(page.locator(selector));
      assert.ok(!/SEMANTIC_\w*PRIVATE_\d+/.test(text), `${selector} 气泡泄露输入值`);
      if (selector === '#help-password') assert.ok(text.includes('密码形式隐藏'));
      observed.push({ selector, text });
    }
    return observed;
  });

  await check('native-title-one-bubble-and-restore', '原生 title 仅产生一个自定义气泡，关闭后恢复原 title/aria-describedby', async () => {
    const target = page.locator('#native-title');
    const { text, describedBy } = await bubbleFor(target, 'hover');
    assert.ok(text.includes('原生标题帮助'));
    assert.equal(await target.getAttribute('title'), null);
    assert.ok(describedBy.includes('native-description'));
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await target.getAttribute('title'), '原生标题帮助');
    assert.equal(await target.getAttribute('aria-describedby'), 'native-description');
    return { text, describedBy, restored: true };
  });

  await check('explicit-normal-hover-focus-escape', '普通 Tooltip hover 后移开可关闭，键盘 focus 后 Escape 可关闭，原描述可恢复', async () => {
    const target = page.locator('#explicit-normal');
    assert.equal(await target.getAttribute('title'), null);
    const observed = [];
    for (const action of ['hover', 'focus']) {
      const { text, describedBy } = await bubbleFor(target, action);
      assert.ok(text.includes('普通按钮的唯一帮助说明') && text.includes('Ctrl+Enter'));
      assert.ok(describedBy.includes('explicit-description'));
      if (action === 'hover') await page.mouse.move(5, 80);
      else await page.keyboard.press('Escape');
      await closed();
      assert.equal(await target.getAttribute('aria-describedby'), 'explicit-description');
      observed.push({ action, text, restored: true });
    }
    await resetInteraction();
    const initialClicks = Number(await page.locator('#explicit-clicks').innerText());
    await target.click();
    assert.equal(Number(await page.locator('#explicit-clicks').innerText()), initialClicks + 1);
    return { interactions: observed, normalClickWorks: true };
  });

  await check('explicit-hover-escape-dismiss', '普通显式 Tooltip 仅鼠标悬停、焦点在其它位置时，Escape 仍可关闭', async observe => {
    await bubbleFor(page.locator('#explicit-normal'), 'hover');
    await page.keyboard.press('Escape');
    await settle();
    const observed = { bubbles: await page.locator('[role="tooltip"]').allTextContents(), focused: await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName) };
    observe(observed);
    assert.equal(observed.bubbles.length, 0, '鼠标悬停气泡也必须响应 Escape');
    assert.equal(await page.locator('#explicit-normal').getAttribute('aria-describedby'), 'explicit-description');
    return observed;
  });

  await check('explicit-disabled-proxy', '禁用按钮经可聚焦代理显示唯一帮助，保持 disabled 和原描述，不触发点击', async () => {
    const button = page.locator('#explicit-disabled');
    const proxy = page.locator('.tooltip-disabled-trigger').filter({ has: button });
    assert.equal(await button.isDisabled(), true);
    assert.equal(await button.getAttribute('title'), null);
    assert.equal(await proxy.getAttribute('tabindex'), '0');
    const initial = await page.locator('#explicit-clicks').innerText();
    for (const action of ['hover', 'focus']) {
      const { text, describedBy } = await bubbleFor(proxy, action);
      assert.ok(text.includes('禁用按钮仍能显示原因') && text.includes('暂未开放'));
      assert.ok(describedBy.includes('disabled-description'));
      if (action === 'hover') await page.mouse.move(5, 80);
      else await page.keyboard.press('Escape');
      await closed();
      assert.equal(await proxy.getAttribute('aria-describedby'), 'disabled-description');
    }
    await proxy.click();
    assert.equal(await page.locator('#explicit-clicks').innerText(), initial);
    assert.equal(await button.getAttribute('aria-describedby'), 'disabled-description');
    return { disabled: true, clickCount: initial, proxyFocusable: true, restored: true };
  });

  await check('disabled-hover-escape-dismiss', '禁用按钮代理仅鼠标悬停时，Escape 仍可关闭帮助', async observe => {
    const button = page.locator('#explicit-disabled');
    const proxy = page.locator('.tooltip-disabled-trigger').filter({ has: button });
    await bubbleFor(proxy, 'hover');
    await page.keyboard.press('Escape');
    await settle();
    const observed = { bubbles: await page.locator('[role="tooltip"]').allTextContents(), focused: await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName) };
    observe(observed);
    assert.equal(observed.bubbles.length, 0, '禁用按钮的鼠标悬停气泡也必须响应 Escape');
    assert.equal(await proxy.getAttribute('aria-describedby'), 'disabled-description');
    return observed;
  });

  await check('explicit-becomes-disabled-dismiss', '普通按钮变为 disabled 时，正在显示的气泡移除，代理仍能重新获得焦点', async () => {
    await bubbleFor(page.locator('#explicit-normal'));
    // 触发 fixture 的真实 React 状态更新，避免 pointerdown 自己关闭气泡掩盖失效逻辑。
    await page.locator('#toggle-disabled').evaluate(el => el.click());
    await closed();
    const target = page.locator('#explicit-normal');
    assert.equal(await target.isDisabled(), true);
    const proxy = page.locator('.tooltip-disabled-trigger').filter({ has: target });
    await bubbleFor(proxy);
    await page.keyboard.press('Escape');
    await page.locator('#toggle-disabled').evaluate(el => el.click());
    assert.equal(await target.isEnabled(), true);
    await closed();
    return { dismissedOnDisabled: true, proxyCanReopen: true };
  });

  await check('switch-triggers-only-one-bubble', '自动字段与显式按钮切换时每次仅一个气泡，旧描述均恢复', async () => {
    await resetInteraction();
    const observed = [];
    for (const selector of ['#help-input', '#explicit-normal', '#help-password', '#native-title']) {
      await page.locator(selector).focus();
      await page.waitForFunction(() => document.querySelectorAll('[role="tooltip"]').length === 1, { timeout: 2500 });
      await settle();
      assert.equal(await page.locator('[role="tooltip"]').count(), 1);
      observed.push({ selector, text: await page.locator('[role="tooltip"]').innerText() });
    }
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await page.locator('#help-input').getAttribute('aria-describedby'), 'field-description');
    assert.equal(await page.locator('#help-password').getAttribute('aria-describedby'), null);
    assert.equal(await page.locator('#explicit-normal').getAttribute('aria-describedby'), 'explicit-description');
    return observed;
  });

  await check('mixed-focus-hover-only-one-bubble', '显式按钮保持键盘焦点时 hover 自动字段，气泡总数仍为一个', async observe => {
    await bubbleFor(page.locator('#explicit-normal'));
    await page.locator('#help-input').hover();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="tooltip"]')).some(el => el.textContent.includes('只展示规则说明')), null, { timeout: 3000 });
    await settle();
    const observed = { bubbles: await page.locator('[role="tooltip"]').allTextContents(), focused: await page.evaluate(() => document.activeElement?.id) };
    observe(observed);
    assert.equal(observed.bubbles.length, 1, '键盘焦点和鼠标悬停交叠时不能出现多个气泡');
    await resetInteraction();
    return observed;
  });

  await check('automatic-target-invalidated', '字段隐藏/inert/aria-hidden/移除/data-state=closed 后立即移除气泡并恢复描述', async () => {
    const observed = [];
    for (const mode of ['hidden', 'inert', 'aria-hidden', 'removed', 'data-state']) {
      await bubbleFor(page.locator('#help-input'));
      await page.evaluate(mode => {
        const container = document.querySelector('#field-container');
        if (mode === 'removed') {
          const marker = document.createComment('semantic-field-position');
          container.replaceWith(marker);
          window.__semanticRestore = () => marker.replaceWith(container);
        } else {
          container.setAttribute(mode, mode === 'data-state' ? 'closed' : mode === 'aria-hidden' ? 'true' : '');
          window.__semanticRestore = () => container.removeAttribute(mode);
        }
      }, mode);
      try {
        await closed();
        const restored = await page.evaluate(() => {
          window.__semanticRestore();
          const el = document.querySelector('#help-input');
          return { describedBy: el.getAttribute('aria-describedby'), title: el.getAttribute('title') };
        });
        assert.equal(restored.describedBy, 'field-description');
        assert.equal(restored.title, '字段原生标题');
        observed.push({ mode, restored });
      } finally {
        await page.evaluate(() => { window.__semanticRestore?.(); delete window.__semanticRestore; });
      }
    }
    return observed;
  });

  await check('details-close-removes-help', 'details 收起后移除内部字段气泡和临时 aria-describedby', async () => {
    await resetInteraction();
    await page.locator('#help-summary').click();
    await bubbleFor(page.locator('#details-input'));
    await page.locator('#help-details').evaluate(el => el.open = false);
    await closed();
    assert.equal(await page.locator('#details-input').getAttribute('aria-describedby'), null);
    return { closed: true, describedBy: null };
  });

  await check('generation-field-help-interaction', '生成地址/批量/单价/密钥帮助包含实际约束且不泄露输入', async () => {
    const observed = [];
    for (const [label, fragment] of [['生成端点地址', 'HTTPS'], ['生成批量上限', '24'], ['生成单价', '不是供应商账单'], ['生成独立密钥', '系统凭据库']]) {
      const target = page.locator(`[aria-label="${label}"]`);
      if (label === '生成独立密钥') await target.fill('SEMANTIC_GENERATION_PRIVATE_819');
      const { text } = await bubbleFor(target);
      assert.ok(text.includes(fragment));
      assert.ok(!text.includes('SEMANTIC_GENERATION_PRIVATE_819'));
      observed.push({ label, text });
    }
    await page.locator('[aria-label="生成独立密钥"]').fill('');
    return observed;
  });

  await check('generation-conditional-help', 'ASR/自定义映射/视频条件项有 data-help 和精简说明，不发送请求', async () => {
    await resetInteraction();
    const kinds = page.getByRole('combobox', { name: '生成种类', exact: true });
    const shapes = page.getByRole('combobox', { name: '生成请求形态', exact: true });
    const currentOption = control => control.locator('.bounded-select-value').innerText();
    const chooseOption = async (control, option) => {
      await control.click();
      await control.pressSequentially(option, { delay: 5 });
      await control.press('Enter');
      assert.equal(await currentOption(control), option);
    };
    const original = { kind: await currentOption(kinds), shape: await currentOption(shapes) };
    const observed = [];
    try {
      await chooseOption(kinds, 'audio-transcription');
      const format = page.locator('[aria-label="ASR音频格式"]');
      assert.ok((await format.getAttribute('data-help')).includes('保存'));
      const asr = await bubbleFor(page.getByLabel('ASR 配置说明', { exact: true }));
      assert.ok(asr.text.includes('只返回转写文本'));
      observed.push({ kind: 'ASR', text: asr.text });
      await chooseOption(shapes, 'custom');
      const mapping = page.locator('[aria-label="自定义生成映射"]');
      assert.ok((await mapping.getAttribute('data-help')).includes('禁止填写密钥'));
      const mapped = await bubbleFor(page.getByLabel('ASR 请求与响应映射', { exact: true }));
      assert.ok(mapped.text.includes('$audio_base64'));
      observed.push({ kind: 'ASR custom', text: mapped.text });
      await chooseOption(kinds, 'video');
      const video = await bubbleFor(page.getByLabel('异步视频映射说明', { exact: true }));
      assert.ok(video.text.includes('polling') && video.text.includes('taskIdField'));
      observed.push({ kind: 'video custom', text: video.text });
    } finally {
      await resetInteraction();
      await chooseOption(kinds, original.kind);
      await chooseOption(shapes, original.shape);
    }
    assert.deepEqual((await state()).ipc, []);
    return observed;
  });

  for (const width of [1440, 1024, 390]) {
    caseContext = { theme, width };
    await page.setViewportSize({ width, height: 1200 });
    await resetInteraction();
    await check(`fixture-no-overflow-${width}`, `${width}px 下 fixture 和每个区域无横向溢出，结果卡长路径可换行`, async () => {
      const observed = await layout();
      assert.ok(observed.panels.every(panel => panel.delta <= 1), JSON.stringify(observed.panels));
      assert.deepEqual(observed.offenders, []);
      assert.ok(observed.documentWidth <= observed.viewportWidth);
      assert.ok(Math.abs(observed.checkpoint.left - observed.composer.left) <= 1, JSON.stringify(observed));
      assert.ok(Math.abs(observed.checkpoint.right - observed.composer.right) <= 1, JSON.stringify(observed));
      assert.ok(Math.abs(observed.checkpoint.width - observed.composer.width) <= 1, JSON.stringify(observed));
      return observed;
    });
    await check(`tooltip-edge-layout-${width}`, '左上/右下边缘气泡落在视口内，回退方向合理，长单词可换行且内容不截断', async () => {
      await page.locator('#edge-fixture').evaluate(el => el.hidden = false);
      const observed = [];
      try {
        for (const selector of ['#edge-top', '#edge-bottom']) {
          const { bubble } = await bubbleFor(page.locator(selector));
          const bounds = await bubble.evaluate(el => {
            const rect = el.getBoundingClientRect();
            const content = el.firstElementChild;
            return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, viewport: { width: innerWidth, height: innerHeight }, className: el.className, content: { scrollWidth: content.scrollWidth, clientWidth: content.clientWidth, scrollHeight: content.scrollHeight, clientHeight: content.clientHeight } };
          });
          assert.ok(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= width && bounds.bottom <= 1200, JSON.stringify(bounds));
          assert.ok(bounds.content.scrollWidth <= bounds.content.clientWidth + 1 && bounds.content.scrollHeight <= bounds.content.clientHeight + 1, JSON.stringify(bounds));
          assert.ok(bounds.className.includes(selector === '#edge-top' ? 'cg-tooltip-bottom' : 'cg-tooltip-top'));
          observed.push({ selector, ...bounds });
        }
      } finally {
        await resetInteraction();
        await page.locator('#edge-fixture').evaluate(el => el.hidden = true);
      }
      return observed;
    });
    await bubbleFor(page.locator('.response-link[href="https://example.invalid/docs"]'), 'hover');
    await screenshot(`${theme}-${width}`);
    await resetInteraction();
  }

  caseContext = { theme, width: 1440 };
  await page.setViewportSize({ width: 1440, height: 1200 });
  await check('remote-image-load-collapse-no-referrer', '点击后才发起一次本地路由图片请求，解码成功；无 referrer，收起后无 img', async () => {
    await resetInteraction();
    const card = page.locator('.response-image').filter({ hasText: '成功图片' });
    const start = report.externalRequests.length;
    const pagesBefore = context.pages().length;
    await card.locator('button').click();
    await page.waitForFunction(() => { const img = document.querySelector('img[alt="成功图片"]'); return img?.complete && img.naturalWidth > 0; }, { timeout: 3000 });
    const image = card.locator('img');
    const observed = { requests: report.externalRequests.slice(start), policy: await image.getAttribute('referrerpolicy'), expanded: await card.locator('button').getAttribute('aria-expanded'), loaded: await card.getAttribute('data-loaded'), dimensions: await image.evaluate(el => [el.naturalWidth, el.naturalHeight]) };
    assert.equal(context.pages().length, pagesBefore, '链接图片的预览按钮不能打开外层链接');
    assert.equal(observed.requests.length, 1);
    assert.equal(observed.requests[0].disposition, 'fulfilled-local-png');
    assert.equal(observed.requests[0].referer, null);
    assert.equal(observed.policy, 'no-referrer');
    assert.equal(observed.expanded, 'true');
    assert.equal(observed.loaded, 'true');
    await card.locator('button').click();
    assert.equal(await card.locator('img').count(), 0);
    assert.equal(await card.locator('button').getAttribute('aria-expanded'), 'false');
    return observed;
  });

  await check('remote-image-failure-retry', '失败移除 img、显示状态和重试按钮，重试使用本地成功字节恢复', async () => {
    await resetInteraction();
    const card = page.locator('.response-image').filter({ hasText: '失败图片' });
    const start = report.externalRequests.length;
    await card.locator('button').click();
    await card.getByRole('status').waitFor();
    assert.equal(await card.getByRole('status').innerText(), '图片加载失败');
    assert.equal(await card.locator('img').count(), 0);
    assert.equal(await card.locator('button').innerText(), '重试加载');
    assert.equal(await card.locator('button').getAttribute('aria-expanded'), 'false');
    await card.locator('button').click();
    await page.waitForFunction(() => { const img = document.querySelector('img[alt="失败图片"]'); return img?.complete && img.naturalWidth > 0; }, { timeout: 3000 });
    assert.equal(await card.getByRole('status').count(), 0);
    const requests = report.externalRequests.slice(start);
    assert.deepEqual(requests.map(request => request.disposition), ['fulfilled-local-failure', 'fulfilled-local-png']);
    await card.locator('button').click();
    return { requests, retryRecovered: true };
  });
  await resetInteraction();
}

try {
  await mkdir(PARENT, { recursive: true });
  assert.equal((await stat(PARENT)).isDirectory(), true, '证据父目录必须预先检查');
  await mkdir(OUTPUT, { recursive: true });
  await mkdir(runDir);
  const scriptSha256 = sha(await readFile(scriptPath));
  const fixtureSha256 = sha(await readFile(fixturePath));
  before = await snapshot();
  const sourceHashes = Object.fromEntries(productFiles.map(file => [file, before.files[file]]));
  sourceManifest = Object.fromEntries(Object.entries(before.files).filter(([file]) => file !== 'src/__tests__/semantic-ui.browser.tsx' && file !== 'scripts/semantic-ui-browser.test.mjs').sort(([a], [b]) => a.localeCompare(b)));
  binding = { scriptSha256, fixtureSha256, sourceSha256: sha(JSON.stringify(sourceManifest)), sourceHashes };
  report.identity = { ...binding, sourceManifest, gitBefore: before, scriptPath: normalize(scriptPath), fixturePath };
  await writeFile(`${runDir}/script.mjs`, await readFile(scriptPath));
  await writeFile(`${runDir}/fixture.tsx`, await readFile(fixturePath));
  await flush();
  await check('explicit-test-environment', '使用当前 Node 与显式指定的开发验收依赖', async () => report.environment);
  const [{ createServer }, { default: react }, { chromium }] = await Promise.all([
    import(pathToFileURL(`${APP}/node_modules/vite/dist/node/index.js`).href),
    import(pathToFileURL(`${APP}/node_modules/@vitejs/plugin-react/dist/index.js`).href),
    import(PLAYWRIGHT),
  ]);
  server = await createServer({
    root: APP, configFile: false, cacheDir: `${runDir}/vite-cache`,
    resolve: { alias: { '@generated/version-history': VERSION_HISTORY } },
    plugins: [react(), {
      name: 'semantic-ui-fixture-document',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.url?.split('?')[0] !== '/semantic-ui.html') return next();
          try {
            const html = await vite.transformIndexHtml('/semantic-ui.html', '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>CodeGhost 语义浏览器回归</title></head><body><div id="root"><div id="app" data-theme="dark"></div></div><script type="module" src="/src/__tests__/semantic-ui.browser.tsx"></script></body></html>');
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(html);
          } catch (error) { next(error); }
        });
      },
    }],
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null },
    optimizeDeps: { include: ['react', 'react-dom/client', 'react-markdown', 'remark-gfm'] },
  });
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
  report.environment.server = { origin, address, requestedHost: '127.0.0.1', requestedPort: 0 };
  await check('loopback-ephemeral-server', 'Vite 绑定 loopback 且系统分配端口', async () => {
    assert.equal(address.address, '127.0.0.1');
    assert.ok(address.port > 0);
    return report.environment.server;
  });
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-proxy-server', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'] });
  report.environment.chromeVersion = browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1200 }, serviceWorkers: 'block' });
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=', 'base64');
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    const headers = await request.allHeaders();
    const entry = { url: url.href, method: request.method(), resourceType: request.resourceType(), referer: headers.referer ?? null, theme: caseContext.theme, width: caseContext.width, at: new Date().toISOString() };
    report.externalRequests.push(entry);
    if (url.href === 'https://semantic-images.invalid/success.png') {
      entry.disposition = 'fulfilled-local-png';
      return route.fulfill({ status: 200, contentType: 'image/png', body: png, headers: { 'cache-control': 'no-store' } });
    }
    if (url.href === 'https://semantic-images.invalid/failure.png') {
      // 每主题刷新重置重试序列；第一次失败，第二次成功。
      const previous = report.externalRequests.filter(item => item.theme === caseContext.theme && item.url === url.href).length;
      if (previous === 1) {
        entry.disposition = 'fulfilled-local-failure';
        return route.fulfill({ status: 503, contentType: 'text/plain', body: '本地注入的图片失败', headers: { 'cache-control': 'no-store' } });
      }
      entry.disposition = 'fulfilled-local-png';
      return route.fulfill({ status: 200, contentType: 'image/png', body: png, headers: { 'cache-control': 'no-store' } });
    }
    entry.disposition = 'blocked-unexpected';
    return route.abort('blockedbyclient');
  });
  await context.addInitScript(() => {
    window.__semanticAttack = [];
    window.__semanticIpc = [];
    window.__semanticNativeCalls = [];
    window.__TAURI_INTERNALS__ = { invoke(command, args = {}) {
      window.__semanticIpc.push({ command, args });
      if (command === 'read_file' && args.path === 'src/Sorts.java' && args.workspacePath === 'D:/semantic-fixture') {
        window.__semanticPreviewReads = (window.__semanticPreviewReads || 0) + 1;
        return Promise.resolve({ success: true, data: 'public class Sorts {\n  public static void main(String[] args) {}\n}' });
      }
      return Promise.reject(new Error(`本回归禁止原生调用：${command}`));
    } };
    for (const method of ['alert', 'confirm', 'prompt', 'open']) {
      window[method] = (...args) => { window.__semanticNativeCalls.push({ method, args }); return null; };
    }
    document.addEventListener('DOMContentLoaded', () => { window.__semanticInitialTheme = document.getElementById('app')?.dataset.theme; }, { once: true });
  });
  page = await context.newPage();
  page.setDefaultTimeout(3500);
  page.setDefaultNavigationTimeout(60000);
  page.on('pageerror', error => report.pageErrors.push({ ...caseContext, message: error.message, stack: error.stack }));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push({ ...caseContext, text: message.text(), location: message.location() }); });
  page.on('dialog', async dialog => { report.dialogs.push({ type: dialog.type(), message: dialog.message() }); await dialog.dismiss(); });
  page.on('requestfailed', request => { if (request.url().startsWith(origin)) report.localRequestFailures.push({ ...caseContext, url: request.url(), failure: request.failure() }); });
  for (const theme of ['dark', 'light', 'minimal']) {
    try { await themeCases(theme); }
    catch (error) { await check(`theme-harness-${theme}`, '当前主题全部场景可执行', async () => { throw error; }); }
  }
  caseContext = {};
  await check('themes-actually-change-computed-styles', 'dark/light/minimal 正文及气泡背景均有实际 computed style 差异', async () => {
    const colors = report.themeColors ?? {};
    assert.deepEqual(Object.keys(colors), ['dark', 'light', 'minimal']);
    assert.equal(new Set(Object.values(colors).map(value => value.body.color)).size, 3);
    assert.equal(new Set(Object.values(colors).map(value => value.tokens['--surface-raise'])).size, 3);
    return Object.fromEntries(Object.entries(colors).map(([theme, value]) => [theme, { body: value.body.color, surface: value.tokens['--surface-raise'] }]));
  });
  await check('no-provider-network-ipc-or-script', '无攻击执行、原生调用、意外外部请求或页面异常；仅三主题共九次本地图片响应', async () => {
    const security = await state();
    assert.deepEqual(security.attack, []);
    assert.deepEqual(security.nativeCalls, []);
    assert.deepEqual(security.ipc, []);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.dialogs, []);
    assert.deepEqual(report.localRequestFailures, []);
    assert.deepEqual(report.externalRequests.filter(item => item.disposition === 'blocked-unexpected'), []);
    assert.equal(report.externalRequests.length, 9);
    const unexpectedConsole = report.consoleErrors.filter(item => !(item.text.includes('503') && item.location?.url === 'https://semantic-images.invalid/failure.png'));
    assert.deepEqual(unexpectedConsole, []);
    return { security, externalRequestCount: report.externalRequests.length, expectedImageFailures: report.consoleErrors.length, actualExternalConnections: 0 };
  });
} catch (error) {
  report.fatal = { message: error.message, stack: error.stack };
  console.error(error.stack);
} finally {
  if (context) {
    try {
      const tracePath = `${runDir}/trace.zip`;
      await context.tracing.stop({ path: tracePath });
      report.trace = { path: tracePath, sha256: sha(await readFile(tracePath)) };
    } catch (error) { report.cleanup.traceError = String(error); }
    try { await context.close(); report.cleanup.contextClosed = true; } catch (error) { report.cleanup.contextError = String(error); }
  }
  if (browser) {
    try { await browser.close(); report.cleanup.browserClosed = !browser.isConnected(); } catch (error) { report.cleanup.browserError = String(error); }
  }
  if (server) {
    try {
      await server.close();
      report.cleanup.viteClosed = !server.httpServer?.listening;
    } catch (error) { report.cleanup.viteError = String(error); }
  }
  if (before) {
    await check('sources-and-package-unchanged', '执行前后所有源码/脚本/package/配置及 git 工作区状态完全一致', async () => {
      const after = await snapshot();
      report.identity.gitAfter = { head: after.head, status: after.status, trackedDiffSha256: after.trackedDiffSha256 };
      const changes = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter(file => before.files[file] !== after.files[file]);
      assert.deepEqual(changes, []);
      assert.equal(after.head, before.head);
      assert.equal(after.status, before.status);
      assert.equal(after.trackedDiffSha256, before.trackedDiffSha256);
      return { comparedFiles: Object.keys(before.files).length, changed: changes, gitHead: after.head, trackedDiffSha256: after.trackedDiffSha256 };
    });
  }
  report.finishedAt = new Date().toISOString();
  report.counts = { passed: report.assertions.filter(entry => entry.status === 'passed').length, failed: report.assertions.filter(entry => entry.status === 'failed').length, total: report.assertions.length };
  const cleaned = (!server || report.cleanup.viteClosed) && (!browser || report.cleanup.browserClosed) && (!context || report.cleanup.contextClosed);
  report.status = report.fatal || report.counts.failed || !cleaned ? 'failed' : 'passed';
  try {
    await flush();
    await writeFile(`${OUTPUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  } catch (error) { console.error(`保存报告失败：${error.stack}`); process.exitCode = 1; }
  console.log(JSON.stringify({ status: report.status, counts: report.counts, report: `${runDir}/report.json`, cleanup: report.cleanup }));
  if (report.status !== 'passed') process.exitCode = 1;
}
