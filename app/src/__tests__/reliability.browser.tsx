import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../design.css';
import '../globals.css';
import { VerificationEvidence } from '../components/VerificationEvidence';
import { TaskResultDetails } from '../components/TaskResultDetails';
import { ReviewVerification } from '../components/ReviewVerification';
import { DraftRecoveryNotice } from '../components/DraftRecoveryNotice';
import { useComposerDraft } from '../components/useComposerDraft';
import { FailureUsageSummary } from '../components/FailureUsageSummary';
import { COMPOSER_DRAFTS_KEY } from '../api/composerDrafts';

const baseline = { fingerprint: 'a'.repeat(64), files: 3, scope: 'non-ignored-workspace' as const, capturedAt: 123 };
let fingerprint = baseline.fingerprint;
const control = window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string) => Promise<unknown> }; reliability: { changeVersion: () => void } };
control.__TAURI_INTERNALS__ = { invoke: async cmd => {
  if (cmd === 'workspace_code_version') return { ...baseline, fingerprint };
  throw new Error(`Unexpected fixture IPC: ${cmd}`);
} };
control.reliability = { changeVersion: () => { fingerprint = 'b'.repeat(64); window.dispatchEvent(new Event('focus')); } };
if (localStorage.getItem(COMPOSER_DRAFTS_KEY) === null) localStorage.setItem(COMPOSER_DRAFTS_KEY, JSON.stringify({ version: 1, entries: [
  { key: 'work:one', text: '需要保护的历史草稿', savedAt: Date.now() - 900000, revision: 'seed' },
] }));

export function Fixture() {
  const [text, setText] = useState('');
  const [session, setSession] = useState('one');
  const [theme, setTheme] = useState('dark');
  const draft = useComposerDraft(`work:${session}`, text, true);
  const verification = { status: 'passed' as const, command: 'npm test', attempts: 1, exitCode: 0, codeVersion: baseline };
  return <div id="app" data-theme={theme} style={{ display: 'block', width: '100%', minHeight: '100vh', background: 'var(--canvas)', color: 'var(--ink)', padding: 32, boxSizing: 'border-box' }}>
    <main style={{ width: '100%', maxWidth: 1024, margin: '0 auto' }}>
      <h1 style={{ fontSize: 24 }}>CodeGhost · 验证与续办</h1>
      <p style={{ color: 'var(--ink-3)' }}>隔离的合成场景，不访问个人会话或供应商。</p>
      <button type="button" id="theme" onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}>切换主题</button>
      <section style={{ marginBlock: 24 }}><h2>执行记录</h2><VerificationEvidence verification={verification} workspacePath="C:/qa/reliability" onPrepare={() => {}} /></section>
      <TaskResultDetails message={{ t: 'text', text: '检查已执行', verification, usage: { inputTokens: 1, outputTokens: 1 } }} workspacePath="C:/qa/reliability" onPrepare={() => {}} followupReason={() => undefined}>{() => <span>合成执行详情</span>}</TaskResultDetails>
      <section style={{ marginBlock: 24 }}><h2>变更审查</h2><ReviewVerification verification={verification} workspacePath="C:/qa/reliability" /></section>
      <section style={{ marginBlock: 24 }}><h2>用量</h2><FailureUsageSummary value={{ cost: .023, unknownRequests: 2, retryRequests: 2 }} /></section>
      <section style={{ position: 'relative', marginTop: 32 }}>
        {draft.candidate && <DraftRecoveryNotice savedAt={draft.candidate.savedAt} restoreDisabled={Boolean(text.trim())}
          onRestore={() => { const value = draft.restore(); if (value !== undefined) setText(value); }} onDiscard={draft.discard} />}
        {draft.error && <p role="alert">{draft.error}</p>}
        <textarea aria-label="任务草稿" value={text} onChange={event => setText(event.target.value)} style={{ width: '100%', minHeight: 110, padding: 14, border: 0, borderRadius: 14, background: 'var(--surface-2)', color: 'var(--ink)', boxSizing: 'border-box' }} />
        <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
          <button id="session" type="button" onClick={() => { setSession(value => value === 'one' ? 'two' : 'one'); setText(''); }}>切换合成会话</button>
          <button id="send" type="button" onClick={() => setText('')}>模拟发送成功</button>
          <small>{session}</small>
        </div>
      </section>
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
