import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export const app = fileURLToPath(new URL('../', import.meta.url));
const evidenceRoot = path.resolve(app, '../.dgb-local/java-timeline-20261208');
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' about:; object-src 'none'; base-uri 'none'; form-action 'none'";
const scriptText = text => text.replaceAll('</script', '<\\/script');

export async function fixtureOptions(name) {
  let output, port = 0, buildOnly = false;
  for (let index = 2; index < process.argv.length; index++) {
    const flag = process.argv[index];
    if (flag === '--out' && process.argv[index + 1]) output = path.resolve(process.argv[++index]);
    else if (flag === '--port' && process.argv[index + 1]) port = Number(process.argv[++index]);
    else if (flag === '--build-only') buildOnly = true;
    else throw new Error('仅支持 --out <本轮全新目录>、--port <端口>、--build-only');
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口必须是0到65535之间的整数');
  output ??= path.join(evidenceRoot, `${name}-${Date.now()}`);
  const relative = path.relative(evidenceRoot, output);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`输出必须是本轮独立子目录：${evidenceRoot}`);
  }
  let current = path.parse(output).root;
  for (const segment of output.slice(current.length).split(path.sep)) {
    current = path.join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`输出路径不能经过链接或普通文件：${current}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await mkdir(path.dirname(output), { recursive: true });
  try {
    if ((await readdir(output)).length) throw new Error(`拒绝覆盖非空证据目录：${output}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(output, { recursive: true });
  const trackedSources = ['src/components/TurnStatus.tsx', 'src/lib/turnStatus.ts', 'src/components/MessageList.tsx',
    'src/components/DevelopmentActivity.tsx', 'src/components/useExecutionDisclosure.ts', 'src/components/ReasoningMarkdown.tsx',
    'src/ideWorkbench/protocol.ts', 'src/ideWorkbench/turnActivity.ts', 'src/ideWorkbench/TurnProcess.tsx', 'src/ideWorkbench/Workbench.tsx',
    'src/components/Chat.tsx', 'src/components/useTurnHistory.ts', 'src/lib/historyMessageActions.ts', 'src/lib/conversationBlocks.ts',
    'src/api/ideInspection.ts', 'src/api/nativeHeadless.ts', 'src/ideWorkbench/HistorySourceDetails.tsx',
    'src/components/development-activity.css', 'src/components/reasoning-markdown.css', 'src/components/response-markdown.css',
    'src/components/collapsible-details.css', 'src/components/appearance-settings.css', 'src/styles/workbench-tailwind.css', 'src/styles/workbench-visual.css',
    'src/__tests__/trajectory-live.browser.tsx', 'src/__tests__/turn-output.browser.tsx',
    'scripts/timeline-fixture-server.mjs', `scripts/${name === 'ide-transcript-parity' ? 'ide-transcript-parity' : name}-browser.test.mjs`];
  const sourceHashes = Object.fromEntries(await Promise.all(trackedSources.map(async source => [source,
    createHash('sha256').update(await readFile(path.join(app, source))).digest('hex')])));
  const sourceId = createHash('sha256').update(JSON.stringify(sourceHashes)).digest('hex');
  return { name, output, port, buildOnly, sourceId, sourceHashes };
}

export function injectFixture(html, scripts, { nonce = false } = {}) {
  const bootstrap = `<script${nonce ? ' nonce="codeghost"' : ''}>${scriptText(scripts)}</script>`;
  if (nonce) return html.replace('/*CODEGHOST_BRIDGE*/', scriptText(scripts));
  return html.replace(/<script\b/, `${bootstrap}<script`);
}

