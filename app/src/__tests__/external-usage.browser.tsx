import { createRoot } from 'react-dom/client';
import { ExternalCacheObservations } from '../components/ExternalCacheObservations';
import '../design.css';
import '../globals.css';
let broken = false, requests = 0;
const row = { runId: 'a'.repeat(32), kind: 'codex', projectDigest: 'b'.repeat(64), startedAt: 1,
  samples: 2, inputTokens: 200, readTokens: 180, writeTokens: null, outputTokens: 10,
  invalidEvents: 0, omittedLines: 0, streamLimited: false, stdoutComplete: true, exitObserved: true, exitCode: 0 };
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => {
  if (command !== 'external_agent' || (args.request as { command: string }).command !== 'usageHistory') throw new Error('unexpected IPC ' + command);
  requests++; if (broken) throw new Error('synthetic malformed history');
  return { version: 1, omitted: 4, runs: [row, { ...row, runId: 'c'.repeat(32), stdoutComplete: false, exitObserved: false, exitCode: null, invalidEvents: 1 },
    { ...row, runId: 'd'.repeat(32), samples: 0, inputTokens: 0, readTokens: null, outputTokens: null, stdoutComplete: false, exitObserved: false, exitCode: null }] };
} } });
Object.assign(window, { __cliUsageFixture: { requests: () => requests, breakHistory: () => { broken = true; } } });
createRoot(document.getElementById('app')!).render(<main style={{ padding: 24, maxWidth: 850, fontFamily: 'var(--font-ui)', color: 'var(--ink)' }}><ExternalCacheObservations/></main>);
