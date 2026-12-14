import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { fixtureOptions, buildPcFixture, ideBackendSource, injectFixture, serveFixture, timelineControlsFixture } from './timeline-fixture-server.mjs';

function reviewFixture() {
  const files = ['src/main.java', 'helper.py', 'README.md'].map(path => ({ path, status: 'modified', before: 'old\n', after: 'new\n', additions: 1, deletions: 1, truncated: false, reason: null }));
  window.__review = { calls: 0, fail: false, report: { runId: 'checkpoint-one', comparison: 'checkpoint-to-current', baselineStatus: 'available', files,
    recordedFiles: 3, comparedFiles: 3, unchangedFiles: 0, additions: 3, deletions: 3, countsExact: true, truncated: false,
    coverage: 'recorded-paths-only', limitation: '合成夹具', reason: null, reviewTargets: [] } };
  if (!window.__fixture) return;
  const fixture = window.__fixture, old = window.codeghostPost;
  fixture.emit = () => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
  window.codeghostPost = message => {
    if (message.type === 'inspect' && message.payload?.action === 'changes' && message.payload.runId) {
      window.__review.calls++; const error = window.__review.fail ? '合成读取失败' : ''; window.__review.fail = false;
      fixture.events([{ type: 'reply', id: message.id, data: { report: structuredClone(window.__review.report) }, error }]); return;
    }
    if (message.type === 'inspect' && message.payload?.action === 'diff') {
      fixture.events([{ type: 'reply', id: message.id, data: { file: structuredClone(files.find(file => file.path === message.payload.path)) } }]); return;
    }
    old(message);
  };
}
const options = await fixtureOptions('turn-output');
const files = await buildPcFixture(options, 'turn-output.browser.tsx',
  `(${interactionBackendFixture.toString()})();(${reviewFixture.toString()})();(${timelineControlsFixture.toString()})('pc');`);
await buildWebview(path.join(options.output, 'ide'), { sourcemap: true });
const ide = injectFixture(await readFile(path.join(options.output, 'ide/index.html'), 'utf8'),
  `${await ideBackendSource()}(${reviewFixture.toString()})();(${timelineControlsFixture.toString()})('ide');`, { nonce: true });
files.set('/ide.html', ide);
await serveFixture(options, files, { '/': '/pc.html', '/pc': '/pc.html', '/ide': '/ide.html' }, [
  '开始新轮', '流式思考 +1', '流式正文 +1', '执行阶段', '工具开始', '工具结束', '多工具并行', '工具失败',
  '子任务开始', '子任务结束', '请求停止', '确认停止', '迟到回执', '结束未验证', '失败结束', '待核对结束', '未知结束',
  '恢复历史', '恢复停止历史', '恢复失败历史', '恢复截断历史', '切换会话', '深色主题', '浅色主题', '新建对照窗口',
  '隐藏对话页', '返回对话页', '隐藏回复/卸载（PC）', '恢复回复/重挂（PC）',
]);
