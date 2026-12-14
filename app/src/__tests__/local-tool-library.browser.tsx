import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../store/store';
import { LocalToolLibrary } from '../components/LocalToolLibrary';
import { createLocalToolLibrary } from '../api/localToolLibrary';
import { initialLocalToolContract } from '../api/localToolTypes';
import { emptyDailySelection, type DailyRunView, type ToolLibraryView,
  type ToolRegistration } from '../api/localToolLibraryTypes';

declare global {
  interface Window {
    localToolLibraryFixture: { calls: Array<{ command: string; args: Record<string, unknown> }>;
      failPreflight: boolean; errors: string[]; releases: number; mounts: number; removed: string[] };
  }
}
export function mountLocalToolLibraryFixture(pinnedId?: string) {
  const fixture = window.localToolLibraryFixture ??= { calls: [], failPreflight: false, errors: [], releases: 0, mounts: 0, removed: [] };
  fixture.mounts += 1;
  if (fixture.mounts === 1) {
    window.addEventListener('error', event => fixture.errors.push(event.message));
    window.addEventListener('unhandledrejection', event => fixture.errors.push(String(event.reason)));
  }
  const source = { name: 'new-input.csv', path: 'D:/synthetic/new-input.csv', identity: 'input', sha256: 'a'.repeat(64), bytes: 80 };
  const entry: ToolRegistration = { id: 'b'.repeat(64), manifest: { ...source, name: 'tool.version.json',
    path: 'D:/synthetic/tool.version.json', identity: 'manifest', sha256: 'b'.repeat(64) },
  root: { path: 'D:/synthetic', identity: 'root' }, toolId: 'stock-check', version: 1,
  candidateId: 'c'.repeat(64), verificationId: 'd'.repeat(64), contract: initialLocalToolContract(), registeredAt: Date.now() };
  entry.contract.name = '库存 CSV 整理'; entry.contract.toolId = entry.toolId;
  const counts = { processed: 2, accepted: 2, rejected: 0, skipped: 0, issuesTotal: 0, issues: [], rules: { select: 2 } };
  const sample = { sampledAt: Date.now(), rootPid: 1234, processCount: 4, measuredCount: 4,
    workingSetBytes: 60 * 1024 * 1024, privateBytes: 40 * 1024 * 1024, complete: true };
  const storedKey = 'codeghost.local-tool-library.browser-fixture';
  const persisted: ToolLibraryView = JSON.parse(localStorage.getItem(storedKey) || 'null') ?? {
    revision: 'initial', tools: [], runs: [], quarantined: [], error: null, maxTools: 50, maxRuns: 200,
  };
  let selection = emptyDailySelection(); let sequence = 0;
  const save = () => localStorage.setItem(storedKey, JSON.stringify(persisted));
  const library = createLocalToolLibrary({
    acquire: () => ({ release() { fixture.releases += 1; }, async bindNative() { throw Error('Native owns workspace registry'); } }),
    invoke: async <Result,>(command: string, args: Record<string, unknown> = {}): Promise<Result> => {
      fixture.calls.push({ command, args });
      let result: unknown;
      if (command === 'local_tool_library_begin') result = 'browser-session-' + fixture.mounts;
      if (command === 'local_tool_library_snapshot') {
        persisted.revision = 'revision-' + Date.now() + '-' + (++sequence);
        result = { ...structuredClone(persisted), runs: persisted.runs.map(run => ({ ...run, integrity: 'notChecked' })) };
      }
      if (command === 'local_tool_library_register') { persisted.tools = [{ registration: entry, error: null, active: true }]; save(); result = entry; }
      if (command === 'local_tool_library_select') { selection = { ...emptyDailySelection(), registrationId: entry.id }; result = selection; }
      if (command === 'local_tool_library_pick') {
        selection = { ...selection, preflight: null, ...(args.role === 'inputs' ? { inputs: [source] }
          : { destination: { path: 'D:/synthetic-output-' + sequence, identity: 'output' } }) }; result = selection;
      }
      if (command === 'local_tool_library_preflight') {
        const failed = fixture.failPreflight;
        selection.preflight = { id: 'preflight-' + (++sequence), registrationId: entry.id, passed: !failed,
          checks: [{ name: source.name, headers: failed ? ['sku', 'quantity'] : ['sku', 'warehouse', 'quantity'],
            missing: failed ? ['warehouse'] : [], unexpected: [], orderMatches: !failed, error: null }],
          counts: failed ? null : counts, error: failed ? '缺少 warehouse；输入与固定合同不符，未运行/未调用模型' : null,
          outputSha256: failed ? null : 'e'.repeat(64), outputBytes: failed ? 0 : 80, durationMs: 4 };
        result = selection;
      }
      if (command === 'local_tool_library_run') {
        const view: DailyRunView = { integrity: 'verified', error: null, record: {
          schemaVersion: 1, id: 'run-' + persisted.runs.length, registrationId: entry.id, toolId: entry.toolId,
          toolName: entry.contract.name, version: 1, engine: 'csv-rules-v1', candidateId: entry.candidateId,
          verificationId: entry.verificationId, manifest: entry.manifest, inputs: selection.inputs,
          destination: selection.destination!, owner: 'fixture', status: 'succeeded', startedAt: Date.now(), endedAt: Date.now(),
          durationMs: 8, counts, error: null, artifacts: [
            { path: selection.destination!.path + '/run-' + persisted.runs.length + '.result.csv', bytes: 80, sha256: 'e'.repeat(64) },
            { path: selection.destination!.path + '/run-' + persisted.runs.length + '.run.json', bytes: 1000, sha256: 'f'.repeat(64) },
          ], outputSha256: 'e'.repeat(64),
          cost: { modelRequests: 0, inputTokens: 0, outputTokens: 0, billingBasis: 'pure-rules-no-provider-request' },
          resourcesBefore: sample, resourcesAfter: sample,
        } };
        persisted.runs.push(view); save(); result = view;
      }
      if (command === 'local_tool_library_inspect') result = { ...persisted.runs.find(run => run.record.id === args.runId), integrity: 'verified' };
      if (command === 'local_tool_library_cleanup') {
        const request = args.request as { scope: string; key: string };
        fixture.removed.push(request.scope + ':' + request.key);
        if (request.scope === 'run') persisted.runs = persisted.runs.filter(run => run.record.id !== request.key);
        if (request.scope === 'tool') persisted.tools = persisted.tools.filter(tool => tool.registration.id !== request.key);
        save();
      }
      return structuredClone(result) as Result;
    },
  });
  const host = document.createElement('div'); host.id = 'library-fixture'; document.body.append(host);
  const root = createRoot(host);
  root.render(<StrictMode><AppProvider><LocalToolLibrary library={library} pinnedId={pinnedId} onClose={() => { root.unmount(); host.remove(); }} /></AppProvider></StrictMode>);
}
