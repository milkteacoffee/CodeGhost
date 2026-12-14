import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../design.css';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { TaskArtifacts } from '../components/TaskArtifacts';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { FunctionHelp } from '../components/FunctionHelp';
import { Tooltip } from '../components/Tooltip';
import { GenerationSettings } from '../components/GenerationSettings';
import type { TaskArtifact } from '../api/artifacts';
import type { RunActivity } from '../api/agentActivity';
import { setSandboxStatusCache } from '../api/sandboxState';

setSandboxStatusCache({ available: false, enabled: false, reason: '浏览器语义 fixture', capability_note: '仅本地合成状态', failure_policy: 'refuse' });

const markdown = [
  '## 浏览器语义回归',
  '',
  '正文样本包含 **强调内容**、*次要斜体*、`inlineCode()` 和 [安全链接](https://example.invalid/docs)。',
  '',
  '> 引用内容应作为次要信息显示。',
  '',
  '```js',
  'const example = "<script>这是代码文本</script>";',
  'console.log(example);',
  '```',
  '',
  '[![成功图片](https://semantic-images.invalid/success.png)](https://example.invalid/image-source)',
  '',
  '![失败图片](https://semantic-images.invalid/failure.png)',
  '',
  '![HTTP图片](http://semantic-images.invalid/insecure.png)',
  '',
  '[危险脚本](javascript:alert%281%29) [危险数据](data:text/html;base64,PHNjcmlwdD4=) [危险协议](vbscript:msgbox%281%29)',
  '',
  '<script>window.__semanticAttack.push("script")</script>',
  '<img src="https://semantic-images.invalid/injected.png" onerror="window.__semanticAttack.push(\'onerror\')">',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<a href="javascript:alert(1)" onclick="window.__semanticAttack.push(\'onclick\')">原始HTML</a>',
].join('\n');

const activeActivity = {
  runId: 1, workspacePath: 'D:/semantic-fixture', phase: 'coding', detail: '正在写入 src/Sorts.java', file: 'src/Sorts.java',
  ended: false, startedAt: Date.now() - 1200, updatedAt: Date.now(), completedTools: 1, omittedEntries: 0, failedTools: 0, blockedTools: 0,
  entries: [{ id: 1, kind: 'tool', phase: 'coding', label: '写入文件', tool: 'write_file', file: 'src/Sorts.java', status: 'running', startedAt: Date.now() - 800 }],
} as const;

const artifacts: TaskArtifact[] = [
  { id: 'semantic-java', kind: 'change', status: 'ok', title: 'src/Sorts.java', path: 'src/Sorts.java', detail: '写入', preview: 'text' },
  { id: 'semantic-long-path', kind: 'change', status: 'ok', title: `src/fixtures/${'very-long-generated-package-name/'.repeat(4)}Sorts.java`, path: `src/fixtures/${'very-long-generated-package-name/'.repeat(4)}Sorts.java`, detail: '写入', preview: 'text' },
  { id: 'semantic-failed-attempt', kind: 'attempt', status: 'failed', title: 'src/fixtures/Locked.java', path: 'src/fixtures/Locked.java', detail: '写入 · 需检查' },
  { id: 'semantic-verification', kind: 'verification', status: 'ok', title: 'javac Sorts.java', detail: '通过 · 退出码 0' },
  {
    id: 'semantic-image', kind: 'change', status: 'ok', title: '生成图片', path: 'fixtures/semantic-image.png', preview: 'image',
    generated: { path: 'fixtures/semantic-image.png', kind: 'image', mime: 'image/png', bytes: 2048, sha256: '0'.repeat(64), dimensions: { width: 64, height: 32 }, endpointId: 'fixture-only', model: 'fixture-image', prompt: '本地合成记录，不代表真实生成', cost: 0.125, currency: 'CNY', costBasis: 'configured-estimate' },
  },
  {
    id: 'semantic-audio', kind: 'change', status: 'ok', title: '生成音频', path: 'fixtures/semantic-audio.wav', preview: 'audio',
    generated: { path: 'fixtures/semantic-audio.wav', kind: 'audio-speech', mime: 'audio/wav', bytes: 4096, sha256: '1'.repeat(64), durationMs: 2500, endpointId: 'fixture-only', model: 'fixture-audio', prompt: '本地合成记录，不代表真实生成', cost: 0.02, currency: 'USD', costBasis: 'configured-estimate' },
  },
  {
    id: 'semantic-video', kind: 'change', status: 'ok', title: '生成视频', path: 'fixtures/semantic-video.mp4', preview: 'none',
    generated: { path: 'fixtures/semantic-video.mp4', kind: 'video', mime: 'video/mp4', bytes: 8192, sha256: '2'.repeat(64), durationMs: 5000, endpointId: 'fixture-only', model: 'fixture-video', prompt: '本地合成记录，不代表真实生成', costBasis: 'unknown' },
  },
];

