import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PromptEnhancer } from '../components/PromptEnhancer';
import { PromptEnhancementSettingsCard } from '../components/PromptEnhancementSettings';
import { ResourceFilePreview } from '../components/ResourceFilePreview';
import { enhancementSettingsIdentity, type PromptEnhancementSettings } from '../api/promptEnhancementSettings';
import '../ideWorkbench/workbench.css';

const markdown = '# 项目说明\n\n这是**加粗内容**。\n\n|类型|状态|\n|---|---|\n|Markdown|已渲染|\n\n```ts\nconst ready = true;\n```\n\n'
  + '<script>window.__unsafeExecuted=true</script>\n\n![外部图片](https://image.invalid/private.png)\n\n![本地图片](images/demo.png)';
const longFile = new TextEncoder().encode('# T007 人工验收\n\n' + ('## 验收入口\n\n**封存核对** ' + '多轮检查结果'.repeat(24) + '\n\n').repeat(3000) + '# 全文结束\n');
export function Fixture() {
  const [draft, setDraft] = useState('请核对当前需求');
  const [settings, setSettings] = useState<PromptEnhancementSettings>({ template: '目标：{{prompt}}' });
  const current = useRef(settings); useEffect(() => { current.current = settings; }, [settings]);
  const [configure, setConfigure] = useState(false), [path, setPath] = useState('docs/demo.md');
  const [revision, setRevision] = useState(0);
  const controls = useRef({ calls: 0, opens: 0, reads: 0, images: 0, hold: false, fail: false, large: false, badRevision: false,
    release: () => {}, setDraft, refresh: () => setRevision(value => value + 1), getSettings: () => current.current });
  useEffect(() => { Object.assign(window, { __previewFixture: controls.current }); }, []);
  return <main style={{ padding: 20, height: '100%', overflow: 'auto' }}>
    <h1>共享增强与轻量预览</h1><label>任务输入<textarea aria-label="任务输入" value={draft} onChange={event => setDraft(event.target.value)} /></label>
    <PromptEnhancer draft={draft} onChange={setDraft} loadSettings={async () => current.current}
      providerName={() => '合成供应商'} onConfigure={() => setConfigure(true)} generate={async input => {
        controls.current.calls++;
        if (controls.current.hold) await new Promise<void>(resolve => { controls.current.release = resolve; });
        input.signal?.throwIfAborted(); if (controls.current.fail) throw Error('增强服务暂不可用');
        return { text: '增强版本：明确目标并独立验证。', model: current.current.model };
      }} />
    {configure && <><PromptEnhancementSettingsCard value={settings} providers={[{ id: 'fixture', name: '合成供应商', enabled: true,
      hasKey: true, models: [{ id: 'main-model' }, { id: 'enhance-model' }] }]} saveSettings={async (next, expected) => {
        if (enhancementSettingsIdentity(expected) !== enhancementSettingsIdentity(current.current)) throw Error('并发更新');
        setSettings(next); return next;
      }} /><button onClick={() => setConfigure(false)}>返回输入区</button></>}
    <nav style={{ display: 'flex', gap: 12, padding: '20px 0' }}><button onClick={() => setPath('docs/demo.md')}>Markdown文件</button>
      <button onClick={() => setPath('report.docx')}>Office文件</button><button onClick={() => setPath('src/demo.ts')}>代码文件</button></nav>
    <section style={{ height: 560, border: '1px solid var(--hairline)' }}><ResourceFilePreview key={path + revision} path={path}
      onOpenExternal={async () => { controls.current.opens++; }} loadImage={async () => {
        controls.current.images++; return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      }} loadPage={async request => {
        controls.current.reads++; const text = path.endsWith('.md') ? markdown : 'const file = true;';
        if (controls.current.large && path.endsWith('.md')) {
          const start = request.offset;
          let end = Math.min(start + 32768, longFile.length);
          while (end < longFile.length && (longFile[end] & 192) === 128) end--;
          return { text: new TextDecoder().decode(longFile.subarray(start, end)), offset: start,
            next: end < longFile.length ? end : null, totalBytes: longFile.length, revision: 'a'.repeat(64) };
        }
        const bytes = new TextEncoder().encode(text).length;
        return { text, offset: request.offset, next: controls.current.large ? bytes : null,
          totalBytes: controls.current.large ? 1_000_000 : bytes, revision: controls.current.badRevision ? 'bad' : 'a'.repeat(64) };
      }} /></section>
  </main>;
}
createRoot(document.getElementById('app')!).render(<Fixture />);
