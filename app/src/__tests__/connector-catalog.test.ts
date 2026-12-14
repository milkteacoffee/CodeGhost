// 连接器目录（MCP Server 预设）
//
// 目录最容易出的两类问题都不是「装不上」：
//   1. 把密钥写进预设，用户以为已经配好了；
//   2. 参数解析不出来，或者带空格的路径被拆成两个参数，于是 server 起不来还看不出原因。
// 所以这里重点验证参数渲染与「不写密钥」。
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __TAURI_INTERNALS__: { invoke: async () => ({ success: true, data: [] }) },
};

const {
  CONNECTOR_CATEGORY_LABELS,
  CONNECTOR_PRESETS,
  CONNECTOR_WORKSPACE_TOKEN,
  connectorCatalogInvariant,
  connectorNeedsWorkspace,
  connectorToMcpServer,
  findConnectorPreset,
  installConnector,
  installedConnectorIds,
  listConnectorCatalog,
  renderConnectorArgs,
} = await import('../api/connectorCatalog');
const { splitArgs } = await import('../api/mcp');
const { newMcpServer } = await import('../api/agentSettings');

// ── 一、目录完整性 ───────────────────────────────────────────────
assert(CONNECTOR_PRESETS.length >= 6, '连接器目录要有实际可用的规模');
const ids = CONNECTOR_PRESETS.map(preset => preset.id);
assert.equal(new Set(ids).size, ids.length, '连接器 id 必须唯一');
for (const preset of CONNECTOR_PRESETS) {
  assert(preset.name.trim(), `${preset.id} 缺少名称`);
  assert(preset.summary.trim(), `${preset.id} 缺少一句话说明`);
  assert(preset.access.trim(), `${preset.id} 必须写明能访问什么，否则用户没法判断权限面`);
  assert(preset.requires.trim(), `${preset.id} 必须写明运行前置条件`);
  assert(CONNECTOR_CATEGORY_LABELS[preset.category], `${preset.id} 的分类没有可读标签`);
  assert.equal(preset.transport, 'stdio', `${preset.id} 本轮只收录 stdio`);
}

// ── 二、硬不变量 ─────────────────────────────────────────────────
for (const preset of CONNECTOR_PRESETS) {
  assert.equal(connectorCatalogInvariant(preset), undefined, `${preset.id} 违反目录不变量`);
  // 参数必须能被真正的解析器解析，且解析结果非空、无空片段。
  const parsed = splitArgs(renderConnectorArgs(preset, 'D:/repo'));
  assert(parsed.length >= 1, `${preset.id} 的参数解析为空`);
  assert(parsed.every(arg => arg.length > 0), `${preset.id} 的参数解析出空片段`);
  assert(parsed[0] !== preset.command, `${preset.id} 的参数里不应重复启动程序本身`);
}
// 不变量本身要能真的报错，否则它只是装饰。
assert.match(connectorCatalogInvariant({ ...CONNECTOR_PRESETS[0], transport: 'http' as any })!, /只收录 stdio/);
assert.match(connectorCatalogInvariant({ ...CONNECTOR_PRESETS[0], command: '  ' })!, /启动程序/);
assert.match(connectorCatalogInvariant({ ...CONNECTOR_PRESETS[0], env: [{ key: 'BAD KEY', hint: 'x' }] })!, /环境变量键名/);

// ── 三、目录不写密钥 ─────────────────────────────────────────────
for (const preset of CONNECTOR_PRESETS) {
  for (const item of preset.env) {
    assert(/^[A-Za-z0-9_-]+$/.test(item.key), `${preset.id} 的环境变量键名不合法`);
    assert(item.hint.trim(), `${preset.id} 的 ${item.key} 必须说明去哪拿`);
    // 预设只允许出现键名，不允许出现「键=值」形态的占位值。
    assert(!preset.args.includes(item.key), `${preset.id} 不得把凭据写进启动参数`);
  }
  const built = connectorToMcpServer(preset, { workspacePath: 'D:/repo' });
  assert.equal(built.server!.env, '', `${preset.id} 添加时不得写入任何环境变量占位值`);
}

// ── 四、工作区占位符与路径引号 ───────────────────────────────────
const filesystem = findConnectorPreset('filesystem')!;
assert.equal(connectorNeedsWorkspace(filesystem), true);
assert.equal(connectorNeedsWorkspace(findConnectorPreset('fetch')!), false, '不依赖目录的连接器不需要工作区');

