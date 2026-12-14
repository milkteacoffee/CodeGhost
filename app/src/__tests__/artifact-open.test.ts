import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { TaskArtifact } from '../api/artifacts';

const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
let response: unknown = 'opened';
let nativeError: unknown;
(globalThis as any).window = {
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      calls.push({ command, args });
      if (nativeError) throw nativeError;
      return response;
    },
  },
};
const { artifactFileActions, isArtifactFile, primaryOpenArtifact, performArtifactFileAction, artifactActionFailure } = await import('../api/artifactOpen');
const file = (path: string, patch: Partial<TaskArtifact> = {}): TaskArtifact => ({ id: `change:${path}`, kind: 'change', title: path, path, status: 'ok', ...patch });
const workspace = 'D:/repo';

// Unsupported inline document formats still get a real primary file and native
// actions. Source/active formats never invoke their potentially executable association.
for (const path of ['报告.pdf', 'report.docx', 'book.xlsx', 'slides.pptx', 'image.png', 'clip.mp4', 'notes.txt']) {
  assert.deepEqual(artifactFileActions(file(path), workspace), { default: true, openWith: true, reveal: true });
  assert.equal(primaryOpenArtifact([file(path)])?.path, path);
}
for (const path of ['Sorts.java', 'run.js', 'run.py', 'run.bat', 'run.cmd', 'run.ps1', 'index.html', 'icon.svg', 'unknown.custom', 'Makefile']) {
  assert.deepEqual(artifactFileActions(file(path), workspace), { default: false, openWith: true, reveal: true });
  await assert.rejects(performArtifactFileAction(file(path), workspace, 'default'));
}
assert.equal(calls.length, 0, 'source/script associations are rejected before invoking native code');
for (const path of ['program.exe', 'program.COM', 'setup.msi', 'shortcut.lnk', 'remote.url', 'package.jar', 'Sorts.class']) {
  const policy = artifactFileActions(file(path), workspace);
  assert.equal(policy.default, false);
  assert.equal(policy.openWith, false);
  assert.equal(policy.reveal, true);
  await assert.rejects(performArtifactFileAction(file(path), workspace, 'default'));
  await assert.rejects(performArtifactFileAction(file(path), workspace, 'openWith'));
}
assert.equal(calls.length, 0, 'executables and shortcuts are reveal-only');
for (const patch of [{ kind: 'directory' }, { kind: 'deletion' }, { kind: 'attempt' }, { kind: 'command' }, { status: 'pending' }, { status: 'failed' }, { path: undefined }, { detail: '创建目录' }] as Partial<TaskArtifact>[]) {
  const artifact = file('report.pdf', patch);
  assert.equal(isArtifactFile(artifact), false);
  assert.equal(artifactFileActions(artifact, workspace).reveal, false);
}
const java = file('Sorts.java', { preview: 'text' });
const html = file('index.html', { preview: 'html' });
const pdf = file('report.pdf');
assert.equal(primaryOpenArtifact([pdf, java, html]), html, 'existing HTML/source preview priority is retained');
assert.equal(primaryOpenArtifact([pdf, java]), java);
assert.equal(primaryOpenArtifact([file('failed.pdf', { status: 'failed' }), pdf]), pdf);

// UI preflight is deliberately conservative. Native tests additionally exercise
// canonical paths, authorization, missing/directory files and symlink targets.
for (const path of [
  '../outside.pdf', 'nested/../../outside.pdf', 'D:/elsewhere/report.pdf', 'D:/repo-other/report.pdf',
  'https://example.test/report.pdf', 'file:///D:/repo/report.pdf', '\\\\server\\share\\report.pdf',
  '\\\\?\\UNC\\server\\share\\report.pdf', 'report.pdf:evil.exe', 'report.pdf::$DATA',
  'report.pdf.', 'report.pdf ', 'NUL.pdf', 'COM1.txt', 'report\n.pdf', 'bad".pdf',
  '.env', '.env.production', 'nested/.ENV.local', 'credentials.json', 'secret.yml',
  'private.pem', 'private.key', '.aws/config', '.ssh/id_ed25519', '.npmrc', '.git-credentials',
  '.git/config', '.docker/config.json', 'gcloud/application_default_credentials.json', 'auth.json',
]) {
  assert.equal(artifactFileActions(file(path), workspace).reveal, false, path);
  await assert.rejects(performArtifactFileAction(file(path), workspace, 'reveal'));
}
for (const root of [undefined, '', '.', 'relative/repo', 'https://example.test', '\\\\server\\share']) {
  assert.equal(artifactFileActions(pdf, root).reveal, false, `invalid workspace ${root}`);
}
for (const path of ['.env.example', '.env.sample', '.env.template', 'D:\\repo\\报告.pdf', '\\\\?\\D:\\repo\\report.pdf', '报告 & 财务.pdf']) {
  assert.equal(artifactFileActions(file(path), workspace).reveal, true, path);
}
assert.equal(artifactFileActions(file('D:/report.pdf'), 'D:/').default, true, 'a disk-root workspace keeps its separator');
assert.equal(artifactFileActions(file('/report.pdf'), '/').default, true, 'a root workspace is not mistaken for a missing path');
assert.equal(calls.length, 0, 'invalid or sensitive file actions never cross the bridge');

