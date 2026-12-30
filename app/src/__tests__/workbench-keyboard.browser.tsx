import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ExecutionModeMenu } from '../components/ExecutionModeMenu';
import { ContextMenu, type ContextMenuPosition } from '../components/ContextMenu';
import { PromptEnhancer } from '../components/PromptEnhancer';
import { PromptEnhancementSettingsCard } from '../components/PromptEnhancementSettings';
import '../components/composer-shared.css';

export function KeyboardFixture() {
  const [wish, setWish] = useState(false);
  const [mode, setMode] = useState('plan');
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const [draft, setDraft] = useState('合成需求');
  const [loadFailure, setLoadFailure] = useState(false);
  const [saveFailure, setSaveFailure] = useState(false);
  const [configure, setConfigure] = useState(false);
  const [settings, setSettings] = useState({ template: '{{prompt}}' });
  return <main><ExecutionModeMenu value={mode} wish={wish} onChange={id => id === 'wish' ? setWish(!wish) : setMode(id)} />
    <button onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}>右键目标</button>
    <ContextMenu position={menu} onClose={() => setMenu(null)} label="键盘菜单">
      <input aria-label="菜单中的文本" /><button role="menuitem" onClick={() => setMenu(null)}>完成菜单操作</button>
    </ContextMenu>
    <label>原始需求<input value={draft} onChange={event => setDraft(event.target.value)} /></label>
    <button onClick={() => setLoadFailure(value => !value)}>切换读取失败</button>
    <button onClick={() => setSaveFailure(value => !value)}>切换保存失败</button>
    <PromptEnhancer draft={draft} onChange={setDraft} loadSettings={async () => {
      if (loadFailure) throw '合成非Error读取失败'; return settings;
    }} onConfigure={() => setConfigure(true)} />
    {configure && <><PromptEnhancementSettingsCard providers={[]} value={settings} saveSettings={async next => {
      if (saveFailure) throw '合成非Error保存失败'; setSettings(next); return next;
    }} /><button onClick={() => setConfigure(false)}>返回输入</button></>}
  </main>;
}
createRoot(document.getElementById('app')!).render(<KeyboardFixture />);
