// 覆盖独立审查 Agent：变更材料收集、结构化结论解析、报告渲染与失败降级。
// 核心约束：审查只读、失败不吞、不编造行号。
import assert from 'node:assert/strict';

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
} as unknown as Storage;
globalThis.window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} as unknown as Window & typeof globalThis;

// 拦截 Tauri invoke，用固定 git 数据驱动材料收集。
const invoked: Array<{ cmd: string; args: Record<string, unknown> }> = [];
let handlers: Record<string, (args: Record<string, unknown>) => unknown> = {};
globalThis.window.__TAURI_INTERNALS__ = {
  invoke: (cmd: string, args: Record<string, unknown> = {}) => {
    invoked.push({ cmd, args });
    const handler = handlers[cmd];
    if (!handler) return Promise.reject(new Error(`未配置的调用：${cmd}`));
    try { return Promise.resolve(handler(args)); } catch (error) { return Promise.reject(error); }
  },
};

const {
  parseReviewFindings, reviewableFiles, diffStat, collectReviewMaterial,
  runIndependentReview, formatReviewReport, MAX_REVIEW_FILES, REVIEW_SEVERITY_LABELS,
} = await import('../api/reviewAgent');

// ── reviewableFiles ──────────────────────────────────────────────
const files = [
  { path: 'src/a.ts', status: 'modified', staged: false, unstaged: true },
  { path: 'src/b.ts', status: 'added', staged: true, unstaged: false },
  { path: '', status: 'modified', staged: false, unstaged: true },
  { path: ' ../escape.ts', status: 'modified', staged: false, unstaged: true },
];
const kept = reviewableFiles(files as never);
assert.deepEqual(kept.map(file => file.path), ['src/a.ts', 'src/b.ts'], '过滤空路径与穿越路径');
assert.deepEqual(reviewableFiles([]), [], '空清单返回空');

// ── diffStat ─────────────────────────────────────────────────────
assert.deepEqual(diffStat([{ index: 0, header: '', preview: '', additions: 3, deletions: 1 }]), { additions: 3, deletions: 1 }, '累加单条');
assert.deepEqual(diffStat([
  { index: 0, header: '', preview: '', additions: 3, deletions: 1 },
  { index: 1, header: '', preview: '', additions: 2, deletions: 5 },
]), { additions: 5, deletions: 6 }, '累加多条');
assert.deepEqual(diffStat([]), { additions: 0, deletions: 0 }, '空数组归零');
assert.deepEqual(diffStat([{ index: 0, header: '', preview: '', additions: -3, deletions: NaN }]), { additions: 0, deletions: 0 }, '非法计数归零');

// ── parseReviewFindings ──────────────────────────────────────────
assert.deepEqual(parseReviewFindings(''), [], '空文本无结论');
assert.deepEqual(parseReviewFindings('   \n  '), [], '纯空白无结论');
assert.deepEqual(parseReviewFindings('未发现问题'), [], '自然语言不产生结构化条目');

const parsed = parseReviewFindings([
  '[严重] src/api/agent.ts:1420 权限判定提前返回 :: 重新走策略时未覆盖 deny，可能放行未授权工具',
  '- [阻断] Rust 层未校验路径 :: 存在目录穿越风险',
  '[建议] src/ui/x.tsx:12 命名建议 :: 建议改为更明确的动词',
  '[一般] 缺少测试',
].join('\n'));
assert.equal(parsed.length, 4, '四条问题全部识别');
assert.equal(parsed[0].severity, 'major', '中文「严重」映射为 major');
assert.equal(parsed[0].file, 'src/api/agent.ts', '解析出文件路径');
assert.equal(parsed[0].line, 1420, '解析出行号');
assert.ok(parsed[0].title.includes('权限判定提前返回'), '解析出标题');
assert.ok(parsed[0].detail.includes('未覆盖 deny'), '解析出说明');
assert.equal(parsed[1].severity, 'blocker', '「阻断」映射为 blocker，且剥掉列表符号');
assert.equal(parsed[1].file, '', '无路径时 file 为空，不编造');
assert.equal(parsed[1].line, undefined, '无行号时不编造行号');
assert.equal(parsed[2].severity, 'nit', '「建议」映射为 nit');
assert.equal(parsed[3].severity, 'minor', '「一般」映射为 minor');

