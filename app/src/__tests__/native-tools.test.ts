interface Check { name: string; pass: boolean; detail?: string }
const checks: Check[] = [];
const check = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, detail });

function installRuntime() {
  const data = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  (globalThis as any).window = {
    __CODEGHOST_TEST__: true,
    __TAURI__: { core: { invoke: async (cmd: string) => cmd === 'get_api_key' ? 'test-key' : null } },
  };
}

function sse(lines: unknown[]): Response {
  const body = lines.map((line) => `data: ${typeof line === 'string' ? line : JSON.stringify(line)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function run() {
  installRuntime();
  const requests: any[] = [];
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return sse([
      { choices: [{ delta: { reasoning_content: '先定位' } }] },
      { choices: [{ delta: { reasoning_content: '再搜索' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search_', arguments: '{"pattern":"TODO"' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'content', arguments: ',"path":"src"}' } }] } }] },
      { choices: [], usage: { prompt_tokens: 123, completion_tokens: 45 } },
      '[DONE]',
    ]);
  };
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
  const { streamChatDetailed } = await import('../api/chat');
  const { AGENT_TOOL_DEFINITIONS } = await import('../api/toolSchemas');
  const { formatReferenceForContext } = await import('../lib/references');
  let streamedThinking = '';
  const result = await streamChatDetailed('openai', 'gpt-5', [{ role: 'user', content: '搜索 TODO' }], () => {}, undefined, AGENT_TOOL_DEFINITIONS, undefined, thinking => { streamedThinking = thinking; });
  check('OpenAI 原生工具定义随请求发送', Array.isArray(requests[0]?.tools) && requests[0].tools.length === AGENT_TOOL_DEFINITIONS.length);
  check('跨 SSE 分片聚合工具名和 JSON 参数', result.toolCalls[0]?.name === 'search_content' && result.toolCalls[0]?.arguments.path === 'src', JSON.stringify(result.toolCalls));
  check('原生工具具有稳定调用 ID', result.toolCalls[0]?.id === 'call_1');
  check('OpenAI reasoning_content 被累计并实时回调', result.thinking === '先定位再搜索' && streamedThinking === result.thinking, result.thinking);
  check('供应商 token 用量被保留', result.usage.inputTokens === 123 && result.usage.outputTokens === 45, JSON.stringify(result.usage));
  check('其他供应商不附加百炼专用并行参数', requests[0].parallel_tool_calls === undefined);
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return sse([
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'edit-1', function: { name: 'replace_text', arguments: '{"path":"src/math.js",' } },
        { index: 1, id: 'check-2', function: { name: 'exec_command', arguments: '{"cmd":"node",' } },
      ] } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 1, function: { arguments: '"args":["verify.cjs"]}' } },
        { index: 0, function: { arguments: '"old_text":"bad","new_text":"good"}' } },
      ] } }] },
      '[DONE]',
    ]);
  };
  const parallel = await streamChatDetailed('qwen', 'qwen3.7-plus', [{ role: 'user', content: '精确修改后验证' }],
    () => {}, undefined, AGENT_TOOL_DEFINITIONS, 'test-key');
  check('百炼工具请求显式允许多工具返回', requests.at(-1).parallel_tool_calls === true);
  check('交错SSE工具片段保留调用顺序和参数', parallel.toolCalls.length === 2
    && parallel.toolCalls[0].id === 'edit-1' && parallel.toolCalls[0].arguments.new_text === 'good'
    && parallel.toolCalls[1].id === 'check-2' && parallel.toolCalls[1].arguments.args[0] === 'verify.cjs');
  await streamChatDetailed('qwen', 'qwen3.7-plus', [{ role: 'user', content: '只回答' }], () => {}, undefined, [], 'test-key');
  check('无工具请求不附加多工具开关', requests.at(-1).parallel_tool_calls === undefined);
  check('关键工具 Schema 已注册', ['search_content', 'search_symbols', 'find_references', 'language_definition', 'language_references', 'replace_text', 'git_diff', 'git_commit', 'git_list_files', 'git_list_branches', 'git_list_commits', 'exec_command', 'discover_project_checks', 'start_process', 'process_status', 'process_write_stdin', 'resize_process', 'list_skills', 'read_skill', 'mcp_list_tools', 'mcp_search_tools', 'mcp_call_tool', 'mcp_list_resources', 'mcp_read_resource', 'mcp_list_prompts', 'mcp_get_prompt'].every((name) => AGENT_TOOL_DEFINITIONS.some((tool) => tool.name === name)));
  const renameTool = AGENT_TOOL_DEFINITIONS.find(tool => tool.name === 'rename_symbol');
  check('Textual 重命名 Schema 暴露独立确认', renameTool?.inputSchema.properties.allow_textual !== undefined
    && renameTool.description.includes('allow_textual:true'));
  const symbolContext = formatReferenceForContext({ type: 'symbol', raw: '#login', symbol: 'login', symbols: [{ name: 'login', kind: 'function', relative_path: 'src/auth.ts', line: 42, signature: 'export async function login() {' }] });
  check('#符号引用会注入真实定义位置', symbolContext.includes('src/auth.ts:42') && symbolContext.includes('function login'));

  const { executeTool, isReadOnlyTool, isHighRiskTool } = await import('../api/tools');
  let nativeCalls = 0;
  let stagedDiffArgs: Record<string, unknown> | undefined;
  let stagedDiffCalls = 0;
  let branchListCalls = 0;
  let branchListArgs: Record<string, unknown> | undefined;
  const branchData = [
    { name: 'main', current: true, remote: false, upstream: 'origin/main', localName: 'main' },
    { name: '功能/中文', current: false, remote: false, upstream: '', localName: '功能/中文' },
    { name: 'origin/main', current: false, remote: true, upstream: '', localName: 'main' },
  ];
  let fileListCalls = 0;
  let fileListArgs: Record<string, unknown> | undefined;
  const listSummary = { limit: 2, total_count: 3, returned_count: 2, omitted_count: 1, excluded_count: 1, truncated: true };
  let commitListCalls = 0;
  let commitListArgs: Record<string, unknown> | undefined;
  const commitData = [
    { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: '初始提交', author: '甲', date: '2026-01-01T00:00:00+08:00', refs: 'HEAD -> main' },
    { hash: 'b'.repeat(40), shortHash: 'bbbbbbb', subject: '修复', author: '乙', date: '2026-01-02T00:00:00+08:00', refs: '' },
  ];
  const commitSummary = { limit: 2, returned_count: 2, has_more: true, omitted_count_lower_bound: 1, truncated: true };
  const host = { os: 'linux', architecture: 'aarch64', path_separator: '/', command_arguments: 'structured_argv', shell_assumed: false };
  (window as any).__TAURI_INTERNALS__ = { invoke: async (command: string, args: Record<string, unknown> = {}) => {
    if (command === 'get_runtime_environment') {
      nativeCalls++;
      return host;
    }
    if (command === 'git_diff') {
      stagedDiffCalls++;
      stagedDiffArgs = args;
      return { success: true, data: 'cached diff' };
    }
    if (command === 'git_list_branches') {
      branchListCalls++;
      branchListArgs = args;
      return { success: true, data: branchData };
    }
    if (command === 'git_list_files') {
      fileListCalls++;
      fileListArgs = args;
      return { success: true, data: ['中文 空格.txt', ' name..txt '], file_list_summary: listSummary };
    }
    if (command === 'git_list_commits') {
      commitListCalls++;
      commitListArgs = args;
      return { success: true, data: commitData, commit_list_summary: commitSummary };
    }
    throw new Error(`意外命令: ${command}`);
  } };
  const runtime = await executeTool({ name: 'get_runtime_environment', arguments: {} });
  check('运行环境工具返回原生结果，不猜测 Windows', runtime.success && runtime.result === host && nativeCalls === 1);
  check('运行环境查询允许用于只读计划调研', isReadOnlyTool('get_runtime_environment'));
  check('运行环境工具定义随模型请求发送', requests[0].tools.some((tool: any) => tool.function?.name === 'get_runtime_environment'));
  const unstagedDiff = await executeTool({ name: 'git_diff', arguments: { repo_path: 'D:/repo', file_path: 'src/a.ts' } }, { workspacePath: 'D:/repo' });
  check('git_diff 默认读取全部未提交差异', unstagedDiff.success && stagedDiffArgs?.staged === false && stagedDiffCalls === 1);
  const stagedDiff = await executeTool({ name: 'git_diff', arguments: { repo_path: 'D:/repo', file_path: 'src/a.ts', staged: true } }, { workspacePath: 'D:/repo' });
  check('git_diff staged=true 透传暂存区选择', stagedDiff.success && stagedDiffArgs?.staged === true && stagedDiffCalls === 2);
  const callsBeforeInvalid = stagedDiffCalls;
  const invalidStaged = await executeTool({ name: 'git_diff', arguments: { staged: 'yes' } }, { workspacePath: 'D:/repo' });
  check('git_diff 拒绝非布尔 staged 且不调用宿主', !invalidStaged.success && invalidStaged.error?.includes('staged 必须为布尔值') === true && stagedDiffCalls === callsBeforeInvalid);
  const files = await executeTool({ name: 'git_list_files', arguments: { limit: 2 } }, { workspacePath: 'D:/repo' });
  check('Git 清单归类只读并携带模型声明', isReadOnlyTool('git_list_files')
    && requests[0].tools.some((tool: any) => tool.function?.name === 'git_list_files'));
  check('Git 清单透传工作区和上限', files.success && fileListArgs?.repoPath === 'D:/repo'
    && fileListArgs?.workspacePath === 'D:/repo' && fileListArgs?.limit === 2 && fileListCalls === 1);
  check('Git 清单保留特殊路径与真实省略统计', files.result?.files[0] === '中文 空格.txt'
    && files.result?.files[1] === ' name..txt ' && files.result?.summary === listSummary
    && files.result?.scope.includes('不代表磁盘全部文件'));
  const { formatToolResults } = await import('../api/toolOutput');
  const clippedList = formatToolResults([{ success: true, result: { ...files.result,
    summary: { ...listSummary, limit: 1000, total_count: 1001, returned_count: 1000 },
    files: Array.from({ length: 1000 }, (_, index) => `src/${index}-${'long-name'.repeat(5)}.ts`),
  } }], [{ name: 'git_list_files', arguments: { limit: 1000 } }]);
  check('长清单的模型输出截断仍保留省略统计与范围', clippedList.includes('输出已截断')
    && clippedList.includes('"omitted_count":1') && clippedList.includes('"returned_count":1000')
    && clippedList.includes('不代表磁盘全部文件'));
  for (const arguments_ of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: 20001 }, { limit: '2' }, { limit: true }, { repo_path: 42 }, { repo_path: ' ' }]) {
    const before = fileListCalls;
    const invalid = await executeTool({ name: 'git_list_files', arguments: arguments_ }, { workspacePath: 'D:/repo' });
    check(`Git 清单在宿主调用前拒绝非法参数 ${JSON.stringify(arguments_)}`, !invalid.success && fileListCalls === before);
  }
  const branches = await executeTool({ name: 'git_list_branches', arguments: { limit: 2 } }, { workspacePath: 'D:/repo' });
  check('Git 分支查询只读并携带模型声明', isReadOnlyTool('git_list_branches')
    && requests[0].tools.some((tool: any) => tool.function?.name === 'git_list_branches'));
  check('Git 分支查询透传授权工作区并保留结构', branchListArgs?.repoPath === 'D:/repo'
    && branchListArgs?.workspacePath === 'D:/repo' && branches.success && branches.result.branches[1].name === '功能/中文'
    && branches.result.branches[0].upstream === 'origin/main' && branches.result.branches[0].current === true);
  check('Git 分支省略统计和远程缓存边界准确', branches.result.summary.total_count === 3
    && branches.result.summary.returned_count === 2 && branches.result.summary.omitted_count === 1
    && branches.result.summary.truncated === true && branches.result.scope.includes('不执行 fetch'));
  const allBranches = await executeTool({ name: 'git_list_branches', arguments: { repo_path: '.' } }, { workspacePath: 'D:/repo' });
  check('Git 分支默认上限及远程引用保留', branchListArgs?.repoPath === '.' && allBranches.result.summary.limit === 200
    && allBranches.result.summary.omitted_count === 0 && allBranches.result.branches[2].remote === true
    && allBranches.result.branches[2].localName === 'main');
  const clippedBranches = formatToolResults([{ success: true, result: { ...branches.result,
    branches: Array.from({ length: 1000 }, (_, index) => ({ ...branchData[0], name: `feature/${index}-${'long'.repeat(40)}` })),
  } }], [{ name: 'git_list_branches', arguments: {} }]);
  check('长分支输出截断保留省略数与缓存边界', clippedBranches.includes('输出已截断')
    && clippedBranches.includes('"omitted_count":1') && clippedBranches.includes('不执行 fetch'));
  for (const arguments_ of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: 2001 }, { limit: '2' }, { limit: null }, { repo_path: 42 }, { repo_path: ' ' }]) {
    const before = branchListCalls;
    const invalid = await executeTool({ name: 'git_list_branches', arguments: arguments_ }, { workspacePath: 'D:/repo' });
    check(`Git 分支调用前拒绝非法参数 ${JSON.stringify(arguments_)}`, !invalid.success && branchListCalls === before);
  }
  const commits = await executeTool({ name: 'git_list_commits', arguments: { limit: 2 } }, { workspacePath: 'D:/repo' });
  check('Git 提交历史只读并携带模型声明', isReadOnlyTool('git_list_commits')
    && requests[0].tools.some((tool: any) => tool.function?.name === 'git_list_commits'));
  check('Git 提交历史透传授权工作区与上限', commitListArgs?.repoPath === 'D:/repo'
    && commitListArgs?.workspacePath === 'D:/repo' && commitListArgs?.limit === 2 && commitListCalls === 1
    && commits.success && commits.result.commits[0].shortHash === 'aaaaaaa' && commits.result.commits[1].subject === '修复');
  check('Git 提交报告按 summary/scope/commits 顺序', Object.keys(commits.result).join(',') === 'summary,scope,commits');
  check('Git 提交省略统计只给下限且不推算总数', commits.result.summary.has_more === true
    && commits.result.summary.omitted_count_lower_bound === 1 && commits.result.summary.truncated === true
    && commits.result.summary.returned_count === 2 && commits.result.summary.total_count === undefined
    && commits.result.scope.includes('不执行 fetch') && commits.result.scope.includes('分离 HEAD'));
  const allCommits = await executeTool({ name: 'git_list_commits', arguments: { repo_path: '.' } }, { workspacePath: 'D:/repo' });
  check('Git 提交默认上限并透传显式仓库', commitListArgs?.repoPath === '.' && commitListArgs?.limit === undefined && allCommits.success);
  const clippedCommits = formatToolResults([{ success: true, result: { ...commits.result,
    commits: Array.from({ length: 1000 }, (_, index) => ({ ...commitData[0], hash: `${index}`.padStart(40, '0'), subject: `提交-${index}-${'long'.repeat(40)}` })),
  } }], [{ name: 'git_list_commits', arguments: {} }]);
  check('长提交输出截断保留省略下限与范围', clippedCommits.includes('输出已截断')
    && clippedCommits.includes('"omitted_count_lower_bound":1') && clippedCommits.includes('不执行 fetch'));
  for (const arguments_ of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: 2001 }, { limit: '2' }, { limit: null }, { repo_path: 42 }, { repo_path: ' ' }]) {
    const before = commitListCalls;
    const invalid = await executeTool({ name: 'git_list_commits', arguments: arguments_ }, { workspacePath: 'D:/repo' });
    check(`Git 提交调用前拒绝非法参数 ${JSON.stringify(arguments_)}`, !invalid.success && commitListCalls === before);
  }
  let commitCalls = 0;
  let commitArgs: Record<string, unknown> | undefined;
  (window as any).__TAURI_INTERNALS__.invoke = async (command: string, args: Record<string, unknown> = {}) => {
    if (command === 'git_commit') {
      commitCalls++;
      commitArgs = args;
      return { success: true, data: 'committed abc1234' };
    }
    throw new Error(`意外命令: ${command}`);
  };
  check('git_commit 归类为高风险写工具而非只读', isHighRiskTool('git_commit') && !isReadOnlyTool('git_commit'));
  const commit = await executeTool({ name: 'git_commit', arguments: { message: '维护：修复' } }, { workspacePath: 'D:/repo' });
  check('git_commit 透传工作区与提交说明', commit.success && commit.result === 'committed abc1234'
    && commitArgs?.repoPath === 'D:/repo' && commitArgs?.message === '维护：修复'
    && commitArgs?.workspacePath === 'D:/repo' && commitCalls === 1);
  const commitExplicit = await executeTool({ name: 'git_commit', arguments: { repo_path: 'D:/other', message: 'x' } }, { workspacePath: 'D:/repo' });
  check('git_commit 显式仓库路径优先于工作区', commitExplicit.success && commitArgs?.repoPath === 'D:/other' && commitCalls === 2);
  for (const arguments_ of [{}, { message: '' }, { message: '   ' }, { message: 'a\0b' }, { message: 42 }, { repo_path: '' }, { repo_path: ' ' }, { repo_path: 7 }]) {
    const before = commitCalls;
    const invalid = await executeTool({ name: 'git_commit', arguments: arguments_ }, { workspacePath: 'D:/repo' });
    check(`git_commit 在宿主调用前拒绝非法参数 ${JSON.stringify(arguments_)}`, !invalid.success && commitCalls === before);
  }
  (window as any).__TAURI_INTERNALS__.invoke = async () => ({ success: true, data: [] });
  const emptyBranches = await executeTool({ name: 'git_list_branches', arguments: {} }, { workspacePath: 'D:/repo' });
  check('空分支清单返回零统计且保留范围', emptyBranches.success && emptyBranches.result.summary.total_count === 0
    && emptyBranches.result.branches.length === 0 && emptyBranches.result.scope.includes('空仓库'));
  (window as any).__TAURI_INTERNALS__.invoke = async () => ({ success: true });
  const missingBranches = await executeTool({ name: 'git_list_branches', arguments: {} }, { workspacePath: 'D:/repo' });
  check('宿主缺分支数据不得伪造空仓库', !missingBranches.success);
  (window as any).__TAURI_INTERNALS__.invoke = async () => ({ success: true, data: ['legacy.txt'] });
  const legacyList = await executeTool({ name: 'git_list_files', arguments: {} }, { workspacePath: 'D:/repo' });
  check('旧宿主缺统计时明确失败而不伪造完整清单', !legacyList.success && legacyList.error?.includes('缺少省略统计') === true);
  (window as any).__TAURI_INTERNALS__.invoke = async () => ({ success: true, data: [],
    commit_list_summary: { limit: 200, returned_count: 0, has_more: false, omitted_count_lower_bound: 0, truncated: false } });
  const emptyCommits = await executeTool({ name: 'git_list_commits', arguments: {} }, { workspacePath: 'D:/repo' });
  check('空提交历史返回零统计且保留范围', emptyCommits.success && emptyCommits.result.commits.length === 0
    && emptyCommits.result.summary.returned_count === 0 && emptyCommits.result.summary.has_more === false
    && emptyCommits.result.scope.includes('分离 HEAD'));
  (window as any).__TAURI_INTERNALS__.invoke = async () => ({ success: true });
  const missingCommits = await executeTool({ name: 'git_list_commits', arguments: {} }, { workspacePath: 'D:/repo' });
  check('宿主缺提交数据不得伪造空历史', !missingCommits.success);
  (window as any).__TAURI_INTERNALS__.invoke = async () => ({ success: true, data: [commitData[0]] });
  const legacyCommits = await executeTool({ name: 'git_list_commits', arguments: {} }, { workspacePath: 'D:/repo' });
  check('旧宿主缺提交统计时明确失败而不伪造', !legacyCommits.success && legacyCommits.error?.includes('缺少省略统计') === true);
  (window as any).__TAURI_INTERNALS__.invoke = async () => { throw new Error('原生环境查询失败'); };
  const unavailable = await executeTool({ name: 'get_runtime_environment', arguments: {} });
  check('查询失败不得伪造本机信息', !unavailable.success && unavailable.error?.includes('原生环境查询失败') === true);

  const failed = checks.filter((item) => !item.pass);
  for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  if (failed.length) process.exit(1);
}

run().catch((error) => { console.error(error); process.exit(1); });
