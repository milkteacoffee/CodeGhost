import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ModalSettings } from '../components/Modals';
import { IconSprite } from '../components/Icons';
import { ProjectLanguageStatus } from '../components/LanguageSupportSettings';
import { initialState } from '../store/store';
import { hydratePersistentKv } from '../api/persistentKv';
import { getAgentSettings, saveAgentSettings } from '../api/agentSettings';
import '../design.css';

const host = document.createElement('div');
host.id = 'app';
host.dataset.theme = 'dark';
document.body.append(host);
export function Fixture() {
  const [workspace, setWorkspace] = useState('D:/fixture/one');
  const [modal, setModal] = useState(true);
  initialState.workspacePath = workspace;
  Object.assign(window, { __componentView: { setWorkspace, setModal, settings: getAgentSettings,
    update: (patch: Parameters<typeof saveAgentSettings>[0]) => saveAgentSettings({ ...getAgentSettings(), ...patch }) } });
  return <><IconSprite />{modal ? <ModalSettings /> : <main style={{ padding: 24, height: '100vh', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' }}>
    <h1>项目组件状态 · 合成数据</h1>
    <div style={{ marginTop: 'auto', alignSelf: 'center', width: 'min(960px, 100%)', padding: 16, border: '1px solid var(--hairline-2)', borderRadius: 12 }}>
    <p>合成输入区 · 不发送消息或调用模型</p><div style={{ display: 'flex', justifyContent: 'flex-end' }}>
    <ProjectLanguageStatus workspacePath={workspace} index={{ workspace_path: workspace, files: 3, symbols: 2, changed_files: 0,
      last_updated_ms: 1, languages: [{ language: 'Java', support: 'exact', files: 1, symbols: 2, heuristic_files: 0, limited_files: 0 },
        { language: 'Shell', support: 'heuristic', files: 1, symbols: 0, heuristic_files: 1, limited_files: 0 },
        { language: '其他 .bat', support: 'heuristic', files: 1, symbols: 0, heuristic_files: 1, limited_files: 0 }] }} /></div></div>
  </main>}</>;
}
await hydratePersistentKv();
createRoot(host).render(<Fixture />);