const english = parseReviewFindings('[blocker] src/x.rs:7 broken :: detail here');
assert.equal(english[0].severity, 'blocker', '英文严重度同样识别');
assert.equal(english[0].file, 'src/x.rs', '英文条目解析路径');
assert.equal(english[0].line, 7, '英文条目解析行号');

// 无 :: 分隔时整行作为标题，不丢内容。
const noDetail = parseReviewFindings('[minor] src/y.ts:1 只有标题');
assert.equal(noDetail.length, 1, '缺少说明也能识别');
assert.ok(noDetail[0].title.includes('只有标题'), '标题保留');
assert.equal(noDetail[0].detail, '', '说明为空');

// 无严重度前缀的行被忽略（避免把模型散文当成问题清单）。
assert.deepEqual(parseReviewFindings('这是一段没有标记的说明文字'), [], '无标记行被忽略');

// ── 材料收集 ─────────────────────────────────────────────────────
// git 命令统一返回 { success, data } 包装，与 src/api/git.ts 的契约保持一致。
const gitOk = <T>(data: T) => ({ success: true, data });
handlers = {
  git_status: () => gitOk({ branch: 'main', is_clean: false, files: [
    { path: 'src/a.ts', status: 'modified', staged: false, unstaged: true },
    { path: 'src/b.ts', status: 'added', staged: true, unstaged: false },
    { path: 'old/gone.ts', status: 'deleted', staged: false, unstaged: true },
  ] }),
  git_diff_hunks: (args) => gitOk(args.filePath === 'src/a.ts'
    ? [{ index: 0, header: '@@ -1 +1 @@', preview: '', additions: 4, deletions: 2 }]
    : [{ index: 0, header: '@@ -0 +1 @@', preview: '', additions: 9, deletions: 0 }]),
  git_diff: (args) => gitOk(`diff for ${args.filePath}\n@@ -1,2 +1,4 @@\n` + (args.filePath === 'src/a.ts'
    ? '-a\n-b\n+c\n+d\n+e\n+f' : Array.from({ length: 9 }, () => '+added').join('\n'))),
};

const material = await collectReviewMaterial('D:/proj');
assert.deepEqual(material.files.map(file => file.path), ['src/a.ts', 'src/b.ts', 'old/gone.ts'], '全部可审查文件入选');
assert.deepEqual(material.skipped, [], '未超限时无跳过');
assert.equal(material.additions, 13, '汇总新增行数');
assert.equal(material.deletions, 2, '汇总删除行数');
assert.ok(material.content.includes('src/a.ts（+4 / -2）'), '材料含文件与增删统计');
assert.ok(material.content.includes('diff for src/a.ts'), '材料含实际 diff');
assert.ok(material.content.includes('old/gone.ts（已删除，无内容可审查）'), '删除文件明确标注无内容');
// 已删除文件不应调用 diff 命令。
assert.ok(!invoked.some(call => call.cmd === 'git_diff' && call.args.filePath === 'old/gone.ts'), '不为已删除文件取 diff');

const originalDiff = handlers.git_diff;
handlers.git_diff = args => {
  assert.equal(args.staged, true, '暂存审查必须显式传递范围');
  return gitOk('diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1,2 @@\n-old\n+new\n+++also-content');
};
const beforeStaged = invoked.length;
const stagedMaterial = await collectReviewMaterial('D:/proj', { staged: true });
assert.deepEqual(stagedMaterial.files.map(file => file.path), ['src/b.ts']);
assert.equal(stagedMaterial.additions, 2);
assert.equal(stagedMaterial.deletions, 1);
assert.ok(!invoked.slice(beforeStaged).some(call => call.cmd === 'git_diff_hunks'), '不能读取未暂存 hunk 混入暂存审查');
handlers.git_diff = originalDiff;

