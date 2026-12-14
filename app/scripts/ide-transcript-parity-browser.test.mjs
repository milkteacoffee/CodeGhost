import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';
import { fixtureOptions, ideBackendSource, injectFixture, serveFixture, timelineControlsFixture } from './timeline-fixture-server.mjs';

const code = 'const result: number = 42;\n';
const markdown = '# 完整结论\n\n```ts\n' + code + '```\n\n```java\nclass Result { int value = 42; }\n```\n\n|名称|结果|\n|---|---|\n|验证|未独立验证|\n\n![成果](artifacts/result.png)\n\n![图标](artifacts/icon.svg)\n\n[外部资料](https://external.test/docs)\n\n[不安全链接](javascript:alert%281%29)';

function supplement(markdown) {
  const fixture = window.__fixture, old = window.codeghostPost;
  fixture.emit = () => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
  const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 8;
  fixture.png = canvas.toDataURL('image/png').split(',')[1];
  window.codeghostPost = message => {
    const reply = data => fixture.events([{ type: 'reply', id: message.id, data }]);
    if (message.type === 'send') {
      fixture.snapshot.running = true; fixture.events([{ type: 'turn', text: message.text }]); fixture.emit(); reply({}); return;
    }
    if (message.type === 'refresh') {
      fixture.calls.push(message); if (fixture.history) fixture.events([{ type: 'history', data: fixture.history }]); return;
    }
    if (message.type === 'approval') {
      fixture.calls.push(message); fixture.events([{ type: 'tool', stepId: 2, tool: 'write_file', preview: 'icon.svg',
        success: message.value !== 'reject', summary: message.value === 'reject' ? '用户拒绝' : '已写入' }]); return;
    }
    if (message.type === 'inspect' && message.payload?.action === 'imageResource') {
      fixture.calls.push(message);
      const svg = message.payload.path.endsWith('.svg');
      const content = svg ? btoa('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" onload="window.__svgExecuted=true"><script>window.__svgExecuted=true</script><image href="https://external.test/pixel"/><path fill="red" d="M0 0h16v16H0z"/></svg>') : fixture.png;
      reply({ mime: svg ? 'image/svg+xml' : 'image/png', content, digest: 'resource', total: content.length, next: null }); return;
    }
    old(message);
  };
  window.addEventListener('DOMContentLoaded', () => {
    const mount = () => {
      const bar = document.getElementById('timeline-visible-controls'); if (!bar) { requestAnimationFrame(mount); return; }
      const button = (label, run) => { const element = document.createElement('button'); element.type = 'button'; element.textContent = label; element.onclick = run;
        element.style.cssText = 'border:1px solid #667085;padding:3px 7px;border-radius:4px;color:inherit;background:transparent;'; bar.append(element); };
      button('授权安全样本', () => {
        window.__timelineControls.begin();
        fixture.events([{ type: 'thinking', mode: 'replace', text: '先读取项目。然后校验结果。' },
          { type: 'activity', stepId: 1, tool: 'read_file', preview: 'src/main.java', startedAt: Date.now() },
          { type: 'tool', stepId: 1, tool: 'read_file', success: true, preview: 'src/main.java', summary: '读取完成', finishedAt: Date.now() },
          { type: 'activity', stepId: 2, tool: 'write_file', preview: 'icon.svg', startedAt: Date.now() },
          { type: 'approval', approvalId: 'approve-one', summary: '创建独立图标文件', preview: 'icon.svg', sessionEligible: true }]);
      });
      button('安全资源结论', () => {
        fixture.events([{ type: 'text', mode: 'replace', text: '# 完整' }, { type: 'text', mode: 'replace', text: markdown },
          { type: 'result', success: true, text: markdown, finishedAt: Date.now() }, { type: 'finished', success: true }]);
        fixture.snapshot.running = false; fixture.emit();
      });
      button('恢复资源历史', () => {
        fixture.history = { sessionId: 'parity', revision: 'saved', before: null, messages: [
          { role: 'user', text: '检查项目并展示代码与资源', sourceIndex: 0, messageId: 'parity-request' },
          { role: 'thinking', text: '先读取项目。然后校验结果。', sourceIndex: 1 },
          { role: 'tool-history', text: 'read_file：成功', sourceIndex: 2, tools: [
            { id: 'saved-tool', name: 'read_file', preview: 'src/main.java', summary: '完成', success: true },
            { id: '2', name: 'exec_command', preview: 'node --test', summary: '工具回执已返回', success: true } ] },
          { role: 'assistant', text: markdown, sourceIndex: 3, messageId: 'parity-response', phase: 'attention' },
        ] };
        fixture.snapshot.running = false; fixture.emit(); fixture.events([{ type: 'history', data: fixture.history }]);
      });
      button('停止超时 Markdown', () => {
        const text = '已停止本轮执行：等待操作确认已超时，尚未获得授权。\n\n工具回执已确认成功 1 项操作。\n\n### 暂停前的回复\n\n' + markdown;
        fixture.events([{ type: 'result', status: 'stopped', cancelled: true, success: false, text }]); fixture.snapshot.running = false; fixture.emit();
      });
      const note = document.createElement('span'); note.textContent = '安全样本保留PNG、含脚本/外链SVG和不安全链接；仅按需预览。外部访问受CSP阻断。'; bar.append(note);
    };
    mount();
  }, { once: true });
}
const options = await fixtureOptions('ide-transcript-parity');
await buildWebview(path.join(options.output, 'ide'), { sourcemap: true });
const ide = injectFixture(await readFile(path.join(options.output, 'ide/index.html'), 'utf8'),
  `${await ideBackendSource()}(${supplement.toString()})(${JSON.stringify(markdown)});(${timelineControlsFixture.toString()})('ide');`, { nonce: true });
const files = new Map([['/ide.html', ide]]);
await serveFixture(options, files, { '/': '/ide.html', '/ide': '/ide.html' }, [
  '开始新轮', '流式思考 +1', '流式正文 +1', '执行阶段', '工具开始', '工具结束', '多工具并行', '工具失败',
  '子任务开始', '子任务结束', '请求停止', '确认停止', '迟到回执', '结束未验证', '失败结束', '待核对结束', '未知结束',
  '恢复历史', '恢复停止历史', '恢复失败历史', '恢复截断历史', '切换会话', '深色主题', '浅色主题', '新建对照窗口',
  '隐藏对话页', '返回对话页', '授权安全样本', '安全资源结论', '恢复资源历史', '停止超时 Markdown',
]);
