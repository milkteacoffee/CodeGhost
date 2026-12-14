import type { McpToolInfo } from './mcp';

export const MCP_PROGRESSIVE_DISCOVERY_THRESHOLD = 30;
const MAX_SEARCH_RESULTS = 8;
const MAX_DESCRIPTION_CHARS = 1_200;
const MAX_INPUT_SCHEMA_BYTES = 4_096;

export type McpToolListing =
  | { progressive: false; total: number; tools: McpToolInfo[] }
  | { progressive: true; total: number; servers: Array<{ server_id: string; server_name: string }>; instruction: string };

export interface McpToolSearchResult {
  server_id: string;
  server_name: string;
  name: string;
  usage: {
    whenToUse: string;
    whenNotToUse: string;
    inputs: Record<string, unknown>;
    outputs: string;
    successCriteria: string;
  };
}

export function formatMcpToolListing(tools: McpToolInfo[]): McpToolListing {
  if (tools.length <= MCP_PROGRESSIVE_DISCOVERY_THRESHOLD) {
    return { progressive: false, total: tools.length, tools };
  }
  const servers = [...new Map(tools.map(tool => [tool.server_id, {
    server_id: tool.server_id,
    server_name: tool.server_name,
  }])).values()];
  return {
    progressive: true,
    total: tools.length,
    servers,
    instruction: '工具数量超过 30。请使用 mcp_search_tools(query) 按当前任务查找工具，读取匹配工具的输入 schema 后再调用。',
  };
}

export function searchMcpToolCatalog(tools: McpToolInfo[], query: string, limit = 8): McpToolSearchResult[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) throw new Error('MCP 工具搜索 query 不能为空');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_RESULTS) {
    throw new Error(`MCP 工具搜索 limit 必须是 1 到 ${MAX_SEARCH_RESULTS} 的整数`);
  }
  const terms = [...new Set(normalizedQuery.split(/\s+/).filter(Boolean))];
  return tools.map(tool => ({ tool, score: scoreTool(tool, normalizedQuery, terms) }))
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score || left.tool.name.localeCompare(right.tool.name))
    .slice(0, limit)
    .map(({ tool }) => {
      const schema = tool.input_schema;
      const schemaBytes = new TextEncoder().encode(JSON.stringify(schema)).byteLength;
      if (schemaBytes > MAX_INPUT_SCHEMA_BYTES) {
        throw new Error(`MCP 工具 ${tool.server_id}/${tool.name} 的输入 schema 超过 4 KiB 上限，未加载到对话上下文`);
      }
      return {
        server_id: tool.server_id,
        server_name: tool.server_name,
        name: tool.name,
        usage: {
          whenToUse: truncateDescription(tool.description)
            || 'MCP Server 未提供用途描述。先结合工具名和输入 schema 判断是否匹配当前目标。',
          whenNotToUse: '当前任务不需要该外部能力，或参数、权限、副作用范围无法确认时不要调用。',
          inputs: schema,
          outputs: '返回 MCP Server 的原始结果，包含文本或结构化内容。',
          successCriteria: '工具调用成功且返回内容满足用户目标；检查错误字段，不把受理或空结果视为任务完成。',
        },
      };
    });
}

function scoreTool(tool: McpToolInfo, query: string, terms: string[]): number {
  const name = tool.name.toLocaleLowerCase();
  const server = tool.server_name.toLocaleLowerCase();
  const description = tool.description.toLocaleLowerCase();
  const combined = `${name} ${server} ${description}`;
  const matches = terms.filter(term => combined.includes(term)).length;
  if (matches === 0) return 0;
  return (name === query ? 100 : name.includes(query) ? 50 : 0)
    + (server.includes(query) ? 20 : 0)
    + (description.includes(query) ? 10 : 0)
    + matches;
}

function truncateDescription(value: string): string {
  return value.trim().slice(0, MAX_DESCRIPTION_CHARS);
}