// 单个文件差异读取失败时，材料里说明原因而不是静默丢失。
handlers.git_diff = (args) => { if (args.filePath === 'src/a.ts') throw new Error('git 不可用'); return gitOk('@@ -0,0 +1 @@\n+added'); };
const partial = await collectReviewMaterial('D:/proj');
assert.ok(partial.content.includes('无法读取差异'), '读取失败的文件在材料中标注原因');
assert.ok(partial.content.includes('git 不可用'), '保留原始错误信息便于排查');

// 文件数超限时明确列出未审查文件。
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: Array.from({ length: 5 }, (_, index) => ({ path: `src/f${index}.ts`, status: 'modified', staged: false, unstaged: true })) });
handlers.git_diff_hunks = () => gitOk([{ index: 0, header: '', preview: '', additions: 1, deletions: 0 }]);
handlers.git_diff = () => gitOk('@@ -0,0 +1 @@\n+added');
const limited = await collectReviewMaterial('D:/proj', { maxFiles: 2 });
assert.equal(limited.files.length, 2, '按上限截取文件');
assert.deepEqual(limited.skipped, ['src/f2.ts', 'src/f3.ts', 'src/f4.ts'], '超出部分记入 skipped');
assert.ok(MAX_REVIEW_FILES >= 40, '默认上限足够覆盖常见改动');

// ── runIndependentReview ─────────────────────────────────────────
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: [{ path: 'src/a.ts', status: 'modified', staged: false, unstaged: true }] });
handlers.git_diff_hunks = () => gitOk([{ index: 0, header: '', preview: '', additions: 1, deletions: 0 }]);
handlers.git_diff = () => gitOk('@@ -0,0 +1 @@\n+added');

let captured: { instruction: string; options: Record<string, unknown> } | undefined;
const parent = { workspacePath: 'D:/proj', allowedTools: ['read_file', 'search_content', 'write_file', 'git_diff'], apiKey: 'k', providerId: 'p', model: 'm' };
const ok = await runIndependentReview('D:/proj', {
  parent: parent as never, focus: '关注权限判定',
  executor: (instruction, options) => {
    captured = { instruction, options: options as unknown as Record<string, unknown> };
    return Promise.resolve({ text: '[严重] src/a.ts:5 缺少边界检查 :: 可能越界', usage: { inputTokens: 1, outputTokens: 1 } } as never);
  },
});
assert.equal(ok.report.findings.length, 1, '审查结论被解析');
assert.equal(ok.report.findings[0].severity, 'major', '严重度正确');
assert.equal(ok.report.incomplete, undefined, '成功时无未完成标记');
assert.equal(ok.report.additions, 1, '报告带增删统计');

// 审查必须是只读的：即使父任务有写工具，审查选项也不得包含写工具。
const usedTools = captured!.options.allowedTools as string[];
assert.ok(!usedTools.includes('write_file'), '审查工具集不含写工具');
assert.ok(usedTools.includes('read_file'), '审查保留读工具');
assert.equal(captured!.options.readOnlySubAgent, true, '审查标记为只读子任务');
assert.equal(captured!.options.isSubAgent, true, '审查标记为子 Agent');
assert.equal(captured!.options.usagePurpose, 'review', '独立审查覆盖通用子任务用途');

assert.ok(captured!.instruction.includes('待核查的审查意见'), '指令明确审查意见非验收结论');
assert.ok(captured!.instruction.includes('关注权限判定'), '关注点写入指令');
assert.ok(captured!.instruction.includes('=== 变更内容 ==='), '指令携带变更材料');
assert.ok(captured!.instruction.includes('未发现问题'), '给出无问题的表达方式，避免模型强行编造问题');

// 无变更时明确说明，不假装审查通过。
handlers.git_status = () => gitOk({ branch: 'main', is_clean: true, files: [] });
const clean = await runIndependentReview('D:/proj', { parent: parent as never, executor: () => Promise.resolve({ text: '' } as never) });
assert.equal(clean.report.findings.length, 0, '干净工作区无问题');
assert.ok(clean.report.incomplete?.includes('没有可审查的变更'), '明确说明无变更可审查');