export function SemanticFixture() {
  const [disabled, setDisabled] = useState(false);
  const [clicks, setClicks] = useState(0);
  useEffect(() => {
    document.getElementById('semantic-fixture')?.setAttribute('data-ready', 'true');
  }, []);
  return <>
    <FunctionHelp />
    <main id="semantic-fixture" aria-label="真实组件浏览器回归">
      <header className="semantic-header">
        <h1>CodeGhost · 语义回归 fixture</h1>
        <p>仅验证真实组件的呈现与交互；素材记录为本地合成数据。</p>
      </header>
      <div className="semantic-layout">
        <div className="semantic-column">
          <section id="markdown-fixture" aria-label="Markdown 样本"><ResponseMarkdown text={markdown} /></section>
          <section id="artifacts-fixture"><TaskArtifacts artifacts={artifacts} workspacePath="D:/semantic-fixture" /><div className="task-checkpoint-bar checkpoint-bar" data-testid="checkpoint-layout-fixture"><span className="checkpoint-note">可撤销快照：1 个目标 · 修改前备份 0 B</span><button className="btn ghost" type="button">恢复已记录文件</button></div><div className="composer" data-testid="composer-layout-fixture"><div className="composer-box">输入区域</div></div></section>
          <section id="activity-fixture"><DevelopmentActivity activity={activeActivity as unknown as RunActivity} thinking="" /></section>
          <section id="interaction-fixture" className="semantic-panel" aria-label="帮助交互样本">
            <h2>帮助交互</h2>
            <div className="semantic-actions">
              <Tooltip label="显式普通按钮" description="普通按钮的唯一帮助说明。" shortcut="Ctrl+Enter">
                <button id="explicit-normal" type="button" title="应移除的显式原生标题" aria-describedby="explicit-description" disabled={disabled} onClick={() => setClicks(value => value + 1)}>普通按钮</button>
              </Tooltip>
              <Tooltip label="显式禁用按钮" description="禁用按钮仍能显示原因。" status="disabled">
                <button id="explicit-disabled" type="button" disabled title="应移除的禁用原生标题" aria-describedby="disabled-description" onClick={() => setClicks(value => value + 100)}>禁用按钮</button>
              </Tooltip>
              <button id="toggle-disabled" type="button" onClick={() => setDisabled(value => !value)}>切换普通按钮禁用</button>
              <output id="explicit-clicks">{clicks}</output>
            </div>
            <span id="explicit-description" hidden>原有显式说明</span>
            <span id="disabled-description" hidden>原有禁用说明</span>
            <div id="field-container" className="field" title="祖先原生标题">
              <label htmlFor="help-input">字段说明</label>
              <input id="help-input" data-help="只展示规则说明，不展示输入值。" title="字段原生标题" aria-describedby="field-description" defaultValue="SEMANTIC_INPUT_PRIVATE_612" placeholder="填写本地样例" required minLength={2} />
              <span id="field-description">保留原有描述<span contentEditable suppressContentEditableWarning>SEMANTIC_EDITABLE_PRIVATE_913</span></span>
              <p className="hint">附近帮助规则<textarea aria-label="嵌套隐私内容" defaultValue="SEMANTIC_NESTED_PRIVATE_714" /></p>
            </div>
            <div className="field"><label htmlFor="help-password">密码说明</label><input id="help-password" type="password" data-help="本地密码字段帮助。" defaultValue="SEMANTIC_PASSWORD_PRIVATE_815" /></div>
            <div className="field"><label htmlFor="help-textarea">多行说明</label><textarea id="help-textarea" data-help="本地多行字段帮助。" defaultValue="SEMANTIC_TEXTAREA_PRIVATE_816" /></div>
            <div className="field"><label htmlFor="help-select">选择说明</label><select id="help-select" data-help="本地下拉字段帮助。" defaultValue="secret"><option value="secret">SEMANTIC_OPTION_PRIVATE_817</option><option value="other">另一个选项</option></select></div>
            <button id="native-title" type="button" title="原生标题帮助" aria-describedby="native-description">原生 title 按钮</button>
            <span id="native-description" hidden>原生按钮已有说明</span>
            <details id="help-details"><summary id="help-summary">帮助折叠区</summary><input id="details-input" aria-label="折叠区字段" data-help="关闭折叠区时应移除气泡。" defaultValue="SEMANTIC_DETAILS_PRIVATE_818" /></details>
          </section>
        </div>
        <section id="settings-fixture" className="semantic-panel" aria-label="生成设置样本"><GenerationSettings /></section>
      </div>
    </main>
    <div id="edge-fixture" hidden>
      <Tooltip label="左上边缘帮助" description={'边缘长说明 / ' + 'long-unbroken-token-'.repeat(16)} placement="top"><button id="edge-top" type="button">左上边缘</button></Tooltip>
      <Tooltip label="右下边缘帮助" description={'另一处长说明 / ' + 'very-long-token-'.repeat(18)} placement="bottom"><button id="edge-bottom" type="button">右下边缘</button></Tooltip>
    </div>
  </>;
}

const style = document.createElement('style');
// 仅布置 fixture 外壳，真实组件内部的颜色、宽度和气泡样式全部来自产品 CSS。
style.textContent = `
  #semantic-fixture { flex: 1; min-height: 0; overflow: auto; padding: 24px; }
  .semantic-header { margin-bottom: 20px; }
  .semantic-header h1 { font-size: 20px; margin-bottom: 8px; }
  .semantic-header p { color: var(--ink-3); font-size: 12px; }
  .semantic-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; align-items: start; }
  .semantic-column { display: contents; }
  #artifacts-fixture { display: flex; flex-direction: column; min-width: 0; }
  #settings-fixture { min-width: 0; }
  @media (max-width: 560px) { #semantic-fixture { padding: 16px; } .semantic-layout { gap: 16px; } }
  .semantic-panel { min-width: 0; padding: 16px; border: 1px solid var(--hairline); border-radius: var(--r-md); }
  #interaction-fixture h2 { font-size: 15px; margin-bottom: 12px; }
  .semantic-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 16px; }
  #interaction-fixture .field { display: grid; gap: 6px; margin: 12px 0; }
  #interaction-fixture .field > :is(input,textarea,select), #details-input { min-width: 0; width: 100%; }
  #edge-top { position: fixed; left: 2px; top: 2px; }
  #edge-bottom { position: fixed; right: 2px; bottom: 2px; }
`;
document.head.append(style);
const app = document.getElementById('app');
if (!app) throw new Error('测试 HTML 缺少 #app');
createRoot(app).render(<StrictMode><SemanticFixture /></StrictMode>);