assert(renderConnectorArgs(filesystem, 'D:/repo').includes('D:/repo'));
assert.equal(renderConnectorArgs(filesystem, 'D:/repo').includes(CONNECTOR_WORKSPACE_TOKEN), false, '占位符必须被替换干净');
assert.equal(renderConnectorArgs(filesystem, 'D:/repo').includes('"D:/repo"'), false, '无空格的路径不加引号');
// 带空格的路径必须加引号，否则会被拆成两个参数、server 直接起不来。
const spaced = renderConnectorArgs(filesystem, 'D:/My Projects/repo');
assert(spaced.includes('"D:/My Projects/repo"'), '带空格的路径必须加引号');
assert.deepEqual(splitArgs(spaced).slice(-1), ['D:/My Projects/repo'], '加引号后仍解析成一个参数');
assert.deepEqual(splitArgs(renderConnectorArgs(findConnectorPreset('git')!, 'D:/My Projects/repo')).slice(-1), ['D:/My Projects/repo']);

// ── 五、物化成 MCP 配置 ──────────────────────────────────────────
const built = connectorToMcpServer(filesystem, { workspacePath: 'D:/repo' });
assert.equal(built.error, undefined);
const server = built.server!;
assert.equal(server.connectorId, 'filesystem', '留下来源标记');
assert.equal(server.name, filesystem.name);
assert.equal(server.transport, 'stdio');
assert.equal(server.endpoint, filesystem.command, 'stdio 的启动程序放在 endpoint 字段');
assert(server.args.includes('D:/repo'));
assert.equal(server.enabled, false, '添加后必须默认停用');
assert.equal(server.autoConnect, false, '不得自动连接');
assert.equal(server.env, '');
assert.equal(server.headers, '');
assert.equal(server.authMode, 'headers');
assert.equal(connectorToMcpServer(filesystem, { workspacePath: 'D:/repo', id: 'fixed' }).server!.id, 'fixed', '允许调用方指定 id');

const noWorkspace = connectorToMcpServer(filesystem);
assert.equal(noWorkspace.server, undefined, '需要目录的连接器没有工作区时不产生配置');
assert.match(noWorkspace.error!, /选择工作区/);
const noWorkspaceNeeded = connectorToMcpServer(findConnectorPreset('fetch')!);
assert(noWorkspaceNeeded.server, '不依赖目录的连接器在未选工作区时也能添加');

// ── 六、一键添加的幂等与纯函数性 ─────────────────────────────────
const existing = [{ ...newMcpServer(), id: 'mine', name: '我的 Server' }];
const before = existing.map(item => item.id);

const first = installConnector(existing, 'fetch');
assert.equal(first.installed, true);
assert.equal(first.servers.length, 2, '在已有配置后追加，不覆盖');
assert.deepEqual(first.servers.map(item => item.id).slice(0, 1), before);
assert.deepEqual(existing.map(item => item.id), before, '纯函数：不修改传入数组');

const second = installConnector(first.servers, 'fetch');
assert.equal(second.installed, false, '同一连接器不重复添加');
assert.match(second.reason!, /已经添加过/);
assert.equal(second.servers.length, 2, '重复添加不会让列表膨胀');

const unknown = installConnector(existing, 'not-exist');
assert.equal(unknown.installed, false);
assert.match(unknown.reason!, /未找到该连接器/);
assert.deepEqual(unknown.servers.map(item => item.id), before, '未知 id 不产生改动');

const blocked = installConnector(existing, 'filesystem');
assert.equal(blocked.installed, false);
assert.match(blocked.reason!, /选择工作区/, '缺工作区时明确拒绝而不是塞一个空路径');

// ── 七、已添加识别与目录查询 ─────────────────────────────────────
assert.deepEqual(installedConnectorIds(existing), []);
assert.deepEqual(installedConnectorIds(first.servers), ['fetch']);
assert.deepEqual(installedConnectorIds(first.servers.map(item => ({ ...item, connectorId: ' ' }))), [], '空白标记不算已添加');

assert.equal(listConnectorCatalog().length, CONNECTOR_PRESETS.length);
for (const category of Object.keys(CONNECTOR_CATEGORY_LABELS) as Array<keyof typeof CONNECTOR_CATEGORY_LABELS>) {
  const scoped = listConnectorCatalog(category);
  assert(scoped.length > 0, `${category} 分类下没有连接器，标签就是死配置`);
  assert(scoped.every(preset => preset.category === category));
}
assert.equal(findConnectorPreset('not-exist'), undefined);

// 全部连接器都能装进来，且互不冲突
let all = [...existing];
for (const preset of CONNECTOR_PRESETS) {
  const result = installConnector(all, preset.id, { workspacePath: 'D:/My Projects/repo' });
  assert.equal(result.installed, true, `${preset.id} 应当可以添加`);
  all = result.servers;
}
assert.equal(all.length, existing.length + CONNECTOR_PRESETS.length);
assert.equal(new Set(installedConnectorIds(all)).size, CONNECTOR_PRESETS.length);
assert(all.filter(item => item.connectorId).every(item => item.enabled === false), '批量添加后全部保持停用');

console.log('连接器目录：目录完整性、只收录 stdio、不写密钥、路径引号与解析、添加幂等通过');