// 执行器失败时降级为 incomplete，不抛错、不把失败当通过。
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: [{ path: 'src/a.ts', status: 'modified', staged: false, unstaged: true }] });
const failed = await runIndependentReview('D:/proj', { parent: parent as never, executor: () => Promise.reject(new Error('模型超时')) });
assert.ok(failed.report.incomplete?.includes('审查执行失败'), '执行失败标记 incomplete');
assert.ok(failed.report.incomplete?.includes('模型超时'), '保留失败原因');
assert.equal(failed.report.findings.length, 0, '失败时无伪结论');

// 正常 resolve 不等于完成：预算/拒绝/停滞/空报告不能显示成无问题。
for (const [state, expected] of [
  [{ budgetExhausted: true }, '预算耗尽'],
  [{ stalled: true }, '连续失败'],
  [{ rejectedCalls: 1 }, '拒绝'],
  [{ planIncomplete: true }, '未完成步骤'],
] as const) {
  const unfinished = await runIndependentReview('D:/proj', {
    parent: parent as never,
    executor: async () => ({ text: '未发现问题', rejectedCalls: 0, ...state } as never),
  });
  assert.ok(unfinished.report.incomplete?.includes(expected), `传播执行状态：${expected}`);
  assert.ok(!formatReviewReport(unfinished.report).includes('未发现问题'), '未完成不能渲染通过结论');
}
for (const text of ['', '   ', '无法完成审查，请稍后重试。', '未发现问题，但 src/a.ts 尚未检查']) {
  const invalid = await runIndependentReview('D:/proj', {
    parent: parent as never, executor: async () => ({ text, rejectedCalls: 0 } as never),
  });
  assert.ok(invalid.report.incomplete, `空或无效结论不能通过：${text}`);
}
const explicitClean = await runIndependentReview('D:/proj', {
  parent: parent as never, executor: async () => ({ text: '未发现问题。', rejectedCalls: 0 } as never),
});
assert.equal(explicitClean.report.incomplete, undefined, '接受明确的无问题结论');
const partialFindings = await runIndependentReview('D:/proj', {
  parent: parent as never,
  executor: async () => ({ text: '[严重] src/a.ts:5 缺少检查 :: 可能越界', rejectedCalls: 0, budgetExhausted: true } as never),
});
assert.ok(partialFindings.report.incomplete, '部分发现不覆盖未完成状态');
assert.equal(partialFindings.report.findings.length, 1, '保留已经发现的问题');
assert.ok(formatReviewReport(partialFindings.report).includes('缺少检查'), '未完成报告仍展示已发现问题');

// 覆盖范围由宿主记录，不能依赖模型主动承认漏审。
const normalDiff = handlers.git_diff;
for (const [diff, reason] of [
  [() => { throw new Error('diff unavailable'); }, '无法读取差异'],
  [() => gitOk(''), '差异为空'], // 空差异与读取失败区分，但不冒充完整审查。
  [() => gitOk('   '), '差异为空'],
  [() => gitOk('x'.repeat(24_001)), '截断'],
] as const) {
  handlers.git_diff = diff;
  const coverage = await runIndependentReview('D:/proj', {
    parent: parent as never, executor: async () => ({ text: '未发现问题', rejectedCalls: 0 } as never),
  });
  assert.ok(coverage.report.incomplete?.includes(reason), `覆盖不足：${reason}`);
}
handlers.git_diff = normalDiff;
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: [
  { path: 'src/a.ts', status: 'modified', staged: false, unstaged: true },
  { path: 'src/b.ts', status: 'modified', staged: false, unstaged: true },
] });
const skippedReview = await runIndependentReview('D:/proj', {
  parent: parent as never, maxFiles: 1,
  executor: async () => ({ text: '未发现问题', rejectedCalls: 0 } as never),
});
assert.ok(skippedReview.report.incomplete?.includes('src/b.ts'), '跳过文件明确影响完整性');
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: [{ path: 'src/a.ts', status: 'modified', staged: false, unstaged: true }] });

