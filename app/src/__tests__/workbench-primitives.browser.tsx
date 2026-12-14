import { useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { Switch } from '../components/ui/Switch';
import { Button } from '../components/ui/Button';
import { Select } from '../components/ui/Select';
import { I, IconSprite } from '../components/Icons';
import { ComposerFrame } from '../components/ComposerFrame';
import { ConversationSessionRow } from '../components/ConversationSessionRow';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { GitDiffPane } from '../components/GitDiffPane';
import { EmptyState } from '../components/ui/EmptyState';
import { resolveAppearance } from '../api/appearance';
import { useDialogFocus } from '../components/useDialogFocus';
import type { Session } from '../data/types';
import '../design.css';

const fixture: Session = { id: 'ui-fixture', title: '实现项目文件检索', status: 'done', badge: ['done', '完成'], model: 'fixture', time: '', meta: '', chips: [], files: [], messages: [] };
export function Dialog({ onClose }: { onClose: () => void }) {
  const ref = useDialogFocus<HTMLDivElement>(true, onClose);
  const [value, setValue] = useState('first');
  return <div role="dialog" aria-label="测试设置" ref={ref}><Select aria-label="弹窗选项" value={value} onChange={event => setValue(event.target.value)}><option value="first">第一项</option><option value="second">第二项</option></Select><button onClick={onClose}>关闭设置</button></div>;
}
export function Fixture() {
  const [theme, setTheme] = useState<'dark' | 'light' | 'custom'>('dark');
  const [selected, setSelected] = useState('');
  const [title, setTitle] = useState(fixture.title);
  const [dialog, setDialog] = useState(false);
  const [large, setLarge] = useState(false);
  const [checked, setChecked] = useState(false);
  const [changes, setChanges] = useState(0);
  return <div id="app" data-theme={theme} style={{ ...resolveAppearance({ themeMode: theme, themeColor: '#f6edff', accentColor: '#3ec6ff', textSize: large ? 'large' : 'standard' }), height: '100vh', overflow: 'auto', padding: 24 } as CSSProperties}>
    <IconSprite />
    <div><button onClick={() => setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'custom' : 'dark')}>切换主题</button><button onClick={() => setLarge(!large)}>切换字号</button><button onClick={() => setDialog(true)}>打开设置</button></div>
    <div className="cg-layout" style={{ display: 'grid', gridTemplateColumns: '240px minmax(0, 1fr) 300px', gap: 24, marginTop: 20, overflow: 'visible' }}>
      <aside className="sidebar"><ConversationSessionRow session={{ ...fixture, title }} active managing={false} selected={false} onSelect={() => undefined} onCheck={() => undefined} onManage={() => undefined} onRename={(_, next) => setTitle(next)} /></aside>
      <main><ResponseMarkdown text={'### 项目修改已完成\n\n可继续阅读与审查代码。\n\n```typescript\nconst answer: number = 42;\nconsole.log("<script>不会执行</script>");\n```'} />
        <ResponseMarkdown text={'```unknown\n<svg onload=alert(1)>\n```'} />
        <ComposerFrame archived={false}><div className="composer-box"><textarea id="chatInput" aria-label="任务输入" placeholder="给 CodeGhost 下达任务" /><div className="composer-tools"><button aria-label="附件"><I name="i-clip" /></button><span>选择模型</span></div></div></ComposerFrame>
        <GitDiffPane file={{ path: 'example.ts', status: 'modified', staged: false, unstaged: true }} workspacePath="" revision={0} text={'--- a/example.ts\n+++ b/example.ts\n@@ -10,2 +10,2 @@\n const same = 1;\n-const old = 2;\n+const next = 3;'} hunks={[]} loading={false} error="" warning="" busy={false} hunkBusy={false} onAccept={() => undefined} onReject={() => undefined} onHunk={() => undefined} onRetry={() => undefined} />
      </main>
      <aside><form onSubmit={event => { event.preventDefault(); throw Error('普通控件不能提交表单'); }}><Switch aria-label="测试开关" checked={checked} onCheckedChange={next => { setChecked(next); setChanges(count => count + 1); }} /><Switch aria-label="禁用开关" disabled checked /><Button onClick={() => { setChecked(false); }}>重置开关</Button><Button disabled>禁用按钮</Button><span data-switch-changes={changes} /></form><label>比较基准<Select aria-label="自定义比较基准" value={selected} onChange={event => setSelected(event.target.value)}><option value="">选择任务</option><option value="task">任务快照</option><option value="disabled" disabled>不可用任务</option><option value="git">Git 全部改动</option></Select></label><output aria-label="选择结果">{selected || '未选择'}</output><Select aria-label="禁用选项" disabled value="task"><option value="task">已锁定</option></Select><EmptyState title="暂无关联的任务快照" detail="完成任务后可在这里审查文件。" /></aside>
    </div>{dialog && <Dialog onClose={() => setDialog(false)} />}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
