import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ResourceFilePreview } from '../components/ResourceFilePreview';
import { FileDifference } from '../components/TaskFileDifference';
import { GitDiffPane } from '../components/GitDiffPane';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { DEFAULT_APPEARANCE, resolveAppearance, type AppearanceOptions } from '../api/appearance';
import { fileSyntaxLanguage } from '../api/syntaxLanguage';
import '../design.css';
import '../globals.css';
import '../components/task-changes.css';
import '../components/review-file-window.css';
import '../components/appearance-settings.css';

const samples: Record<string, string> = {
  'composer.json': '{\n  "name": "demo",\n  "require": { "php": "^8.3" },\n  "ready": true,\n  "count": 42\n}\n',
  'index.js': '// 注释\nexport const message = "hello";\n',
  'index.ts': 'interface User { name: string }\nexport const user: User = {name: "hello"};\n',
  'main.py': '# 注释\ndef run():\n  return "hello"\n',
  'Main.java': '// 注释\npublic class Main { String name = "hello"; }\n',
  'query.sql': '-- 注释\nSELECT name FROM users WHERE id = 42;\n',
  'index.html': '<!-- 注释 -->\n<main id="app">hello</main>\n',
  'index.css': '/* 注释 */\n.app { color: red; width: 42px; }\n',
  'README.md': '# Title\n**hello** and `code`\n',
  'index.php': '<?php // 注释\necho "hello";\n',
  'config.yaml': '# 注释\nname: hello\ncount: 42\n',
  'init.bat': '@echo off\nrem startup comment\nset name="hello"\necho %name%\n',
  'setup.cmd': '@echo off\nif exist app.exe echo "ready"\n',
  gii: '#!/usr/bin/env php\n<?php echo "hello";\n',
  'unknown.xyz': '<script>window.unsafeExecuted=true</script>\n未知格式🙂',
};
const before = 'const name = "old🙂", count = 42;\n', after = 'const name = "new🙃", count = 45;\n';
export function App() {
  const [path, setPath] = useState('composer.json'), [theme, setTheme] = useState<AppearanceOptions['codeTheme']>('github');
  const [skin, setSkin] = useState<'dark' | 'light'>('dark'), [source, setSource] = useState(false);
  return <div id="app" data-theme={skin} style={{ minHeight: '100vh', padding: 16,
    ...resolveAppearance({ themeMode: skin, accentColor: '#3ec6ff', themeColor: '#09090b', appearance: { ...DEFAULT_APPEARANCE, codeTheme: theme } }) }}>
    <nav style={{ display: 'flex', gap: 10, paddingBottom: 16 }}>
      <select aria-label="文件样例" value={path} onChange={event => { setPath(event.target.value); setSource(false); }}>{Object.keys(samples).map(name => <option key={name}>{name}</option>)}</select>
      <select aria-label="代码主题" value={theme} onChange={event => setTheme(event.target.value as typeof theme)}>{['github', 'one-dark', 'dracula'].map(name => <option key={name}>{name}</option>)}</select>
      <button onClick={() => setSkin(value => value === 'dark' ? 'light' : 'dark')}>切换主题</button>
      <button onClick={() => setSource(value => !value)}>消息代码</button>
    </nav>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
      <section style={{ display: 'flex', flexDirection: 'column', minWidth: 0, height: 620 }} aria-label="右侧文件预览">
        <h3>{path}</h3>
        {source ? <ResponseMarkdown text={'```' + fileSyntaxLanguage(path, samples[path]) + '\n' + samples[path] + '```'} />
          : <ResourceFilePreview key={path} path={path} loadPage={async () => ({ text: samples[path], offset: 0, next: null,
            totalBytes: new TextEncoder().encode(samples[path]).length, revision: 'a'.repeat(64) })} />}
      </section>
      <section style={{ minWidth: 0 }}>
        <h3>任务差异</h3><FileDifference file={{ path: 'index.ts', before, after, additions: 1, deletions: 1, status: 'modified', truncated: false, reason: null }} />
        <h3>Git差异</h3><GitDiffPane file={{ path: 'index.ts', status: 'modified', staged: false, unstaged: true }}
          workspacePath="C:/synthetic" revision={0} text={'@@ -1 +1 @@\n-' + before + '+' + after} hunks={[]}
          loading={false} error="" warning="" busy={false} hunkBusy={false} onAccept={() => {}} onReject={() => {}} onHunk={() => {}} onRetry={() => {}} />
      </section>
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