assert.equal(await performArtifactFileAction(pdf, workspace, 'default'), 'opened');
assert.deepEqual(calls.at(-1), { command: 'open_artifact_file', args: { path: pdf.path, workspacePath: workspace } });
assert.equal(await performArtifactFileAction(java, workspace, 'openWith'), 'opened');
assert.deepEqual(calls.at(-1), { command: 'open_artifact_with', args: { path: java.path, workspacePath: workspace } });
await performArtifactFileAction(file('program.exe'), workspace, 'reveal');
assert.deepEqual(calls.at(-1), { command: 'reveal_artifact_file', args: { path: 'program.exe', workspacePath: workspace } });
response = 'cancelled';
assert.equal(await performArtifactFileAction(java, workspace, 'openWith'), 'cancelled', 'user cancellation is a normal outcome');
response = { success: true };
await assert.rejects(performArtifactFileAction(pdf, workspace, 'default'), /文件操作未完成/);
response = 'opened';
nativeError = new Error('synthetic native error must not become a user notice');
await assert.rejects(performArtifactFileAction(pdf, workspace, 'default'));
assert.ok(!artifactActionFailure('default').includes('synthetic native error'));
nativeError = undefined;

// Server rendering covers the real component without native opens or runtime
// probes. Every action names the concrete artifact; no app/exe picker is built.
const react = await import('react');
(globalThis as any).React = react;
const { renderToStaticMarkup } = await import('react-dom/server');
const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { TaskArtifacts } = await import('../components/TaskArtifacts');
const componentRequire = createRequire(new URL('../components/TaskArtifacts.tsx', import.meta.url));
const { CollapsibleDetails } = await import('../components/CollapsibleDetails');
const expandedBox = { exports: {} as Record<string, any>, require: (id: string) => id === './CollapsibleDetails'
  ? { CollapsibleDetails: (props: any) => react.createElement(CollapsibleDetails, { ...props, open: true }) }
  : componentRequire(id) };
runInNewContext(ts.transpileModule(readFileSync(new URL('../components/TaskArtifacts.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
}).outputText, expandedBox);
cssHook.deregister();
const completion = { disabled: false, undoDisabled: true, undoReason: 'fixture', onUndo() {}, onContinue() {} };
const render = (artifacts: TaskArtifact[], disabled = false) => renderToStaticMarkup(react.createElement(TaskArtifacts, { artifacts, workspacePath: workspace, completion: { ...completion, disabled } }));
calls.length = 0;
const javaMarkup = render([java]);
assert.ok(javaMarkup.includes('选择其他应用… Sorts.java'));
assert.ok(javaMarkup.includes('在文件夹中显示 Sorts.java'));
assert.match(javaMarkup, /<details[^>]*>[\s\S]*?变更文件（1 项）/);
assert.doesNotMatch(javaMarkup, /<details[^>]*\bopen(?:="")?/,
  '逐文件预览入口按需挂载在默认收起的文件详情中，不为断言主动展开');
const expandedJavaMarkup = renderToStaticMarkup(react.createElement(expandedBox.exports.TaskArtifacts, {
  artifacts: [java], workspacePath: workspace, completion,
}));
assert.ok(expandedJavaMarkup.includes('aria-label="预览 Sorts.java"'), '展开真实文件详情后保留具体产物的预览入口');
assert.ok(!javaMarkup.includes('用默认应用打开'));
const pdfMarkup = render([pdf]);
assert.ok(pdfMarkup.includes('用默认应用打开 report.pdf'));
assert.ok(pdfMarkup.includes('选择其他应用… report.pdf'));
assert.doesNotMatch(pdfMarkup, /class="btn task-artifacts-open-primary"[^>]*disabled/);
assert.ok(!pdfMarkup.includes('aria-label="预览 report.pdf"'), 'unsupported inline formats do not get a fake preview button');
assert.ok(!render([html]).includes('用默认应用打开'), 'HTML keeps the sandboxed preview plus deliberate chooser');
assert.ok(!render([file('program.exe')]).includes('选择其他应用… program.exe'));
assert.ok(!render([file('.env')]).includes('data-artifact-file-actions'));
assert.ok(!render([file('folder.pdf', { kind: 'directory' })]).includes('data-artifact-file-actions'));
assert.ok(!render([file('deleted.pdf', { kind: 'deletion' })]).includes('data-artifact-file-actions'));
assert.match(render([pdf], true), /aria-label="用默认应用打开 report.pdf"[^>]*disabled=""/);
const generated = file('image.png', { preview: 'image', generated: { kind: 'image', bytes: 4, costBasis: 'unknown' } as any });
const generatedMarkup = render([generated]);
assert.ok(generatedMarkup.includes('generated-result'));
assert.ok(generatedMarkup.includes('选择其他应用… image.png'));
assert.equal(calls.length, 0, 'rendering artifacts never opens files, probes apps, or executes scripts');
console.log('PASS: artifact native-action policy, explicit workspace bridge, cancellation, and real file controls');