export async function buildPcFixture(_options, source, bootstrap) {
  const bundled = await build({ root: app, envDir: false, publicDir: false, configFile: false,
    plugins: [react(), tailwindcss()], resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
    build: { write: false, sourcemap: true, minify: false, reportCompressedSize: false,
      rollupOptions: { input: path.join(app, 'src/__tests__', source) } } });
  const files = new Map();
  for (const item of bundled.output) files.set('/' + item.fileName, item.type === 'asset' ? item.source : item.code);
  const entry = bundled.output.find(item => item.type === 'chunk' && item.isEntry);
  if (!entry) throw new Error('未生成PC fixture入口');
  const styles = bundled.output.filter(item => item.fileName.endsWith('.css'))
    .map(item => `<link rel="stylesheet" href="/${item.fileName}">`).join('');
  files.set('/pc.html', injectFixture('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + styles + `<script type="module" src="/${entry.fileName}"></script></html>`, bootstrap));
  files.set('/icon-codeghost.svg', await readFile(path.join(app, 'public/icon-codeghost.svg')));
  return files;
}

export async function ideBackendSource() {
  const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function backend()');
  const end = source.indexOf('\nconst sample', start);
  if (start < 0 || end < 0) throw new Error('未找到原IDE合成宿主；不执行原浏览器runner');
  return `(${source.slice(start, end).trim()})();`;
}

export function timelineControlsFixture(host) {
  const state = { events: [], session: 'A', sequence: 0, tool: 0, pending: [], phase: 'starting' };
  const sample = '# 完整结论\n\n```java\nclass Result { int value = 42; }\n```\n\n|项目|结果|\n|---|---|\n|回执|已返回，未独立验证|\n\n结论完整展示。';
  const emit = (events, running) => {
    state.events.push(...structuredClone(events));
    if (host === 'pc') { window.__turnOutput.events(events); if (running !== undefined) window.__turnOutput.setRunning(running); }
    else { const fixture = window.__fixture; if (running !== undefined) { fixture.snapshot.running = running; fixture.emit(); } fixture.events(events); }
    const node = document.getElementById('timeline-controls-state'); if (node) node.textContent = `会话 ${state.session} · ${state.phase} · 仅合成事件`;
  };
  const begin = () => { state.events = []; state.pending = []; state.tool = 0; state.phase = 'starting';
    emit([{ type: 'clear' }, { type: 'turn', text: `时间线合成任务 ${state.session}`, sessionId: `timeline-${state.session}`, messageId: `request-${++state.sequence}` },
      { type: 'start', at: new Date().toISOString(), workspace: 'D:/fixture/project' }], true); };
  const startTool = (tool = 'read_file') => { const stepId = `tool-${++state.tool}`; state.pending.push({ tool, stepId }); state.phase = 'tool';
    emit([{ type: 'activity', tool, stepId, preview: tool === 'exec_command' ? 'javac --version' : 'src/' + 'long-java-package/'.repeat(12) + 'Result.java', startedAt: Date.now(),
      ...(tool === 'exec_command' ? { commandEvidence: { command: 'javac --version', cwd: 'D:/fixture/project', truncated: true, stdout: '合成保留输出\n', sandboxed: true } } : {}) }]); };
  const finishTool = success => { const tool = state.pending.shift(); if (!tool) return; state.phase = 'thinking';
    emit([{ type: 'tool', ...tool, success, summary: success ? '工具调用已返回；不代表任务验证通过' : '合成执行失败', finishedAt: Date.now() }]); };
  const history = (phase = 'done', truncated = false) => {
    state.phase = phase;
    const data = { sessionId: `timeline-${state.session}`, revision: 'timeline-saved-1', before: null, totalMessages: 4, messages: [
      { role: 'user', text: `恢复历史 ${state.session}`, sourceIndex: 0, messageId: `history-user-${state.session}`, turnStart: 0, turnEnd: 4, turnMessageId: `history-user-${state.session}` },
      { role: 'thinking', text: '**完整历史摘要**\n' + '历史摘要原文保持完整。'.repeat(100), sourceIndex: 1, truncated,
        sourceId: 'retained-thinking', sourceDigest: 'a'.repeat(64), sourceRecoverable: truncated, turnStart: 0, turnEnd: 4 },
      { role: 'tool-history', text: '工具记录', sourceIndex: 2, tools: [{ id: 'saved-1', name: 'exec_command', preview: 'javac --version', summary: '保留的回执', success: true }], turnStart: 0, turnEnd: 4 },
      { role: 'assistant', text: sample, sourceIndex: 3, messageId: `history-reply-${state.session}`, phase, turnStart: 0, turnEnd: 4 },
    ] };
    if (host !== 'pc') window.__fixture.history = data;
    emit([{ type: 'history', data }], false);
  };
  if (host !== 'pc') {
    const fixture = window.__fixture, old = window.codeghostPost;
    fixture.emit = () => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
    window.codeghostPost = message => {
      if (message.type === 'stop') { fixture.calls.push(message); state.phase = 'stopping'; emit([{ type: 'stopping', status: 'stopping' }], true); return; }
      if (message.type === 'send') { fixture.calls.push(message); begin(); fixture.events([{ type: 'reply', id: message.id, data: {} }]); return; }
      if (message.type === 'refresh' && fixture.history) { fixture.calls.push(message); fixture.events([{ type: 'history', data: fixture.history }]); return; }
      if (message.type === 'newConversation' || message.type === 'new') { fixture.history = undefined; begin(); return; }
      old(message);
    };
  }
  window.__timelineControls = { begin, history, state, sample };
  const mount = () => {
    if (host === 'pc' ? !window.__turnOutput : !document.querySelector('.ide-composer')) { requestAnimationFrame(mount); return; }
    const bar = document.createElement('section'); bar.id = 'timeline-visible-controls'; bar.setAttribute('aria-label', '时间线场景控制');
    bar.style.cssText = 'position:relative;z-index:100;padding:8px;background:#171b22;color:#e6e9ef;font:12px/1.5 sans-serif;display:flex;flex-wrap:wrap;gap:5px;border-bottom:1px solid #667085;';
    const button = (label, run) => { const element = document.createElement('button'); element.type = 'button'; element.textContent = label; element.onclick = run;
      element.style.cssText = 'border:1px solid #667085;padding:3px 7px;border-radius:4px;color:inherit;background:transparent;'; bar.append(element); };
    button('开始新轮', begin);
    button('流式思考 +1', () => { state.phase = 'thinking'; emit([{ type: 'thinking', text: `\n\n**最新摘要 ${++state.sequence}**\n${'保留完整摘要文字 '.repeat(80)}`, mode: 'append' }]); });
    button('流式正文 +1', () => { state.phase = 'responding'; emit([{ type: 'text', text: `\n\n正文段落 ${++state.sequence}。`, mode: 'append' }]); });
    button('工具开始', () => startTool()); button('工具结束', () => finishTool(true));
    button('多工具并行', () => { startTool(); startTool('exec_command'); }); button('工具失败', () => finishTool(false));
    button('子任务开始', () => emit([{ type: 'notice', kind: 'subagent', taskId: 'child', title: '隔离检查', status: 'running', writes: true }]));
    button('子任务结束', () => emit([{ type: 'notice', kind: 'subagent', taskId: 'child', title: '隔离检查', status: 'completed', writes: true }]));
    button('请求停止', () => { state.phase = 'stopping'; emit([{ type: 'stopping', status: 'stopping' }], true); });
    button('确认停止', () => { state.phase = 'stopped'; emit([{ type: 'stopped', cancelled: true, status: 'stopped' }], false); });
    button('迟到回执', () => { const tool = state.pending.shift() ?? { tool: 'read_file', stepId: 'late-tool' };
      emit([{ type: 'tool', ...tool, success: true, summary: '停止后迟到的真实回执', finishedAt: Date.now() }]); });
    const result = (status, success) => { state.phase = status; emit([{ type: 'result', text: sample, success, status, checkpointId: 'checkpoint-one', finishedAt: Date.now() }], false); };
    button('结束未验证', () => result('done', true)); button('失败结束', () => result('error', false));
    button('待核对结束', () => result('attention', true)); button('未知结束', () => result('unknown', undefined));
    button('恢复历史', () => history()); button('恢复停止历史', () => history('stopped')); button('恢复失败历史', () => history('error'));
    button('恢复截断历史', () => history('attention', true));
    button('切换会话', () => { state.session = state.session === 'A' ? 'B' : 'A'; if (host !== 'pc') { window.__fixture.snapshot.sessionId = `timeline-${state.session}`; window.__fixture.emit(); } history(); });
    const select = document.createElement('select'); select.setAttribute('aria-label', '执行阶段');
    for (const value of ['starting', 'thinking', 'responding', 'tool', 'approval', 'stopping', 'stopped', 'attention', 'done', 'error']) {
      const option = document.createElement('option'); option.value = value; option.textContent = value; select.append(option);
    }
    select.onchange = () => {
      const value = select.value; state.phase = value;
      if (value === 'starting') begin(); else if (value === 'tool') startTool();
      else if (value === 'thinking' || value === 'responding') emit([{ type: value === 'thinking' ? 'thinking' : 'text', text: `阶段 ${value}`, mode: 'replace' }], true);
      else if (value === 'approval') emit([{ type: 'approval', approvalId: 'timeline-approval', summary: '合成写入需要授权', preview: 'src/Result.java', sessionEligible: true }], true);
      else if (value === 'stopping') emit([{ type: 'stopping', status: value }], true);
      else if (value === 'stopped') emit([{ type: 'stopped', cancelled: true }], false);
      else result(value, value !== 'error');
    }; bar.append(select);
    for (const theme of ['dark', 'light']) button(theme === 'dark' ? '深色主题' : '浅色主题', () => {
      if (host === 'pc') window.__turnOutput.theme(theme);
      else { const fixture = window.__fixture; fixture.snapshot.settings.theme = theme; fixture.snapshot.ideDark = theme === 'dark'; fixture.emit(); }
    });
    button('新建对照窗口', () => window.open(location.href, '_blank', 'noopener'));
    button('隐藏对话页', () => { const root = document.getElementById('app'); if (root) root.hidden = true; });
    button('返回对话页', () => { const root = document.getElementById('app'); if (root) root.hidden = false; });
    if (host === 'pc') { button('隐藏回复/卸载', () => window.__turnOutput.visible(false)); button('恢复回复/重挂', () => window.__turnOutput.visible(true)); }
    const status = document.createElement('span'); status.id = 'timeline-controls-state'; bar.append(status);
    document.body.prepend(bar);
    const style = document.createElement('style'); style.textContent = 'html,body{margin:0;height:100%}body{display:flex;flex-direction:column}#app{flex:1;min-height:0}#timeline-visible-controls{flex:none;max-height:180px;overflow:auto}'; document.head.append(style);
    begin();
  };
  window.addEventListener('DOMContentLoaded', mount, { once: true });
}

/** 只生成/服务本轮页面；浏览器交互、截图与验收一律交给官方browser-use MCP。 */
export async function serveFixture(options, files, routes, controls) {
  for (const [name, content] of files) {
    const target = path.resolve(options.output, '.' + name);
    if (!target.startsWith(options.output + path.sep)) throw new Error(`拒绝越界输出：${name}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const manifest = { status: 'not_run', scope: '真实React/Chat/Workbench，合成宿主与事件；不调用Provider、不执行工程命令；官方MCP尚未验收',
    output: options.output, routes, controls, buildOnly: options.buildOnly, sourceId: options.sourceId,
    sourceHashes: options.sourceHashes,
    bundleHashes: Object.fromEntries([...files].map(([name, content]) => [name, createHash('sha256').update(content).digest('hex')])) };
  const manifestPath = path.join(options.output, 'fixture-manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  if (options.buildOnly) { console.log(JSON.stringify(manifest, null, 2)); return; }
  const mime = name => name.endsWith('.js') ? 'application/javascript; charset=utf-8'
    : name.endsWith('.css') ? 'text/css; charset=utf-8' : name.endsWith('.svg') ? 'image/svg+xml'
    : name.endsWith('.map') || name.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8';
  const server = createServer((request, response) => {
    if (!['GET', 'HEAD'].includes(request.method ?? '')) { response.writeHead(405); response.end(); return; }
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const key = routes[pathname] ?? pathname;
    const content = pathname === '/__fixture' ? JSON.stringify(manifest) : files.get(key);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', policy);
    response.setHeader('Content-Type', pathname === '/__fixture' ? 'application/json' : mime(key));
    response.writeHead(content === undefined ? 404 : 200);
    response.end(request.method === 'HEAD' ? undefined : content ?? '未找到本轮fixture资源');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(options.port, '127.0.0.1', resolve); });
  manifest.origin = `http://127.0.0.1:${server.address().port}`;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest, null, 2));
  console.log(`Fixture origin: ${manifest.origin}（仅本机服务；Ctrl+C停止，无浏览器启动）`);
  const stop = () => { server.closeAllConnections(); server.close(); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
