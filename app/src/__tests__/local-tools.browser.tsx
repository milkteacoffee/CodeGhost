import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../store/store';
import { LocalToolMaker } from '../components/LocalToolMaker';
import { createLocalToolMaker } from '../api/localToolMaker';
import type { LocalToolTrial } from '../api/localToolTypes';

declare global {
  interface Window {
    localToolFixture: { calls: Array<{ command: string; args: Record<string, unknown> }>;
      modelCalls: number; errors: string[]; trial: LocalToolTrial };
  }
}

export function mountLocalToolFixture() {
  const source = (name: string) => ({ name, path: 'D:/synthetic/' + name, identity: name, sha256: 'a'.repeat(64), bytes: 100 });
  const selection = { samples: { inputs: [source('a.csv'), source('b.csv')], expected: [source('expected.csv')],
    holdout: [source('heldout-never-send.csv')], holdoutExpected: [source('heldout-expected.csv')] },
  destination: { path: 'D:/synthetic-output', identity: 'dir' } };
  const counts = { processed: 3, accepted: 3, rejected: 0, skipped: 0, issuesTotal: 0, issues: [], rules: { select: 3 } };
  const verification = { passed: true, counts, differenceCount: 0, differences: [], uncovered: ['finite samples'], outputSha256: 'b'.repeat(64) };
  const trial: LocalToolTrial = { candidateId: 'a'.repeat(64), verificationId: 'b'.repeat(64), training: verification,
    holdout: { ...verification, counts: { ...counts, processed: 1, accepted: 1 } }, passed: true, artifacts: [] };
  const fixture = window.localToolFixture = { calls: [], modelCalls: 0, errors: [], trial };
  window.addEventListener('error', event => fixture.errors.push(event.message));
  window.addEventListener('unhandledrejection', event => fixture.errors.push(String(event.reason)));
  const maker = createLocalToolMaker({
    invoke: async <Result,>(command: string, args: Record<string, unknown> = {}) => {
      fixture.calls.push({ command, args });
      const results: Record<string, unknown> = {
        local_tool_begin: 'browser-fixture', local_tool_pick: selection,
        local_tool_preview: { inputs: [{ name: 'a.csv', headers: ['sku', 'warehouse', 'quantity'], rows: [['0007', 'A', '3']],
          totalRows: 1, shownRows: 1, cellCharacterLimit: 80, sha256: 'a' }], expected: { name: 'expected.csv',
          headers: ['sku', 'warehouse', 'quantity'], rows: [['0007', 'A', '3']], totalRows: 1, shownRows: 1,
          cellCharacterLimit: 80, sha256: 'e' }, notice: 'synthetic preview' },
        local_tool_freeze: { candidateId: trial.candidateId, frozen: { contract: args.contract, destination: selection.destination } },
        local_tool_run: args.verificationId ? { version: 1, toolId: 'my-local-tool', candidateId: trial.candidateId,
          verificationId: trial.verificationId, manifestPath: 'D:/synthetic-output/tool.version.json', artifacts: [] } : structuredClone(fixture.trial),
        local_tool_cancel: true,
      };
      return results[command] as Result;
    },
    propose: async () => { fixture.modelCalls++; throw Error('Fixture cannot call a model'); },
    acquire: () => ({ release() {}, async bindNative() { throw Error('Native owns registry'); } }),
  });
  const host = document.createElement('div'); host.id = 'tool-fixture'; document.body.append(host);
  const root = createRoot(host);
  root.render(<StrictMode><AppProvider><LocalToolMaker maker={maker} onClose={() => root.unmount()} /></AppProvider></StrictMode>);
}
