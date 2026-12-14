// ══════════════════════════════════════════════════
// CodeGhost · 连接器目录（MCP Server 预设）
//
// 解决的具体问题：接一个 MCP Server 要自己知道包名、启动参数、环境变量格式、
// 传输方式。README 里那句「MCP 与 Hooks 必须在本机显式导入并启用」说的就是这件事。
// 常见 server 的这三样都是固定的，应该内置。
//
// 三条设计原则：
//
// 1. **只做 stdio，不做远程**。远程 MCP 需要每家自己的 URL 与 OAuth 流程，
//    本机离线无法核实。宁可不提供，也不塞一个可能过期的地址进目录。
//
// 2. **只写占位，不写密钥**。需要凭据的连接器只在界面上提示「需要填写哪个变量」，
//    添加时不写入任何占位密钥——否则用户会以为已经配好了。
//
// 3. **添加后不自动启用**。沿用既有约定：MCP 必须由用户显式启用才参与工具发现。
//    添加动作只是把命令与参数填好，把「能不能用」的决定权留给人。
//
// 诚实边界：包名与参数取自公开的官方 server，但**目录不做在线校验**，
// 包是否仍可安装、参数是否已变更，以运行时的实际报错为准。
// ══════════════════════════════════════════════════
import { newMcpServer, type McpAuthMode, type McpServerConfig, type McpTransport } from './agentSettings';
import { splitArgs } from './mcp';

export type ConnectorCategory = 'filesystem' | 'vcs' | 'web' | 'data' | 'reasoning';

export const CONNECTOR_CATEGORY_LABELS: Record<ConnectorCategory, string> = {
  filesystem: '文件与仓库',
  vcs: '代码托管',
  web: '网络',
  data: '数据',
  reasoning: '推理辅助',
};

export interface ConnectorEnvRequirement {
  key: string;
  hint: string;
}

export interface ConnectorPreset {
  id: string;
  name: string;
  category: ConnectorCategory;
  /** 一句话说明这个连接器提供什么能力。 */
  summary: string;
  /** 它能访问什么——权限面必须写清楚，不能只说「功能强大」。 */
  access: string;
  transport: McpTransport;
  /** stdio 启动程序。 */
  command: string;
  /** stdio 启动参数；`{workspace}` 会被替换成当前工作区。 */
  args: string;
  /** 需要用户自己填写的环境变量；目录只提示键名，不写占位值。 */
  env: readonly ConnectorEnvRequirement[];
  authMode: McpAuthMode;
  /** 运行前置条件（需要哪个运行时）。 */
  requires: string;
}

/** 参数里的工作区占位符。 */
export const CONNECTOR_WORKSPACE_TOKEN = '{workspace}';

export const CONNECTOR_PRESETS: readonly ConnectorPreset[] = [
  {
    id: 'filesystem',
    name: '工作区文件系统',
    category: 'filesystem',
    summary: '让 Agent 通过 MCP 读写工作区文件，路径被限制在指定目录内',
    access: '读写参数里给出的目录（默认当前工作区），不越出该目录',
    transport: 'stdio',
    command: 'npx',
    args: `-y @modelcontextprotocol/server-filesystem ${CONNECTOR_WORKSPACE_TOKEN}`,
    env: [],
    authMode: 'headers',
    requires: 'Node.js（npx）',
  },
  {
    id: 'git',
    name: 'Git 仓库',
    category: 'filesystem',
    summary: '读取提交历史、差异与分支信息，用于排查「哪次改动引入了问题」',
    access: '读写参数里给出的仓库（默认当前工作区）',
    transport: 'stdio',
    command: 'uvx',
    args: `mcp-server-git --repository ${CONNECTOR_WORKSPACE_TOKEN}`,
    env: [],
    authMode: 'headers',
    requires: 'uv（Python 工具链）',
  },
  {
    id: 'fetch',
    name: '网页抓取',
    category: 'web',
    summary: '抓取网页并转成 Markdown，用于查阅在线文档',
    access: '只读网络请求；会把目标 URL 暴露给该 server',
    transport: 'stdio',
    command: 'uvx',
    args: 'mcp-server-fetch',
    env: [],
    authMode: 'headers',
    requires: 'uv（Python 工具链）',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'vcs',
    summary: '读写 issue、PR 与仓库内容，用于跟踪任务与审查',
    access: '访问该 token 授权范围内的仓库与组织',
    transport: 'stdio',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-github',
    env: [{ key: 'GITHUB_PERSONAL_ACCESS_TOKEN', hint: '在 GitHub 设置里创建，最小权限即可' }],
    authMode: 'headers',
    requires: 'Node.js（npx）',
  },
  {
    id: 'sqlite',
    name: 'SQLite 数据库',
    category: 'data',
    summary: '查询与修改指定 SQLite 库，用于核对本地数据',
    access: '读写参数里给出的数据库文件',
    transport: 'stdio',
    command: 'uvx',
    args: `mcp-server-sqlite --db-path ${CONNECTOR_WORKSPACE_TOKEN}`,
    env: [],
    authMode: 'headers',
    requires: 'uv（Python 工具链）',
  },
  {
    id: 'memory',
    name: '知识图谱记忆',
    category: 'reasoning',
    summary: '把实体与关系存成本地文件，用于跨会话保留结构化背景',
    access: '读写该 server 自己的本地存储文件，不访问工作区',
    transport: 'stdio',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-memory',
    env: [],
    authMode: 'headers',
    requires: 'Node.js（npx）',
  },
  {
    id: 'sequential-thinking',
    name: '分步推理',
    category: 'reasoning',
    summary: '把复杂问题拆成可回退的推理步骤，用于规划类任务',
    access: '不访问文件与网络，只提供推理步骤',
    transport: 'stdio',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-sequential-thinking',
    env: [],
    authMode: 'headers',
    requires: 'Node.js（npx）',
  },
];

