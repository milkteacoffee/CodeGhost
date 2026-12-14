import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatMcpToolListing,
  MCP_PROGRESSIVE_DISCOVERY_THRESHOLD,
  searchMcpToolCatalog,
} from '../api/mcpDiscovery';
import type { McpToolInfo } from '../api/mcp';

function tool(index: number, overrides: Partial<McpToolInfo> = {}): McpToolInfo {
  return {
    server_id: `server-${index % 2}`,
    server_name: `Server ${index % 2}`,
    name: `tool_${index}`,
    description: `Utility ${index}`,
    input_schema: { type: 'object', properties: { value: { type: 'string' } } },
    ...overrides,
  };
}

test('up to 30 tools retain the complete small directory and 31 switch to a lightweight index', () => {
  const small = Array.from({ length: MCP_PROGRESSIVE_DISCOVERY_THRESHOLD }, (_, index) => tool(index));
  assert.deepEqual(formatMcpToolListing(small), { progressive: false, total: 30, tools: small });
  const large = [...small, tool(30)];
  const listing = formatMcpToolListing(large);
  assert.equal(listing.progressive, true);
  if (!listing.progressive) throw new Error('Expected progressive discovery');
  assert.equal(listing.total, 31);
  assert.equal(listing.servers.length, 2);
  assert.match(listing.instruction, /mcp_search_tools/);
  assert.equal('tools' in listing, false, 'large catalog does not return all tool schemas');
});

test('tool search ranks exact names and returns a standard usage contract with the input schema', () => {
  const catalog = [
    tool(1, { name: 'search_files', description: 'Find files by name in the workspace.' }),
    tool(2, { name: 'read_file', description: 'Read a file from the workspace.' }),
    tool(3, { server_name: 'Search Provider', description: '' }),
  ];
  const results = searchMcpToolCatalog(catalog, 'search files', 2);
  assert.deepEqual(results.map(result => result.name), ['search_files', 'tool_3']);
  assert.equal(results[0].usage.whenToUse, 'Find files by name in the workspace.');
  assert.match(results[0].usage.whenNotToUse, /不要调用/);
  assert.deepEqual(results[0].usage.inputs, catalog[0].input_schema);
  assert.match(results[0].usage.outputs, /原始结果/);
  assert.match(results[0].usage.successCriteria, /不把受理或空结果视为任务完成/);
  assert.match(results[1].usage.whenToUse, /未提供用途描述/);
});

test('tool search validates its query and result limit before scanning the catalog', () => {
  assert.throws(() => searchMcpToolCatalog([], '  '), /query 不能为空/);
  assert.throws(() => searchMcpToolCatalog([], 'read', 0), /1 到 8/);
  assert.throws(() => searchMcpToolCatalog([], 'read', 9), /1 到 8/);
  const oversized = tool(8, { description: 'search oversized input', input_schema: { type: 'object', payload: 'x'.repeat(5_000) } });
  assert.throws(() => searchMcpToolCatalog([oversized], 'oversized'), /超过 4 KiB/);
});

console.log('MCP discovery test passed: threshold, lightweight listing, ranking, contracts and bounds');