const controller = new AbortController();
const cancelled = await runIndependentReview('D:/proj', {
  parent: { ...parent, signal: controller.signal } as never,
  executor: async () => { controller.abort(); return { text: '未发现问题', rejectedCalls: 0 } as never; },
});
assert.ok(cancelled.report.incomplete?.includes('已取消'), '取消优先于模型的无问题结论');
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: [{ path: 'src/deleted.ts', status: 'deleted', staged: false, unstaged: true }] });
const deletedReview = await runIndependentReview('D:/proj', {
  parent: parent as never, executor: async () => ({ text: '未发现问题', rejectedCalls: 0 } as never),
});
assert.ok(deletedReview.report.incomplete?.includes('删除内容未纳入审查'), '未读取删除内容时不能宣称完整审查');
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: Array.from({ length: 6 }, (_, index) => ({ path: `src/f${index}.ts`, status: 'modified', staged: false, unstaged: true })) });
handlers.git_diff = () => gitOk('x'.repeat(24_000));
const totalLimit = await runIndependentReview('D:/proj', {
  parent: parent as never, executor: async () => ({ text: '未发现问题', rejectedCalls: 0 } as never),
});
assert.deepEqual(totalLimit.material.skipped, ['src/f5.ts'], '总字符上限排除第六个文件');
assert.ok(totalLimit.report.incomplete?.includes('src/f5.ts'), '总字符上限也必须影响审查完整性');
handlers.git_diff = normalDiff;

// 材料收集失败时同样降级。
handlers.git_status = () => { throw new Error('不是 git 仓库'); };
const noGit = await runIndependentReview('D:/proj', { parent: parent as never, executor: () => Promise.resolve({ text: '' } as never) });
assert.ok(noGit.report.incomplete?.includes('无法读取工作区变更'), '非 git 仓库时明确说明');
assert.equal(noGit.report.files.length, 0, '无文件可审');

// 未注入执行器时明确报缺，不静默返回空结论。
handlers.git_status = () => gitOk({ branch: 'main', is_clean: false, files: [{ path: 'src/a.ts', status: 'modified', staged: false, unstaged: true }] });
const noExecutor = await runIndependentReview('D:/proj', { parent: parent as never });
assert.ok(noExecutor.report.incomplete?.includes('未注入审查执行器'), '缺少执行器时明确说明');

// ── formatReviewReport ───────────────────────────────────────────
const rendered = formatReviewReport({
  files: ['a.ts', 'b.ts'], additions: 10, deletions: 3,
  findings: [
    { severity: 'major', file: 'a.ts', line: 5, title: '边界缺失', detail: '可能越界' },
    { severity: 'nit', file: 'b.ts', title: '命名建议', detail: '' },
    { severity: 'major', file: '', title: '另一处', detail: '' },
  ],
});
assert.ok(rendered.includes('2 个文件，+10 / -3'), '头部含统计');
assert.ok(rendered.includes(`${REVIEW_SEVERITY_LABELS.major}（2）`), '按严重度分组并计数');
assert.ok(rendered.includes('a.ts:5 边界缺失 :: 可能越界'), '条目含位置与说明');
assert.ok(rendered.includes('b.ts 命名建议'), '无行号时不显示冒号');
assert.ok(!rendered.includes('b.ts: undefined'), '不输出 undefined 行号');
assert.ok(rendered.includes(`${REVIEW_SEVERITY_LABELS.nit}（1）`), '建议组也渲染');
assert.ok(!rendered.includes(REVIEW_SEVERITY_LABELS.blocker), '无阻断时不显示该组');

assert.equal(formatReviewReport({ files: [], additions: 0, deletions: 0, findings: [], incomplete: '未注入审查执行器' }),
  '独立审查：0 个文件，+0 / -0\n审查未完成：未注入审查执行器', '未完成时只显示原因');

const passText = formatReviewReport({ files: ['a.ts'], additions: 1, deletions: 0, findings: [] });
assert.ok(passText.includes('未发现问题'), '无问题时给出结论');
assert.ok(passText.includes('不代表已通过验收'), '明确审查不等于验收');

console.log('review-agent 全部断言通过');