export function listConnectorCatalog(category?: ConnectorCategory): ConnectorPreset[] {
  return CONNECTOR_PRESETS.filter(preset => !category || preset.category === category);
}

export function findConnectorPreset(id: string): ConnectorPreset | undefined {
  return CONNECTOR_PRESETS.find(preset => preset.id === id);
}

export function connectorNeedsWorkspace(preset: ConnectorPreset): boolean {
  return preset.args.includes(CONNECTOR_WORKSPACE_TOKEN);
}

/** 带空格的路径必须加引号，否则会被 `splitArgs` 拆成两个参数。 */
function quotePath(value: string): string {
  return /\s/.test(value) ? JSON.stringify(value) : value;
}

export function renderConnectorArgs(preset: ConnectorPreset, workspacePath?: string): string {
  if (!connectorNeedsWorkspace(preset)) return preset.args;
  return preset.args.split(CONNECTOR_WORKSPACE_TOKEN).join(quotePath((workspacePath ?? '').trim()));
}

export interface ConnectorBuildResult {
  server?: McpServerConfig;
  error?: string;
}

/**
 * 把连接器物化成一份 MCP 配置。
 *
 * 刻意设置 `enabled: false` 与 `autoConnect: false`：
 * 添加只负责把命令与参数填对，「能不能用」仍由用户显式开启。
 * `env` 一律留空——需要凭据的连接器只提示键名，不写占位密钥。
 */
export function connectorToMcpServer(
  preset: ConnectorPreset,
  options: { workspacePath?: string; id?: string } = {},
): ConnectorBuildResult {
  if (connectorNeedsWorkspace(preset) && !(options.workspacePath ?? '').trim()) {
    return { error: `${preset.name}需要指定目录，请先在会话输入框选择工作区` };
  }
  const args = renderConnectorArgs(preset, options.workspacePath);
  return {
    server: {
      ...newMcpServer(),
      ...(options.id ? { id: options.id } : {}),
      connectorId: preset.id,
      name: preset.name,
      transport: preset.transport,
      endpoint: preset.command,
      args,
      env: '',
      authMode: preset.authMode,
      enabled: false,
      autoConnect: false,
    },
  };
}

/** 已添加的连接器 id（按来源标记识别，不看名字）。 */
export function installedConnectorIds(servers: readonly McpServerConfig[]): string[] {
  const seen = new Set<string>();
  for (const server of servers) {
    if (typeof server.connectorId === 'string' && server.connectorId.trim()) seen.add(server.connectorId.trim());
  }
  return [...seen];
}

export interface InstallConnectorResult {
  servers: McpServerConfig[];
  installed: boolean;
  reason?: string;
}

/** 一键添加：纯函数，只返回新数组；同一连接器不重复添加。 */
export function installConnector(
  servers: readonly McpServerConfig[],
  presetId: string,
  options: { workspacePath?: string; id?: string } = {},
): InstallConnectorResult {
  const preset = findConnectorPreset(presetId);
  if (!preset) return { servers: [...servers], installed: false, reason: '未找到该连接器' };
  if (installedConnectorIds(servers).includes(preset.id)) {
    return { servers: [...servers], installed: false, reason: `${preset.name}已经添加过，可直接在下方配置里修改` };
  }
  const built = connectorToMcpServer(preset, options);
  if (!built.server) return { servers: [...servers], installed: false, reason: built.error };
  return { servers: [...servers, built.server], installed: true };
}

/**
 * 目录的硬不变量，供测试与自检使用。
 *
 * 三件事一旦被破坏，目录就会从「省事」变成「坑人」：
 * 参数解析不出来、需要工作区却没写占位符、以及最要命的——把密钥写进预设。
 */
export function connectorCatalogInvariant(preset: ConnectorPreset): string | undefined {
  if (preset.transport !== 'stdio') return '本轮目录只收录 stdio 连接器，远程地址无法离线核实';
  if (!preset.command.trim()) return 'stdio 连接器必须给出启动程序';
  if (!preset.args.trim()) return '必须给出启动参数';
  if (connectorNeedsWorkspace(preset) && !preset.args.includes(CONNECTOR_WORKSPACE_TOKEN)) return '占位符丢失';
  if (preset.env.some(item => /[:=]/.test(item.key) || !/^[A-Za-z0-9_-]+$/.test(item.key))) return '环境变量键名不符合解析规则';
  if (preset.env.length && preset.args.includes('=')) return '参数里不应内联环境变量赋值';
  if (splitArgs(renderConnectorArgs(preset, '/tmp/example workspace')).some(arg => arg === '')) return '参数解析出空片段';
  return undefined;
}
