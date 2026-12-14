import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TaskArtifacts } from '../components/TaskArtifacts';
import type { TaskArtifact } from '../api/artifacts';
import '../design.css';

const calls: Array<{ command: string; args: unknown }> = [];
let settle: ((value: 'opened' | 'cancelled') => void) | undefined;
let refreshCalls: (() => void) | undefined;
(window as any).__TAURI_INTERNALS__ = {
  invoke(command: string, args: unknown) {
    calls.push({ command, args });
    refreshCalls?.();
    if (command === 'read_file') return Promise.resolve({ success: true, data: 'public class Sorts { }' });
    if (command === 'open_local_preview_url') return Promise.resolve();
    return new Promise(resolve => { settle = resolve; });
  },
};

const artifact = (path: string, preview?: TaskArtifact['preview']): TaskArtifact => ({ id: path, kind: 'change', title: path, path, status: 'ok', preview });
const cases: Record<string, TaskArtifact[]> = {
  Java: [artifact('src/Sorts.java', 'text')],
  PDF: [artifact('docs/report.pdf')],
  HTML: [artifact('index.html', 'html')],
  EXE: [artifact('program.exe')],
};

export function Fixture() {
  const [scenario, setScenario] = useState('Java');
  const [workspace, setWorkspace] = useState('D:/fixture-one');
  const [disabled, setDisabled] = useState(false);
  const [, update] = useState(0);
  refreshCalls = () => update(value => value + 1);
  const finish = (outcome: 'opened' | 'cancelled') => { settle?.(outcome); settle = undefined; };
  return <main style={{ maxWidth: 760, padding: 24, margin: '0 auto' }}>
    <h1>Artifact open interaction fixture</h1>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
      {Object.keys(cases).map(name => <button className="btn" key={name} onClick={() => setScenario(name)}>{name} fixture</button>)}
      <button className="btn" onClick={() => setWorkspace(value => value === 'D:/fixture-one' ? 'D:/fixture-two' : 'D:/fixture-one')}>Switch workspace</button>
      <button className="btn" onClick={() => setDisabled(value => !value)}>Toggle disabled</button>
      <button className="btn" onClick={() => finish('cancelled')}>Cancel mock chooser</button>
      <button className="btn" onClick={() => finish('opened')}>Resolve mock open</button>
    </div>
    <p>Current workspace: {workspace}</p>
    <TaskArtifacts artifacts={cases[scenario]} workspacePath={workspace} completion={{ disabled, undoDisabled: true, undoReason: 'fixture', onUndo() {}, onContinue() {} }} />
    <pre aria-label="Native bridge calls">{JSON.stringify(calls, null, 2)}</pre>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
