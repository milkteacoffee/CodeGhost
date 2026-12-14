import { isAutomaticallyManagedLanguageServer, languageServerConfigurationSignature, type AgentSettings, type LanguageServerConfig } from './agentSettings';
import { languageServerForPath, normalizeLanguageExtensions } from './lsp';

export interface LocalComponent {
  id: string;
  name: string;
  kind: 'runtime' | 'languageServer';
  command: string | null;
  args: string[];
  extensions: string[];
  source: 'bundled' | 'local' | null;
}

export interface LocalComponentReport {
  workspacePath: string;
  components: LocalComponent[];
  warnings: string[];
  checkedDirectories: number;
  omittedDirectories: number;
}

function managedServer(component: LocalComponent, extensions: string[], previous?: LanguageServerConfig): LanguageServerConfig {
  const server = { id: previous?.id ?? 'auto-local-lsp-' + component.id, name: previous?.name ?? component.name,
    command: component.command!, args: component.args.map(argument => JSON.stringify(argument)).join(' '),
    extensions: extensions.join(', '), enabled: previous?.enabled ?? true };
  return { ...server, autoDetected: { componentId: component.id,
    signature: languageServerConfigurationSignature(server), available: extensions.length > 0 } };
}

export function reconcileLocalComponents(settings: AgentSettings, report: LocalComponentReport): AgentSettings {
  const ignored = new Set(settings.ignoredLocalComponents ?? []);
  const manual = settings.languageServers.filter(server => !isAutomaticallyManagedLanguageServer(server));
  const claimed = new Set(manual.flatMap(server => normalizeLanguageExtensions(server.extensions)));
  const languageServers = settings.languageServers.map(server => {
    if (!isAutomaticallyManagedLanguageServer(server)) return server;
    const component = report.components.find(item => item.id === server.autoDetected!.componentId && item.kind === 'languageServer');
    const available = settings.autoDetectLocalComponents !== false && !ignored.has(server.autoDetected!.componentId) && Boolean(component?.command);
    const extensions = normalizeLanguageExtensions((component?.extensions ?? []).join(','))
      .filter(extension => !claimed.has(extension));
    if (!available || !extensions.length) {
      if (!server.enabled) normalizeLanguageExtensions(server.extensions).forEach(extension => claimed.add(extension));
      return { ...server, autoDetected: { ...server.autoDetected!, available: false } };
    }
    extensions.forEach(extension => claimed.add(extension));
    return managedServer(component!, extensions, server);
  });
  if (settings.autoDetectLocalComponents === false) return { ...settings, languageServers };
  for (const component of report.components) {
    if (component.kind !== 'languageServer' || !component.command || ignored.has(component.id)
      || languageServers.some(server => server.autoDetected?.componentId === component.id)) continue;
    const extensions = normalizeLanguageExtensions(component.extensions.join(',')).filter(extension => !claimed.has(extension));
    if (!extensions.length) continue;
    languageServers.push(managedServer(component, extensions));
    extensions.forEach(extension => claimed.add(extension));
  }
  return { ...settings, languageServers };
}

export function editLanguageServer(settings: AgentSettings, id: string, patch: Partial<LanguageServerConfig>): Partial<AgentSettings> {
  const previous = settings.languageServers.find(server => server.id === id);
  const detach = previous && isAutomaticallyManagedLanguageServer(previous)
    && ['command', 'args', 'extensions'].some(key => Object.hasOwn(patch, key));
  return { ignoredLocalComponents: detach
    ? [...new Set([...(settings.ignoredLocalComponents ?? []), previous.autoDetected!.componentId])]
    : settings.ignoredLocalComponents,
  languageServers: settings.languageServers.map(server => server.id !== id ? server : {
    ...server, ...patch, ...(detach ? { autoDetected: undefined } : {}),
  }) };
}

export function removeLanguageServer(settings: AgentSettings, id: string): Partial<AgentSettings> {
  const componentId = settings.languageServers.find(server => server.id === id)?.autoDetected?.componentId;
  return { languageServers: settings.languageServers.filter(server => server.id !== id),
    ignoredLocalComponents: componentId
      ? [...new Set([...(settings.ignoredLocalComponents ?? []), componentId])] : settings.ignoredLocalComponents };
}

export function localComponentStatus(component: LocalComponent, settings: AgentSettings): string {
  if (!component.command) return '未发现 · 不自动安装';
  if (component.kind === 'runtime') return '已接入命令解析 · 使用时验证';
  if ((settings.ignoredLocalComponents ?? []).includes(component.id)) return '已忽略自动配置';
  const server = settings.languageServers.find(item => item.autoDetected?.componentId === component.id);
  if (server && !isAutomaticallyManagedLanguageServer(server)) return '保留手动配置';
  if (server && !server.enabled) return '已配置 · 用户已停用';
  if (server?.autoDetected?.available && automaticLanguageServers(settings).some(item => item.id === server.id)) return '已自动配置 · 按需启动验证';
  return settings.autoDetectLocalComponents === false ? '自动配置已关闭' : '保留现有扩展名配置';
}

export function automaticLanguageServers(settings: AgentSettings): LanguageServerConfig[] {
  if (settings.autoDetectLocalComponents === false) return [];
  return settings.languageServers.filter(server => server.enabled && isAutomaticallyManagedLanguageServer(server)
    && server.autoDetected?.available && normalizeLanguageExtensions(server.extensions)
      .some(extension => languageServerForPath(settings.languageServers, 'file' + extension)?.id === server.id));
}
