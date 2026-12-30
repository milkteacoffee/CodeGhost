import { invoke } from '@tauri-apps/api/core';
import catalog from '../data/builtinSkills.generated.json';
import { getAgentSettings, type AgentSettings } from './agentSettings';
import { conventionPrompt, conventionSummary, isCodingMemory, safeConventionLine, validCheckHint, type ConventionEntry, type ConventionMemory } from './conventionNotes';
import { readProjectInstructions, splitSkillDocument, type ProjectInstructionFile } from './instructions';
import { permissionPolicyFor, type PermissionPolicy } from './permissionPolicy';
import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { loadProjectAgentConfig, PROJECT_CONFIG_PATH } from './projectConfig';
import { listProjectMemories } from './projectMemory';
import { abortable } from './requestDeadline';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { availableSkillMetadata } from './skillRegistry';
import { verificationDigest } from './verificationIdentity';

export type { ConventionMemory } from './conventionNotes';
export const CONVENTIONS_CHANGED_EVENT = 'codeghost:project-conventions';
const skillName = 'codeghost-alibaba-style';
// 兼容 CLI 以单文件分阶段初始化内置技能。仅在确实需要兜底时读取摘要。
function builtinSummary(): string {
  const builtin = catalog.find(skill => skill.name === skillName);
  return builtin ? splitSkillDocument(builtin.content).body.split(/\r?\n\r?\n/)[0] : '';
}
const summaryRevision = 2;
type Source = Omit<ConventionEntry, 'items' | 'check'> & { content?: string };
interface Scan { files: Source[]; partial: boolean }

function storageKey(workspacePath: string): string {
  const workspace = sessionWorkspaceKey(workspacePath);
  if (!workspace) throw new Error('请先选择有效的项目目录');
  return 'codeghost.project-conventions.v1.' + verificationDigest(workspace);
}

function validSource(file: Source): boolean {
  return file && ['instruction', 'guide', 'config', 'helper'].includes(file.kind)
    && typeof file.path === 'string' && file.path.length <= 512 && new TextEncoder().encode(file.path).length <= 512
    && !/[\p{Cc}<>"\\:|\u2028\u2029\u202a-\u202e\u2066-\u2069]|(?:^|\/)\.env|credentials?|secret|password|private[_-]?key|api[_-]?key|access_token|id_ed25519|id_rsa/iu.test(file.path)
    && file.path.split('/').every(part => part && part !== '.' && part !== '..')
    && typeof file.stamp === 'string' && /^[a-f0-9]{64}$/.test(file.stamp);
}

function parseMemory(raw: string | null): ConventionMemory | null {
  if (!raw || raw.length > 256_000) return null;
  try {
    const memory: ConventionMemory = JSON.parse(raw);
    if (memory.revision !== summaryRevision || typeof memory.partial !== 'boolean' || !Number.isSafeInteger(memory.updatedAt)
      || !Array.isArray(memory.entries) || memory.entries.length > 54
      || !memory.entries.every(file => validSource(file) && Array.isArray(file.items) && file.items.length <= 16
        && (file.check === undefined || file.kind === 'guide' && validCheckHint(file.check))
        && file.items.every(item => typeof item === 'string' && item.length <= 200 && safeConventionLine(item)))) return null;
    return memory;
  } catch { return null; }
}

export async function readConventionMemory(workspacePath: string): Promise<ConventionMemory | null> {
  return parseMemory(await readPersistentItem(storageKey(workspacePath)));
}

async function replace(key: string, before: string | null, after: string | null): Promise<void> {
  if (before === after) return;
  const result = await compareExchangePersistentItem(key, before, after);
  if (!result.swapped) throw new Error('项目规范缓存已更新，请重新查看');
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent?.(new CustomEvent(CONVENTIONS_CHANGED_EVENT));
  }
}

export async function clearConventionMemory(workspacePath: string): Promise<void> {
  const key = storageKey(workspacePath);
  await replace(key, await readPersistentItem(key), null);
}

