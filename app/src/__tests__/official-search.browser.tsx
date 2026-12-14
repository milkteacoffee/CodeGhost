import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getAgentSettings, saveAgentSettings, type AgentSettings } from '../api/agentSettings';
import { SearchSettings } from '../components/SearchSettings';
import '../design.css';
import '../components/settings-shell.css';

export function Fixture() {
  const [settings, setSettings] = useState(getAgentSettings);
  const onChange = (patch: Partial<AgentSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveAgentSettings(next);
  };
  return <div className="modal modal-settings" style={{ position: 'relative', margin: '40px auto', padding: 24 }}>
    <SearchSettings settings={settings} onChange={onChange} />
  </div>;
}

const host = document.createElement('div');
host.id = 'app'; host.dataset.theme = 'dark'; document.body.append(host);
createRoot(host).render(<Fixture />);
