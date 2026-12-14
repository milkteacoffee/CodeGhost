import type { Session } from '../data/types';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { projectContains, sessionProjectRoot } from './sessionProjectBinding';
import { ideSessionRevision } from './ideWorkspace';
import { idePublicRevision } from './ideModelRoute';

/** 与配置投影共用公开修订，首次同步无需再读取同一份完整配置。 */
export function ideConfigurationSyncRevision(providers: string | null, prefs: string | null) {
  const configured=JSON.parse(providers??'{"providers":{}}');
  const preference=JSON.parse(prefs??'{}');
  const publicProviders=Object.entries(configured.providers??{}).map(([id,raw])=>{
    const item=raw as Record<string,unknown>;
    return [id,item.displayName,item.groupName,item.parentProviderId,item.enabled,item.baseUrl,item.protocol,item.protocolBaseUrls,item.models,item.modelCapabilities,item.catalogCapabilities,item.localAuth,item.nativeOutput,item.subscriptionGateway];
  });
  return idePublicRevision([publicProviders,preference.providerId,preference.model,preference.themeMode,preference.accentColor,preference.textSize,preference.appearance,preference.promptEnhancement]);
}

/** 同步探针只返回公开修订，不初始化模型、不读取密钥。每次从共享存储取新快照。 */
export async function inspectIdeSync(workspace: string, sessionId: unknown, read: (key: string) => Promise<string | null>) {
  const root = sessionWorkspaceKey(workspace);
  if (!root || sessionId !== undefined && (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{0,256}$/.test(sessionId))) {
    throw new Error('同步范围无效');
  }
  const [providers, prefs, sessionsRaw] = await Promise.all([
    read('codeghost.provider-config.v1'), read('codeghost.prefs.v1'), read('codeghost.sessions'),
  ]);
  const saved = JSON.parse(sessionsRaw ?? '{"work":[]}') as { work: Session[]; nativeRevisions?: Record<string, string> };
  if (!Array.isArray(saved.work)) throw new Error('会话存储格式无效');
  const scoped = saved.work.filter(session => session && projectContains(sessionProjectRoot(session), workspace));
  const matches = scoped.filter(session => session.id === sessionId && !session.archivedAt);
  if (matches.length > 1) throw new Error('会话身份重复');
  const current = matches[0];
  return { operation: 'sync', networkRequests: 0,
    configurationRevision: ideConfigurationSyncRevision(providers,prefs),
    sessionsRevision: idePublicRevision(scoped.map(session => [session.id, session.title, session.updatedAt, session.archivedAt])),
    sessionId: sessionId ?? '', sessionRevision: current ? saved.nativeRevisions?.[current.id] ?? ideSessionRevision(current) : '',
    deleted: Boolean(sessionId && !current), running: current?.status === 'run',
  };
}
