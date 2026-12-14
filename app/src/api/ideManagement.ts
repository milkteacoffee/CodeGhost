import { getAgentSettings, newUserSkill, newCustomAgent, newMcpServer, newAgentHook, HOOK_EVENTS, type AgentSettings } from './agentSettings';
import { readProfileItem as readPersistentItem, profileStorageScope, profileStorageIdentity } from './profileStorage';
import { listAvailableSkills, builtinSkillDocuments } from './skillRegistry';
import { readUsageLedger } from './usageLedger';
import { usageOverviewData } from './usageOverview';
import { readUserMemories, newUserMemory, saveUserMemory, deleteUserMemory } from './userMemory';
import { readProjectMemories, newProjectMemory, saveProjectMemory, deleteProjectMemory } from './projectMemory';
import { listKnowledge, readKnowledge, searchKnowledge } from './knowledge';
import { redactCredentialData } from './credentialRedaction';
import type { IdeWorkspaceAction } from './ideWorkspace';
import { removeLanguageServer } from './localComponentConfiguration';
import { BUILTIN_OUTPUT_STYLES } from './outputStyles';

const SETTINGS_KEY = 'codeghost.agent-settings.v1';
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const text = (value: unknown, maximum: number) => {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error('配置内容格式无效');
  return value;
};
export function ideManagementRevision(value: unknown): string {
  let hash = 2166136261;
  const raw = JSON.stringify([value, profileStorageIdentity()]);
  for (let index = 0; index < raw.length; index++) hash = Math.imul(hash ^ raw.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(16) + ':' + raw.length;
}

async function catalog(workspace: string) {
  const settings = getAgentSettings();
  return { revision: ideManagementRevision(await readPersistentItem(SETTINGS_KEY)),
    skills: await listAvailableSkills({ ...settings, skillsEnabled: true }, workspace),
    builtinSkills: builtinSkillDocuments().map(skill => ({ name: skill.name, description: skill.description,
      enabled: !(settings.disabledBuiltinSkills ?? []).includes(skill.name) })),
    userSkills: redactCredentialData(settings.userSkills), agents: redactCredentialData(settings.customAgents),
    mcpServers: settings.mcpServers.map(server => ({ id: server.id, name: server.name, transport: server.transport,
      endpoint: redactCredentialData(server.endpoint), args: redactCredentialData(server.args), enabled: server.enabled,
      autoConnect: server.autoConnect, hasSecrets: Boolean(server.env || server.headers) })),
    skillsEnabled: settings.skillsEnabled };
}

function updateConfiguration(settings: AgentSettings, request: IdeWorkspaceAction) {
  const item = object(request.item);
  const id = typeof item.id === 'string' ? item.id : '';
  if (request.action === 'toggleBuiltinSkill') {
    const name = text(request.name, 100);
    if (!builtinSkillDocuments().some(skill => skill.name === name)) throw new Error('技能不存在');
    settings.disabledBuiltinSkills = (settings.disabledBuiltinSkills ?? []).filter(item => item !== name);
    if (!request.enabled) settings.disabledBuiltinSkills.push(name);
    return;
  }
  const kind = request.action.includes('Skill') ? 'skill' : request.action.includes('Agent') ? 'agent' : request.action.includes('Hook') ? 'hook' : 'mcp';
  const list = kind === 'skill' ? settings.userSkills : kind === 'agent' ? settings.customAgents : kind === 'hook' ? settings.hooks : settings.mcpServers;
  const index = list.findIndex(entry => entry.id === id);
  if (request.action.startsWith('delete')) {
    if (index < 0) throw new Error('配置条目已变化');
    list.splice(index, 1); return;
  }
  const name = text(item.name, 80).trim();
  if (!name) throw new Error('请输入名称');
  const base = index >= 0 ? list[index] : kind === 'skill' ? newUserSkill() : kind === 'agent' ? newCustomAgent() : kind === 'hook' ? newAgentHook() : newMcpServer();
  let next: typeof base;
  if (kind === 'hook') {
    if (!HOOK_EVENTS.includes(item.event as typeof HOOK_EVENTS[number]) || !['command', 'http', 'prompt', 'agent', 'mcp_tool'].includes(String(item.kind))) throw new Error('钩子类型无效');
    next = { ...base, name, enabled: Boolean(item.enabled), event: item.event, kind: item.kind,
      command: text(item.command ?? '', 4096), promptText: text(item.promptText ?? '', 16000),
      agentProfileId: text(item.agentProfileId ?? '', 256), mcpServerId: text(item.mcpServerId ?? '', 256),
      mcpToolName: text(item.mcpToolName ?? '', 256), mcpArguments: text(item.mcpArguments ?? '', 16000) } as typeof base;
    settings.hooksEnabled = true;
  } else if (kind === 'mcp') {
    const transport = item.transport;
    if (!['stdio', 'http', 'sse'].includes(String(transport))) throw new Error('MCP传输方式无效');
    next = { ...base, name, enabled: Boolean(item.enabled), transport, endpoint: text(item.endpoint, 2048),
      args: text(item.args ?? '', 4096), autoConnect: Boolean(item.autoConnect) } as typeof base;
  } else {
    const instructions = text(item.instructions, 16000);
    if (!instructions.trim()) throw new Error('请输入指令内容');
    next = { ...base, name, description: text(item.description ?? '', 500), instructions, enabled: Boolean(item.enabled) };
    if (kind === 'agent') next = { ...next, providerId: text(item.providerId ?? '', 128), model: text(item.model ?? '', 256),
      subagentEnabled: Boolean(item.subagentEnabled) } as typeof base;
  }
  // 旧条目的隐藏字段（凭据、工具白名单和来源）保留；新条目由共享默认值建立。
  if (index >= 0) (list as Array<typeof base>)[index] = next;
  else (list as Array<typeof base>).push(next);
  if (list.length > 200) throw new Error('配置条目已达上限');
  // 未改动的脱敏投影不能覆盖原始配置（例如命令参数里的已有令牌）。
  if (index >= 0) {
    const previous = base as unknown as Record<string, unknown>;
    const updated = next as unknown as Record<string, unknown>;
    for (const key of ['instructions', 'command', 'promptText', 'mcpArguments', 'endpoint', 'args']) {
      if (typeof previous[key] === 'string' && updated[key] === redactCredentialData(previous[key])) updated[key] = previous[key];
    }
  }
}

export async function ideManagement(workspace: string, request: IdeWorkspaceAction): Promise<Record<string, unknown>> {
  if (!request || typeof request.action !== 'string') throw new Error('本地操作格式无效');
  const storage = profileStorageScope(SETTINGS_KEY);
  const stored = await storage.read();
  if (stored !== null) {
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || ['userSkills', 'customAgents', 'mcpServers', 'hooks','languageServers'].some(key => key in parsed
        && !Array.isArray((parsed as Record<string, unknown>)[key]))) throw new Error('Agent配置格式无效，原记录已保留');
  }
  if (request.action === 'catalog') return catalog(workspace);
  if (request.action === 'general' || request.action === 'saveGeneral') {
    const settings = getAgentSettings();
    if (request.action === 'saveGeneral') {
      if (request.revision !== ideManagementRevision(stored)) throw new Error('常规设置已在另一端修改，请刷新后重试');
      const patch = object(request.patch);
      if (Object.keys(patch).some(key => !['autoVerifyAfterEdits', 'outputStyleId'].includes(key))) throw new Error('常规设置字段无效');
      if (patch.autoVerifyAfterEdits !== undefined) {
        if (typeof patch.autoVerifyAfterEdits !== 'boolean') throw new Error('自动验证设置无效');
        settings.autoVerifyAfterEdits = patch.autoVerifyAfterEdits;
      }
      if (patch.outputStyleId !== undefined) {
        const choices = [...BUILTIN_OUTPUT_STYLES, ...settings.customOutputStyles];
        if (!choices.some(style => style.id === patch.outputStyleId)) throw new Error('输出风格不存在');
        settings.outputStyleId = String(patch.outputStyleId);
      }
      if (!(await storage.exchange(stored, JSON.stringify(settings))).swapped) throw new Error('常规设置已变化，原配置已保留');
    }
    return { revision: ideManagementRevision(await readPersistentItem(SETTINGS_KEY)),
      autoVerifyAfterEdits: settings.autoVerifyAfterEdits, outputStyleId: settings.outputStyleId,
      outputStyles: [...BUILTIN_OUTPUT_STYLES, ...settings.customOutputStyles].map(style => ({ id: style.id, name: style.name })) };
  }
  if (request.action === 'languageServers') return {revision:ideManagementRevision(stored),
    languageServers:redactCredentialData(getAgentSettings().languageServers)};
  if (request.action === 'saveLanguageServers') {
    if(request.revision!==ideManagementRevision(stored))throw new Error('语言服务器配置已变化，请刷新后重试');
    if(!Array.isArray(request.servers)||request.servers.length>50)throw new Error('语言服务器配置格式无效');
    const settings=getAgentSettings();
    for(const previous of settings.languageServers)if(!request.servers.some((raw:unknown)=>object(raw).id===previous.id)){
      Object.assign(settings,removeLanguageServer(settings,previous.id));
    }
    const ids=new Set<string>();
    settings.languageServers=request.servers.map(raw=>{
      const item=object(raw);const id=text(item.id,200);
      if(!/^[A-Za-z0-9_-]+$/.test(id)||ids.has(id))throw new Error('语言服务器身份无效或重复');ids.add(id);
      const previous=settings.languageServers.find(server=>server.id===id);
      const next={...previous,id,name:text(item.name,120),command:text(item.command,4096),args:text(item.args,4096),extensions:text(item.extensions,200),enabled:Boolean(item.enabled)};
      for(const key of ['command','args'] as const)if(previous&&next[key]===redactCredentialData(previous[key]))next[key]=previous[key];
      if(next.enabled&&(!next.command.trim()||!next.extensions.trim()))throw new Error('请先填写启动程序与扩展名');
      return next;
    });
    if(!(await storage.exchange(stored,JSON.stringify(settings))).swapped)throw new Error('配置已变化，请刷新后重试');
    return ideManagement(workspace,{action:'languageServers'});
  }
  if (request.action === 'hooks') return { revision: ideManagementRevision(await readPersistentItem(SETTINGS_KEY)),
    hooks: redactCredentialData(getAgentSettings().hooks).map(hook => ({ ...hook, httpHeaders: '' })), events: HOOK_EVENTS };
  if (['saveSkill', 'deleteSkill', 'saveAgent', 'deleteAgent', 'saveMcp', 'deleteMcp', 'toggleBuiltinSkill', 'saveHook', 'deleteHook'].includes(request.action)) {
    const raw = await storage.read();
    if (request.revision !== ideManagementRevision(raw)) throw new Error('配置已在其他窗口更新，请刷新后重试');
    const settings = getAgentSettings();
    updateConfiguration(settings, request);
    if (!(await storage.exchange(raw, JSON.stringify(settings))).swapped) throw new Error('配置已变化，请刷新后重试');
    return request.action.endsWith('Hook') ? ideManagement(workspace, { action: 'hooks' }) : catalog(workspace);
  }
  if (request.action === 'usage') return usageOverviewData(readUsageLedger(), Number(request.days ?? 7));
  if (request.action === 'memory') return { user: await readUserMemories(), project: await readProjectMemories(workspace) };
  if (request.action === 'saveMemory' || request.action === 'deleteMemory') {
    const project = request.scope === 'project';
    const current = project ? await readProjectMemories(workspace) : await readUserMemories();
    const item = object(request.item);
    const expected = current.find(entry => entry.id === item.id);
    if (item.id && (!expected || expected.rev !== item.rev)) throw new Error('记忆已变化，请刷新后重试');
    let result: { ok: boolean; message?: string };
    if (!project) { await storage.read(); }
    if (request.action === 'deleteMemory') {
      if (!expected) throw new Error('记忆不存在');
      result = project ? await deleteProjectMemory(workspace, expected as Parameters<typeof deleteProjectMemory>[1])
        : await deleteUserMemory(expected as Parameters<typeof deleteUserMemory>[0]);
    } else {
      const draft = { ...(expected ?? (project ? newProjectMemory() : newUserMemory())), title: text(item.title, 100),
        content: text(item.content, project ? 2000 : 600), enabled: item.enabled !== false };
      result = project ? await saveProjectMemory(workspace, draft as Parameters<typeof saveProjectMemory>[1], expected as Parameters<typeof saveProjectMemory>[2])
        : await saveUserMemory(draft as Parameters<typeof saveUserMemory>[0], expected as Parameters<typeof saveUserMemory>[1]);
    }
    if (!result.ok) throw new Error(result.message || '记忆保存未完成，请重试');
    return { user: await readUserMemories(), project: await readProjectMemories(workspace) };
  }
  if (request.action === 'knowledge') return { page: request.query
    ? await searchKnowledge(workspace, text(request.query, 200), 30) : await listKnowledge(workspace, Number(request.offset ?? 0)) };
  if (request.action === 'knowledgeRead') return { document: await readKnowledge(workspace, text(request.path, 4096)) };
  throw new Error('此本地操作尚未接入');
}
