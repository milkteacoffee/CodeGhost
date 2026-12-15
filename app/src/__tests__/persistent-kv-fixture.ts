import { createHash } from 'node:crypto';

export function createPersistentKvFixture(fallback: (command: string, args?: Record<string, unknown>) => Promise<unknown>, disk = new Map<string, string>()) {
  const calls = new Map<string, string>();
  return async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (command === 'prepare_file_action') return crypto.randomUUID().replaceAll('-', '').repeat(2);
    if (command === 'discard_file_action') return;
    if (command === 'prepare_process_action') return crypto.randomUUID().replaceAll('-', '').repeat(2);
    if (command === 'discard_process_action') return;
    if (command === 'mcp_prepare_call') {
      const ticket = crypto.randomUUID().replaceAll('-', '').repeat(2);
      calls.set(ticket, JSON.stringify([args?.serverId, args?.toolName, args?.arguments]));
      return ticket;
    }
    if (command === 'mcp_discard_call') { calls.delete(String(args?.ticket)); return; }
    if (command === 'mcp_call_tool') {
      const key = String(args?.ticket);
      const expected = calls.get(key);
      calls.delete(key);
      if (expected !== JSON.stringify([args?.serverId, args?.toolName, args?.arguments])) throw new Error('MCP 凭据不匹配');
    }
    if (command === 'prepare_command') return { ticket: crypto.randomUUID().replaceAll('-', '').repeat(2), directory: (args?.request as any)?.cwd || '.', environment: '测试宿主' };
    if (command === 'discard_command') return;
    if (command === 'history_request' && args?.operation === 'facts_active') return { items: [], total: 0 };
    const key = String(args?.key ?? '');
    if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
    if (command === 'persistent_kv_get') return disk.get(key) ?? null;
    if (command === 'persistent_kv_history_view') return disk.get('codeghost.sessions') ?? null;
    if (command === 'persistent_kv_sync_snapshot') return ['codeghost.provider-config.v1', 'codeghost.prefs.v1', 'codeghost.sessions'].map(key => {
      const value = disk.get(key) ?? null;
      const revision = value === null ? 'absent' : createHash('sha256').update(value).digest('hex');
      const changed = (args?.known as Record<string, string> | undefined)?.[key] !== revision;
      return { key, revision, changed, ...(changed && (key !== 'codeghost.sessions' || value === null) ? { value } : {}) };
    });
    if (command === 'persistent_kv_set') { disk.set(key, String(args?.value)); return; }
    if (command === 'persistent_kv_remove') { disk.delete(key); return; }
    if (command === 'persistent_kv_migrate_secrets') return 0;
    if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
      const currentValue = disk.get(key) ?? null;
      if (command === 'persistent_kv_compare_exchange_guarded') {
        if (!Array.isArray(args?.guards)) throw new Error('条件写入缺少 guards 数组');
        if (args.guards.some(guard => (disk.get(guard.key) ?? null) !== guard.expected)) return { swapped: false, currentValue };
      }
      if (args?.expected !== currentValue) return { swapped: false, currentValue };
      const value = args?.value as string | null;
      if (value === null) disk.delete(key); else disk.set(key, value);
      return { swapped: true, currentValue: value };
    }
    return fallback(command, args);
  };
}

export function installPersistentKvFixture() {
  const disk = new Map<string, string>();
  for (const target of [window.__TAURI__?.core, window.__TAURI_INTERNALS__]) {
    if (!target?.invoke) continue;
    target.invoke = createPersistentKvFixture(target.invoke, disk) as typeof target.invoke;
  }
  return disk;
}