function mayScan(policy: PermissionPolicy): boolean {
  // 原生枚举不逐个发起工具审批。有读取限制时不做自动扫描，保留正常工具的审批路径。
  return ![...policy.deny, ...policy.ask].some(({ tool }) =>
    ['*', 'read_file', 'read_files', 'list_dir', 'list_project_files', 'read_project_conventions'].includes(tool));
}

async function collect(workspacePath: string, instructions: ProjectInstructionFile[], force: boolean, signal?: AbortSignal) {
  const key = storageKey(workspacePath);
  signal?.throwIfAborted();
  const raw = await abortable(readPersistentItem(key), signal);
  const old = force ? null : parseMemory(raw);
  const previous = old?.entries.filter(entry => entry.kind !== 'instruction').map(({ path, stamp }) => ({ path, stamp })) ?? [];
  signal?.throwIfAborted();
  const result = await abortable(invoke<Scan>('read_project_conventions', { workspacePath, previous }), signal);
  if (!Array.isArray(result?.files) || result.files.length > 48 || typeof result.partial !== 'boolean') {
    throw new Error('无法确认项目规范扫描结果');
  }
  const sources: Source[] = instructions.filter(file => file.content.trim()).map(({ path, content }) =>
    ({ path, content, stamp: verificationDigest(content), kind: 'instruction' }));
  const entries: ConventionEntry[] = [];
  let partial = result.partial;
  for (const file of [...sources, ...result.files]) {
    if (!validSource(file) || entries.some(entry => entry.path === file.path)) { partial = true; continue; }
    const { path, kind, stamp, content } = file;
    const cached = old?.entries.find(entry => entry.path === path && entry.kind === kind && entry.stamp === stamp);
    if (cached) { entries.push(cached); continue; }
    if (typeof content !== 'string') { partial = true; continue; }
    if (!content.trim()) continue;
    const summary = conventionSummary(kind, path, content);
    entries.push({ path, kind, stamp, ...summary, items: summary.items.filter(safeConventionLine) });
  }
  signal?.throwIfAborted();
  if (old && old.partial === partial && JSON.stringify(old.entries) === JSON.stringify(entries)) return old;
  const memory: ConventionMemory = { entries, partial, updatedAt: Date.now(), revision: summaryRevision };
  await replace(key, raw, JSON.stringify(memory));
  return memory;
}

function enabled(settings: AgentSettings) {
  return settings.projectRulesEnabled && settings.projectConventionsEnabled !== false;
}

export async function refreshConventionMemory(workspacePath: string): Promise<ConventionMemory> {
  if (!enabled(getAgentSettings()) || !mayScan(await permissionPolicyFor(workspacePath))) {
    throw new Error('项目规则设置或文件读取策略不允许扫描');
  }
  const files = await readProjectInstructions(workspacePath);
  const config = await loadProjectAgentConfig(workspacePath);
  return collect(workspacePath, config?.instructions
    ? [...files, { path: PROJECT_CONFIG_PATH, content: config.instructions }] : files, true);
}

export function conventionFallback(settings: AgentSettings, workspacePath: string): 'project' | 'builtin' | 'off' {
  const explicit = listProjectMemories(workspacePath).some(item => item.enabled
    && isCodingMemory(item.title, item.content, item.pinned));
  if (explicit) return 'project';
  return availableSkillMetadata(settings, [], workspacePath)
    .some(skill => skill.kind === 'builtin' && skill.name === skillName) ? 'builtin' : 'off';
}

export async function projectConventionContext(workspacePath: string, query: string, files: ProjectInstructionFile[],
  policy: PermissionPolicy, signal?: AbortSignal): Promise<string> {
  const settings = getAgentSettings();
  if (!enabled(settings) || !mayScan(policy)) return '';
  try {
    const memory = await collect(workspacePath, files, false, signal);
    signal?.throwIfAborted();
    const useBuiltin = conventionFallback(settings, workspacePath) === 'builtin';
    return conventionPrompt(memory, query, useBuiltin ? builtinSummary() : '');
  } catch {
    signal?.throwIfAborted();
    // 不能把读取错误当成“没有规范”，也不能用已经失效的上次结果。
    return '本次未能整理项目规范。修改前请先在授权范围内核对目标目录规则和已有封装。';
  }
}
