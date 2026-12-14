export function interactionBackendFixture(environment = globalThis) {
  const { window, Storage, localStorage, PerformanceObserver } = environment;
  const disk = new Map();
  const handlers = new Map();
  const callbacks = new Map();
  let next = 1;
  const fixture = { calls: [], unknown: [], disk, handlers, writes: [], kvWrites: [] };
  const originalSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (this === localStorage) fixture.writes.push(key);
    return originalSetItem.call(this, key, value);
  };
  window.__interactionBackend = fixture;
  window.__interactionLongTasks = [];
  new PerformanceObserver(list => {
    window.__interactionLongTasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration })));
  }).observe({ type: 'longtask', buffered: false });
  const resource = { cpuPercent: 1, gpuPercent: 1, systemMemoryUsedBytes: 2147483648,
    systemMemoryTotalBytes: 17179869184, processMemoryBytes: 104857600, agentMemoryLimitBytes: 4294967296,
    memoryLimitSupported: true, sampledAtMs: 0 };
  const invoke = async (command, args = {}) => {
    fixture.calls.push(command);
    if (command === 'persistent_kv_migrate_secrets') return 0;
    if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
    if (command === 'persistent_kv_get') return disk.get(args.key) ?? null;
    if (command === 'persistent_kv_sync_snapshot') return Promise.all(['codeghost.provider-config.v1','codeghost.prefs.v1','codeghost.sessions'].map(async key=>{
      const value=disk.get(key)??null;
      const revision=value===null?'absent':Array.from(new Uint8Array(await window.crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
      const changed=args.known?.[key]!==revision;
      return {key,revision,changed,...(changed&&(key!=='codeghost.sessions'||value===null)?{value}:{})};
    }));
    if (command === 'persistent_kv_set') { fixture.kvWrites.push(args.key); disk.set(args.key, args.value); return null; }
    if (command === 'persistent_kv_remove') { disk.delete(args.key); return null; }
    if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
      const guards = command === 'persistent_kv_compare_exchange_guarded' ? args.guards : [];
      if (!Array.isArray(guards) || guards.length > 16) throw new Error('存储快照保护条件无效或超过安全上限');
      const keys = new Set([args.key]);
      for (const guard of guards) {
        if (keys.has(guard.key)) throw new Error('存储快照保护条件无效');
        keys.add(guard.key);
      }
      const currentValue = disk.get(args.key) ?? null;
      if (currentValue !== args.expected || guards.some(guard => (disk.get(guard.key) ?? null) !== guard.expected)) {
        return { swapped: false, currentValue };
      }
      if (args.value === null) disk.delete(args.key); else disk.set(args.key, args.value);
      return { swapped: true, currentValue: args.value };
    }
    if (command === 'get_account_status') return { loggedIn: false };
    if (command === 'shell_backend_status') return { config: { backend: 'local' }, runs: [] };
    if (command === 'external_agent' && args.request.command === 'read') return { configs: [] };
    if (command === 'external_agent' && args.request.command === 'usageHistory') return { version: 1, runs: [], omitted: 0 };
    if (command === 'code_workspace' && args.payload.command === 'status') return {
      workspacePath: args.workspacePath, frameworks: [], vectorAvailable: false, networkRequests: 0,
      index: { workspace_path: args.workspacePath, languages: [], files: 0, symbols: 0, changed_files: 0, last_updated_ms: 0 },
      policy: { algorithm: 'keyword', deduplicate: true, threshold: 0, ignoreRules: '' }, policyRevision: 'fixture',
    };
    if (command === 'model_trace_status') return { mode: 'off', retentionDays: 1, directory: 'D:/fixture/log',
      fileCount: 0, totalBytes: 0, maxTotalBytes: 33554432, maxFiles: 128 };
    if (command === 'local_file_browser') {
      const request = args.request;
      if (request.action === 'open') return { root: 'D:/fixture/interaction-project', token: 'fixture-grant', path: '',
        entries: [{ name: 'src', path: 'src', directory: true }], omitted: false };
      if (request.action === 'list') return { path: request.path, entries: [], omitted: false };
      if (request.action === 'close') return null;
    }
    if (command === 'get_default_chat_workspace') return { path: 'D:/fixture/interaction-project', name: '默认对话目录', has_git: false };
    if (command === 'get_system_resources' || command === 'set_agent_memory_limit') return resource;
    if (command === 'execution_log_status') return { configured: true, active: true, directory: 'D:/fixture/log',
      defaultDirectory: 'D:/fixture/log', fileCount: 0, totalBytes: 0, retentionDays: 14, maxTotalBytes: 33554432 };
    if (command === 'plugin:event|listen') { handlers.set(args.handler, { event: args.event, callback: callbacks.get(args.handler) }); return args.handler; }
    if (command === 'plugin:event|unlisten') { handlers.delete(args.eventId); return null; }
    if (command === 'plugin:window|is_maximized') return false;
    if (command === 'git_status') return { success: true, data: { branch: 'main', files: [], is_clean: true } };
    if (command === 'git_list_branches') return { success: true, data: [{ name: 'main', current: true, remote: false, upstream: '', localName: 'main' }] };
    if (command === 'git_list_commits' || command === 'git_list_worktrees') return { success: true, data: [] };
    if (['get_workspace_info', 'set_workspace_root', 'authorize_workspace'].includes(command)) return { path: 'D:/fixture/interaction-project', name: '合成项目', branch: 'main', has_git: true };
    if (['mcp_list_servers', 'mcp_list_tools', 'list_project_skills', 'list_processes', 'list_knowledge'].includes(command)) return [];
    if (command === 'get_project_agent_config') return null;
    if (command === 'command_sandbox_status') return { available: false, enabled: false, reason: '合成后端', capability_note: '未执行原生命令', failure_policy: 'refuse' };
    if (command === 'refresh_workspace_index') return { workspace_path: 'D:/fixture/interaction-project', files: 0, symbols: 0, changed_files: 0, last_updated_ms: 0 };
    if (command === 'path_exists') return false;
  if (command === 'list_configured_providers') return [];
  if (command === 'get_api_key') return null;
    if (command === 'refactor_operation') return { batches: [], isolations: [] };
    if (command === 'codeghost_update_capability') return { supported: false, reason: '独立性能夹具不替换程序' };
    if (command === 'codeghost_recovery_status') return { supported: false, reason: '独立夹具不访问实际恢复目录', points: [], unavailable: 0, retention: 2, currentSha256: null };
    if (command === 'plugin:http|fetch') throw '合成网络离线；不访问官网';
    if (command === 'knowledge_operation') throw '合成项目没有知识目录';
    if (['local_tool_begin', 'local_tool_library_begin', 'local_tool_maintenance_begin', 'local_tool_transfer_begin'].includes(command)) {
      throw new Error('合成性能场景不访问本地工具资产');
    }
    if (command === 'list_checkpoints') return [];
    if (command === 'discover_local_components') return { workspacePath: 'D:/fixture/interaction-project', components: [], warnings: [] };
    if (command === 'discover_project_check_report') return { checks: [], unavailable: [] };
    fixture.unknown.push(command); throw new Error('合成性能测试拒绝原生操作：' + command);
  };
  window.__TAURI_INTERNALS__ = { invoke, transformCallback: callback => { const id = next++; callbacks.set(id, callback); return id; },
    unregisterCallback: id => callbacks.delete(id), metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } };
  window.__TAURI__ = { core: { invoke } };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
}
