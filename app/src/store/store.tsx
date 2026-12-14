import { persistentStorage, readLegacyPersistentItem, updatePersistentItem, syncExternalPersistentItems } from '../api/persistentKv';
import { moveSessionBefore } from '../api/sessionOrder';
import type { SettingsTab } from '../api/settingsViewPrefs';
import { redactCredentialText, redactStreamingCredentialText } from '../api/credentialRedaction';
import { sanitizeSessionStorage, createSessionSerializer } from '../api/sessionPersistence';
import { createSessionWriteQueue } from '../api/sessionWriteQueue';
import { registerPersistentFlusher, reportPersistenceIssue, resolvePersistenceIssue } from '../api/persistentKv';
// ══════════════════════════════════════════════════
// CodeGhost · 全局状态（稳定存储与按需订阅）
// ══════════════════════════════════════════════════
import { createContext, Suspense, use, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Mode, SideTab, ReviewTab, ExecMode, PowerLevel, Session, Message, SessionMemory } from '../data/types';
import { canCompleteSessionCompaction } from '../api/sessionCompaction';
import { recoverInterruptedSession } from '../api/sessionRecovery';
import { isTauri } from '../api/keyring';
import { processSessionId, type RegisteredProcess } from '../api/processes';
import { readRegistry, registryReport } from '../api/processRegistry';
import { captureSessionStartup, parseStartupSessions, readSessionStartup, readStartupSnapshot,
  SESSION_STARTUP_MESSAGES, type SessionStartupResult, type StartupSnapshot } from '../api/sessionStartup';
import { SessionStartupNotice } from '../components/SessionStartupNotice';
import { sanitizeWorkspacePaths } from '../api/workspacePreferences';
import { sessionFileCache } from '../api/sessionFileCache';
import { appendRecordedSessionUsage } from '../api/contextUsage';
import { createReducerStore, selectSnapshot, type ReducerStore } from './reducerStore';
import { applyHistoryPaging, HISTORY_SAVED_EVENT, type HistoryPagingNotice } from '../api/historyPaging';
import { HISTORY_REBASED_EVENT, mergeHistorySnapshots, type HistoryRebaseNotice } from '../api/historyRecovery';
import { DEFAULT_APPEARANCE, normalizeAppearanceOptions, normalizeThemeMode, type AppearanceOptions, type AppearancePatch, type ThemeMode } from '../api/appearance';

export interface AppState {
  draftSeed?: { revision: number; text: string };
  mode: Mode;
  sessionId: string;
  draftKind: 'default' | 'project';
  draftEntryKind?: 'default' | 'project';
  draftRevision: number;
  draftWorkspacePath: string;
  sideTab: SideTab;
  reviewTab: ReviewTab;
  reviewCollapsed: boolean;
  /** 左侧栏收起状态。收起后仍可随时展开，会话数据不受影响。 */
  sidebarCollapsed: boolean;
  activeFile: number;
  providerId: string;
  model: string;
  /** 手动选模优先于已保存的多模型分工；重新保存路由策略后恢复分工。 */
  modelSelectionExplicit: boolean;
  thinking: boolean;
  power: PowerLevel;
  exec: ExecMode;
  chips: string[] | null;
  mmProvider: string;
  ctxUsed: number;
  ctxMax: number;
  // 弹窗
  modalModels: boolean;
  modalSettings: boolean;
  /** One-shot destination for the daily spending shortcut; never persisted. */
  settingsInitialTab?: SettingsTab;
  settingsModelFocus?: 'name' | { reasoningModel: string };
  modalCtx: boolean;
  // 模型下拉
  modelPanelOpen: boolean;
  execPanelOpen: boolean;
  // 对话状态
  sending: boolean;
  streamText: string;
  // toast
  toast: string | null;
  themeMode: ThemeMode;
  themeColor: string;
  accentColor: string;
  textSize: 'standard' | 'large';
  appearance: AppearanceOptions;
  sessions: Record<Mode, Session[]>;
  workspacePath: string;
  /** 新建会话未显式选择目录时使用的默认工作区。 */
  defaultWorkspacePath: string;
  /** 最近使用的工作区，供新会话快速切换。 */
  recentWorkspacePaths: string[];
  /** 每次 Agent 真实改动工作区后自增，用于触发审查区立即刷新。 */
  workspaceRevision: number;
  /** 最近一次被 Agent 改动的文件路径，审查区刷新后自动选中它。 */
  focusPath: string;
}

export const initialState: AppState = {
  mode: 'work',
  sessionId: '',
  draftKind: 'default',
  draftRevision: 0,
  draftWorkspacePath: '',
  sideTab: 'sessions',
  reviewTab: 'changes',
  reviewCollapsed: true,
  sidebarCollapsed: true,
  activeFile: 0,
  providerId: 'anthropic',
  model: '',
  modelSelectionExplicit: false,
  thinking: true,
  power: '中',
  exec: 'autoedit',
  chips: null,
  mmProvider: 'anthropic',
  ctxUsed: 0,
  ctxMax: 200000,
  modalModels: false,
  modalSettings: false,
  modalCtx: false,
  modelPanelOpen: false,
  execPanelOpen: false,
  sending: false,
  streamText: '',
  toast: null,
  themeMode: 'dark',
  themeColor: '#0a0e17',
  accentColor: '#3ec6ff',
  textSize: 'standard',
  appearance: { ...DEFAULT_APPEARANCE },
  sessions: { work: [] },
  workspacePath: '',
  defaultWorkspacePath: '',
  recentWorkspacePaths: [],
  workspaceRevision: 0,
  focusPath: '',
};

export type Action =
  | { type: 'MOVE_SESSION'; payload: { id: string; targetId: string } }
  | { type: 'SYNC_MODEL_PREFERENCE'; payload: Partial<Prefs> }
  | { type: 'SET_APPEARANCE'; payload: AppearancePatch }
  | { type: 'PAGE_SAVED_HISTORY'; payload: HistoryPagingNotice }
  | { type: 'REBASE_SAVED_HISTORY'; payload: HistoryRebaseNotice }
  | { type: 'SET'; payload: Partial<AppState> }
  | { type: 'TOGGLE_SIDEBAR'; payload: { side: 'left' | 'right'; exclusive?: boolean } }
  | { type: 'TOGGLE_COMPOSER_PANEL'; payload: 'model' | 'exec' }
  | { type: 'TOAST'; payload: string | null }
  | { type: 'CREATE_SESSION'; payload: Session; select?: boolean }
  | { type: 'UPSERT_BACKGROUND_SESSION'; payload: Session }
  | { type: 'START_NEW_SESSION'; payload: { kind: 'default' | 'project'; workspacePath?: string; keepModeSwitch?: boolean; initialPrompt?: string } }
  | { type: 'MANAGE_SESSIONS'; payload: { ids: string[]; operation: 'archive' | 'restore' | 'delete' } }
  | { type: 'UPDATE_SESSION'; payload: { id: string; patch: Partial<Session> } }
  | { type: 'COMPLETE_SESSION_COMPACTION'; payload: { id: string; expected: SessionMemory; memory: SessionMemory; epochId?: string | null; contextEpoch?: Session['contextEpoch'] } }
  /** 后台任务必须显式携带所属模式和会话，避免切换页面后写入当前可见会话。 */
  | { type: 'UPDATE_MODE_SESSION'; payload: { mode: Mode; id: string; patch: Partial<Session> } }
  | { type: 'SET_SESSION_CONTEXT_USAGE'; payload: { mode: Mode; id: string; usage: NonNullable<Session['contextUsage']> } }
  | { type: 'ARCHIVE_SESSION'; payload: { id: string; archived: boolean } }
  | { type: 'APPEND_MESSAGE'; payload: Message }
  | { type: 'APPEND_SESSION_MESSAGE'; payload: { mode: Mode; id: string; message: Message } }
  /** 按索引局部更新当前会话的消息，用于计划卡片的审批状态流转。 */
  | { type: 'UPDATE_MESSAGE'; payload: { index: number; patch: Partial<Message> } }
  | { type: 'UPDATE_SESSION_MESSAGE'; payload: { mode: Mode; id: string; index: number; patch: Partial<Message> } }
  /** 高频流式文本只更新内存；完成、失败和工具事件仍会通过持久动作落盘。 */
  | { type: 'SET_SESSION_STREAM'; payload: { mode: Mode; id: string; streamText: string } }
  /** 高频思考摘要只更新内存，任务完成后会写入正式 assistant 消息。 */
  | { type: 'SET_SESSION_STREAM_THINKING'; payload: { mode: Mode; id: string; streamThinking: string } }
  | { type: 'SET_SESSION_STREAM_PATCH'; payload: { mode: Mode; id: string; streamText?: string; streamThinking?: string } }
  /** Agent 改动工作区后自增版本号，并记住最近改动的文件。 */
  | { type: 'BUMP_WORKSPACE'; payload?: { path?: string } };

const PREFS_KEY = 'codeghost.prefs.v1';
const SESSION_STORAGE_KEY = 'codeghost.sessions';
const serializeSessions = createSessionSerializer();
const sessionWrites = createSessionWriteQueue<AppState['sessions']>(sessions => persistentStorage.setItem(SESSION_STORAGE_KEY, serializeSessions(sessions)),
  () => reportPersistenceIssue(SESSION_STORAGE_KEY, '会话保存失败，内存数据已保留，请重试保存'));
registerPersistentFlusher(sessionWrites.flush);
const persistSessions = (sessions: AppState['sessions'], immediate = false) => {
  if (immediate || !isTauri()) sessionWrites.writeNow(sessions);
  else sessionWrites.enqueue(sessions);
};
const LEGACY_ACTIVE_SESSIONS_KEY = 'codeghost.active-sessions.v1';

export function formatSessionTime(session: Session): string {
  const values = [...session.messages].reverse().map(message => message.createdAt);
  values.push(session.updatedAt, session.completedAt, session.startedAt, session.createdAt);
  const value = values.find(item => item && /^\d{4}-\d{2}-\d{2}T/.test(item) && Number.isFinite(Date.parse(item)));
  if (!value) return '时间未知';
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function identifyMessages(messages: Message[], fresh = false): Message[] {
  const seen = new Set<string>();
  return messages.map(message => {
    const id = message.id && !seen.has(message.id) ? message.id : crypto.randomUUID();
    seen.add(id);
    return { ...message, id, ...(fresh && !message.createdAt ? { createdAt: new Date().toISOString() } : {}) };
  });
}

function redactAssistantMessage(message: Message): Message {
  if (message.t !== 'text' && message.t !== 'agent' && message.t !== 'done') return message;
  return {
    ...message,
    ...(typeof message.text === 'string' ? { text: redactCredentialText(message.text) } : {}),
    ...(typeof message.thinking === 'string' ? { thinking: redactCredentialText(message.thinking) } : {}),
  };
}

export function sessionActivityTime(session: Session, fallback = 0): number {
  const times = [session.updatedAt, session.completedAt, session.startedAt, session.archivedAt]
    .map((value) => value ? Date.parse(value) : Number.NaN)
    .filter((value) => Number.isFinite(value));
  if (times.length) return Math.max(...times);
  const idTimestamp = Number(session.id.split('-').at(-1));
  return Number.isFinite(idTimestamp) && idTimestamp > 0 ? idTimestamp : fallback;
}

export function getLatestSession(sessions: Session[]): Session | undefined {
  return sessions.reduce<Session | undefined>((latest, session, index) => {
    if (!latest || sessionActivityTime(session, index) >= sessionActivityTime(latest, index - 1)) return session;
    return latest;
  }, undefined);
}

function mergeLegacySessions(work: Session[], code: Session[]): Session[] {
  const merged = new Map<string, Session>();
  [...work, ...code].forEach((session) => {
    const current = merged.get(session.id);
    if (!current || sessionActivityTime(session) >= sessionActivityTime(current)) merged.set(session.id, session);
  });
  return Array.from(merged.values());
}

interface Prefs {
  providerId: string;
  model: string;
  mmProvider: string;
  modelSelectionExplicit: boolean;
  thinking: boolean;
  power: PowerLevel;
  exec: ExecMode;
  ctxMax: number;
  reviewCollapsed: boolean;
  sidebarCollapsed: boolean;
  themeMode: ThemeMode;
  themeColor: string;
  accentColor: string;
  textSize: 'standard' | 'large';
  appearance: AppearanceOptions;
  defaultWorkspacePath: string;
  recentWorkspacePaths: string[];
}

function readPrefs(stored: string | null): Partial<Prefs> {
  try {
    const parsed = JSON.parse(stored || 'null');
    if (!parsed || typeof parsed !== 'object') return {};
    const prefs = parsed as Partial<Prefs> & { power?: unknown };
    // 迁移旧版本的三档命名，避免已有本地偏好把新面板置于无效状态。
    const legacyPower: Record<string, PowerLevel> = { 轻量: '低', 标准: '中', 深度: '高' };
    const validPower: PowerLevel[] = ['低', '中', '高', '超高', '最高', '极限'];
    const power = typeof prefs.power === 'string'
      ? legacyPower[prefs.power] ?? (validPower.includes(prefs.power as PowerLevel) ? prefs.power as PowerLevel : '中')
      : undefined;
    const defaultWorkspacePath = typeof prefs.defaultWorkspacePath === 'string' ? prefs.defaultWorkspacePath.trim() : undefined;
    const recentWorkspacePaths = sanitizeWorkspacePaths(prefs.recentWorkspacePaths);
    const { defaultWorkspacePath: _defaultWorkspacePath, recentWorkspacePaths: _recentWorkspacePaths, ...safePrefs } = prefs;
    return {
      ...safePrefs,
      themeMode: normalizeThemeMode(prefs.themeMode),
      modelSelectionExplicit: prefs.modelSelectionExplicit === true,
      textSize: prefs.textSize === 'large' ? 'large' : 'standard',
      appearance: prefs.appearance ? normalizeAppearanceOptions(prefs.appearance)
        : { ...DEFAULT_APPEARANCE, textScale: prefs.textSize === 'large' ? 'large' : 'standard' },
      ...(power ? { power } : {}),
      reviewCollapsed: prefs.reviewCollapsed !== false || (typeof window !== 'undefined' && window.innerWidth <= 900),
      sidebarCollapsed: prefs.sidebarCollapsed !== false || (typeof window !== 'undefined' && window.innerWidth <= 900),
      ...(defaultWorkspacePath !== undefined ? { defaultWorkspacePath } : {}),
      recentWorkspacePaths,
    };
  } catch { return {}; }
}

function writePrefs(state: AppState, changed: Partial<AppState>, previous: AppState) {
  const prefs: Prefs = {
    providerId: state.providerId,
    model: state.model,
    modelSelectionExplicit: state.modelSelectionExplicit,
    mmProvider: state.mmProvider,
    thinking: state.thinking,
    power: state.power,
    exec: state.exec,
    ctxMax: state.ctxMax,
    reviewCollapsed: state.reviewCollapsed,
    sidebarCollapsed: state.sidebarCollapsed,
    themeMode: state.themeMode,
    themeColor: state.themeColor,
    accentColor: state.accentColor,
    textSize: state.textSize,
    appearance: state.appearance,
    defaultWorkspacePath: state.defaultWorkspacePath,
    recentWorkspacePaths: sanitizeWorkspacePaths(state.recentWorkspacePaths),
  };
  // 只合并本次修改的字段，避免桌面旧快照覆盖 CLI 更新的其他偏好。
  const patch = Object.fromEntries(Object.entries(prefs).filter(([key]) => Object.hasOwn(changed, key)));
  updatePersistentItem(PREFS_KEY, current => {
    const saved: unknown = current === null ? {} : JSON.parse(current);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('偏好格式无效，拒绝覆盖已有配置');
    const fields = changed.appearance && Object.fromEntries(Object.entries(changed.appearance)
      .filter(([key, value]) => previous.appearance[key as keyof AppearanceOptions] !== value));
    return JSON.stringify({ ...saved, ...patch, ...(fields ? { appearance: normalizeAppearanceOptions({
      ...previous.appearance, ...(saved as Record<string, unknown>).appearance as object, ...fields }) } : {}) });
  });
}

const PREF_KEYS: (keyof Prefs)[] = [
  'providerId', 'model', 'modelSelectionExplicit', 'mmProvider', 'thinking', 'power', 'exec', 'ctxMax',
  'themeMode', 'themeColor', 'accentColor', 'textSize', 'appearance', 'defaultWorkspacePath', 'recentWorkspacePaths', 'reviewCollapsed', 'sidebarCollapsed',
];

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'SET_APPEARANCE': {
      const { appearance, ...patch } = action.payload;
      return reducer(state, { type: 'SET', payload: { ...patch, ...(appearance ? {
        appearance: normalizeAppearanceOptions({ ...state.appearance, ...appearance }) } : {}) } });
    }
    case 'MOVE_SESSION': {
      try {
        const sessions = { ...state.sessions, [state.mode]: moveSessionBefore(state.sessions[state.mode], action.payload.id, action.payload.targetId) };
        persistSessions(sessions, true); return { ...state, sessions };
      } catch { return { ...state, toast: '会话移动未完成，请确认属于同一项目且任务已结束' }; }
    }
    case 'SYNC_MODEL_PREFERENCE': {
      const { providerId, model, modelSelectionExplicit } = action.payload;
      const appearance = Object.fromEntries(['themeMode', 'accentColor', 'textSize', 'appearance']
        .filter(key => Object.hasOwn(action.payload, key)).map(key => [key, action.payload[key as keyof Prefs]]));
      const patch = { ...appearance, ...(typeof providerId === 'string' && typeof model === 'string'
        ? { providerId, model, modelSelectionExplicit: modelSelectionExplicit === true } : {}) };
      return Object.entries(patch).some(([key, value]) => !Object.is(state[key as keyof AppState], value))
        ? { ...state, ...patch } : state;
    }
    case 'SET': {
      const preferences = action.payload.textSize && !action.payload.appearance ? { ...action.payload,
        appearance: { ...state.appearance, textScale: action.payload.textSize } } : action.payload;
      const normalized = preferences.sideTab === 'history' ? { ...preferences, sideTab: 'sessions' as const } : preferences;
      const payload = normalized.modalModels ? { ...normalized, modalModels: false, modalSettings: true, settingsInitialTab: 'models' as const } : normalized;
      const changed = Object.fromEntries(Object.entries(payload)
        .filter(([key, value]) => !Object.is(state[key as keyof AppState], value))) as Partial<AppState>;
      const next = Object.keys(changed).length ? { ...state, ...payload } : state;
      if (PREF_KEYS.some((key) => key in payload)) writePrefs(next, payload, state);
      return next;
    }
    case 'TOGGLE_SIDEBAR': {
      const key = action.payload.side === 'left' ? 'sidebarCollapsed' : 'reviewCollapsed';
      const other = action.payload.side === 'left' ? 'reviewCollapsed' : 'sidebarCollapsed';
      return reducer(state, { type: 'SET', payload: { [key]: !state[key],
        ...(state[key] && action.payload.exclusive ? { [other]: true } : {}) } });
    }
    case 'TOGGLE_COMPOSER_PANEL':
      return reducer(state, { type: 'SET', payload: action.payload === 'model'
        ? { modelPanelOpen: !state.modelPanelOpen, execPanelOpen: false }
        : { execPanelOpen: !state.execPanelOpen, modelPanelOpen: false } });
    case 'START_NEW_SESSION':
      return { ...state, sessionId: '', draftKind: action.payload.kind, draftEntryKind: action.payload.keepModeSwitch ? undefined : action.payload.kind, draftRevision: state.draftRevision + 1, draftWorkspacePath: action.payload.kind === 'project' ? action.payload.workspacePath?.trim() || '' : '', sideTab: 'sessions', workspacePath: '', activeFile: 0, chips: null,
        sidebarCollapsed: false, draftSeed: action.payload.initialPrompt ? { revision: state.draftRevision + 1, text: action.payload.initialPrompt } : undefined };
    case 'MANAGE_SESSIONS': {
      const { ids, operation } = action.payload;
      const selected = new Set(ids);
      const targets = state.sessions[state.mode].filter(session => selected.has(session.id));
      if (!targets.length || targets.some(session => session.status === 'run')) return state;
      const archivedAt = new Date().toISOString();
      const next = operation === 'delete'
        ? state.sessions[state.mode].filter(session => !selected.has(session.id))
        : state.sessions[state.mode].map(session => selected.has(session.id) ? { ...session, archivedAt: operation === 'archive' ? archivedAt : undefined } : session);
      const sessions = { ...state.sessions, [state.mode]: next };
      // 先持久化，再改变可见会话；失败时保留内存原状并提示。
      try { persistSessions(sessions, true); }
      catch { return { ...state, toast: '保存会话变更失败，未删除或归档任何会话' }; }
      if (operation !== 'restore') targets.forEach(session => sessionFileCache.discard(session.id));
      if (!selected.has(state.sessionId)) return { ...state, sessions };
      if (operation === 'restore') return { ...state, sessions, sideTab: 'sessions' };
      return reducer({ ...state, sessions }, { type: 'START_NEW_SESSION', payload: { kind: 'default' } });
    }
    case 'UPSERT_BACKGROUND_SESSION': {
      const now = new Date().toISOString();
      const session = { ...action.payload, createdAt: action.payload.createdAt || now,
        updatedAt: now, messages: identifyMessages(action.payload.messages) };
      const exists = state.sessions.work.some(item => item.id === session.id);
      const work = exists ? state.sessions.work.map(item => item.id === session.id ? session : item)
        : [...state.sessions.work, session];
      const sessions = { ...state.sessions, work };
      persistSessions(sessions, true);
      return { ...state, sessions };
    }
    case 'CREATE_SESSION': {
      const now = new Date().toISOString();
      const session = { ...action.payload, createdAt: action.payload.createdAt || now, updatedAt: action.payload.updatedAt || now, messages: identifyMessages(action.payload.messages) };
      const next = [...state.sessions[state.mode], session];
      persistSessions({ ...state.sessions, [state.mode]: next });
      return { ...state, sessions: { ...state.sessions, [state.mode]: next }, sessionId: action.select === false ? state.sessionId : session.id };
    }
    case 'COMPLETE_SESSION_COMPACTION': {
      const { id, expected, memory, epochId, contextEpoch } = action.payload;
      const session = state.sessions.work.find(item => item.id === id);
      if (!canCompleteSessionCompaction(session, expected, epochId)) {
        return state;
      }
      const next = state.sessions.work.map(item => item.id === id ? { ...item, memory,
        ...(epochId !== undefined ? { contextEpoch } : {}) } : item);
      const sessions = { ...state.sessions, work: next };
      persistSessions(sessions);
      return { ...state, sessions };
    }
    case 'UPDATE_SESSION': {
      const { id, patch } = action.payload;
      const next = state.sessions[state.mode].map(session => session.id === id ? { ...session, ...patch } : session);
      persistSessions({ ...state.sessions, [state.mode]: next });
      if ('workspacePath' in patch && state.sessions[state.mode].find(session => session.id === id)?.workspacePath !== patch.workspacePath) sessionFileCache.discard(id);
      return { ...state, sessions: { ...state.sessions, [state.mode]: next } };
    }
    case 'SET_SESSION_CONTEXT_USAGE': {
      const { mode, id, usage } = action.payload;
      const next = state.sessions[mode].map(session => session.id === id ? { ...session, contextUsage: usage } : session);
      persistSessions({ ...state.sessions, [mode]: next });
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'UPDATE_MODE_SESSION': {
      const { mode, id, patch } = action.payload;
      const next = state.sessions[mode].map(session => session.id === id ? { ...session, ...patch } : session);
      persistSessions({ ...state.sessions, [mode]: next });
      if ('workspacePath' in patch && state.sessions[mode].find(session => session.id === id)?.workspacePath !== patch.workspacePath) sessionFileCache.discard(id);
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'ARCHIVE_SESSION': {
      const { id, archived } = action.payload;
      return reducer(state, { type: 'MANAGE_SESSIONS', payload: { ids: [id], operation: archived ? 'archive' : 'restore' } });
    }
    case 'APPEND_MESSAGE': {
      const message = redactAssistantMessage(action.payload);
      const next = state.sessions[state.mode].map(session => session.id === state.sessionId ? { ...session,
        recordedUsage: appendRecordedSessionUsage(session, message.usage), updatedAt: new Date().toISOString(),
        messages: [...session.messages, ...identifyMessages([message], true)] } : session);
      persistSessions({ ...state.sessions, [state.mode]: next });
      return { ...state, sessions: { ...state.sessions, [state.mode]: next } };
    }
    case 'APPEND_SESSION_MESSAGE': {
      const { mode, id } = action.payload;
      const message = redactAssistantMessage(action.payload.message);
      const next = state.sessions[mode].map(session => session.id === id ? { ...session,
        recordedUsage: appendRecordedSessionUsage(session, message.usage), updatedAt: new Date().toISOString(),
        messages: [...session.messages, ...identifyMessages([message], true)] } : session);
      persistSessions({ ...state.sessions, [mode]: next });
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'UPDATE_MESSAGE': {
      const { index, patch } = action.payload;
      const next = state.sessions[state.mode].map((session, _i) =>
        session.id === state.sessionId
          ? { ...session, updatedAt: new Date().toISOString(), messages: session.messages.map((msg, i) => (i === index ? { ...msg, ...patch, id: msg.id, createdAt: msg.createdAt } : msg)) }
          : session,
      );
      persistSessions({ ...state.sessions, [state.mode]: next });
      return { ...state, sessions: { ...state.sessions, [state.mode]: next } };
    }
    case 'UPDATE_SESSION_MESSAGE': {
      const { mode, id, index, patch } = action.payload;
      const next = state.sessions[mode].map(session => session.id === id
        ? { ...session, updatedAt: new Date().toISOString(), messages: session.messages.map((msg, i) => (i === index ? { ...msg, ...patch, id: msg.id, createdAt: msg.createdAt } : msg)) }
        : session);
      persistSessions({ ...state.sessions, [mode]: next });
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'SET_SESSION_STREAM': {
      const { mode, id, streamText } = action.payload;
      const next = state.sessions[mode].map(session => session.id === id ? { ...session, streamText: redactStreamingCredentialText(streamText) } : session);
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'SET_SESSION_STREAM_THINKING': {
      const { mode, id, streamThinking } = action.payload;
      const next = state.sessions[mode].map(session => session.id === id ? { ...session, streamThinking: redactStreamingCredentialText(streamThinking) } : session);
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'SET_SESSION_STREAM_PATCH': {
      const { mode, id, streamText, streamThinking } = action.payload;
      const patch = {
        ...(streamText === undefined ? {} : { streamText: redactStreamingCredentialText(streamText) }),
        ...(streamThinking === undefined ? {} : { streamThinking: redactStreamingCredentialText(streamThinking) }),
      };
      const next = state.sessions[mode].map(session => session.id === id ? { ...session, ...patch } : session);
      return { ...state, sessions: { ...state.sessions, [mode]: next } };
    }
    case 'BUMP_WORKSPACE':
      return {
        ...state,
        workspaceRevision: state.workspaceRevision + 1,
        focusPath: action.payload?.path ?? state.focusPath,
      };
    case 'TOAST':
      return state.toast === action.payload ? state : { ...state, toast: action.payload };
    case 'REBASE_SAVED_HISTORY': {
      const merged = mergeHistorySnapshots(action.payload.previous, serializeSessions(state.sessions), action.payload.merged);
      if (!merged) { action.payload.rejected = true; return state; }
      const result = captureSessionStartup(() => parseStartupSessions(merged));
      const parsed = result.status === 'ready' ? result.value : null;
      if (!parsed) { action.payload.rejected = true; return state; }
      // 存储修订不属于会话数组，不能进入队列的数组遍历；同时保留旧code会话。
      const sessions = { work: mergeLegacySessions(parsed.work, parsed.code) };
      const exists = sessions[state.mode]?.some(session => session.id === state.sessionId);
      return { ...state, sessions, ...(!exists && state.sessionId ? { sessionId: '', workspacePath: '' } : {}) };
    }
    case 'PAGE_SAVED_HISTORY':
      // 正文已由原生成功提交；这里只释放内存，不触发第二次持久化。
      return { ...state, sessions: applyHistoryPaging(state.sessions, action.payload) };
    default:
      return state;
  }
}

type AppStore = ReducerStore<AppState, Action>;
const StoreCtx = createContext<AppStore>({ getSnapshot: () => initialState,
  subscribe: () => () => {}, dispatch: () => {} });

function restoreStartupState(base: AppState, snapshot: StartupSnapshot): AppState {
  const withPrefs = { ...base, ...readPrefs(snapshot.prefs) };
  const saved = parseStartupSessions(snapshot.sessions);
  // 启动时一次性读取跨重启进程登记表：把上次运行遗留的进程交给用户核对，但不恢复控制权。
  let stale: RegisteredProcess[] = [];
  try {
    stale = registryReport(readRegistry(processSessionId(), snapshot.processRegistry), processSessionId()).stale;
  } catch { /* 登记表损坏不应阻塞启动 */ }
  const normalize = (items: Session[]): Session[] => items.map(session => recoverInterruptedSession({ ...session,
    messages: identifyMessages(session.messages ?? []), files: session.files ?? [], chips: session.chips ?? [] }, stale));
  if (!saved) return withPrefs;
  const sessions = sanitizeSessionStorage({ work: mergeLegacySessions(normalize(saved.work), normalize(saved.code)) });
  // 历史照常恢复到列表；启动草稿只在内存中存在，首次发送时才创建会话。
  return { ...withPrefs, mode: 'work', sessions, sessionId: '', draftKind: 'default', draftEntryKind: undefined, sideTab: 'sessions', workspacePath: '' };
}

interface RestoredStartup { state: AppState; hadSessions: boolean }
function restoreSnapshot(snapshot: StartupSnapshot): RestoredStartup {
  return { state: restoreStartupState(initialState, snapshot), hadSessions: snapshot.sessions !== null };
}

function loadBrowserStartupState(): SessionStartupResult<RestoredStartup> {
  return captureSessionStartup(() => restoreSnapshot({ sessions: readLegacyPersistentItem(SESSION_STORAGE_KEY),
    prefs: readLegacyPersistentItem(PREFS_KEY), processRegistry: readLegacyPersistentItem('codeghost.process-registry.v1') }));
}

function loadNativeStartupState(): Promise<SessionStartupResult<RestoredStartup>> {
  return readSessionStartup(async () => {
    const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) { throw new Error('原生存储不可用'); }
    return restoreSnapshot(await readStartupSnapshot({ read: key => invoke('persistent_kv_get', { key }),
      fallback: readLegacyPersistentItem }));
  });
}

function RestoredAppProvider({ children, startup }: { children: ReactNode; startup: RestoredStartup }) {
  const [store] = useState(() => createReducerStore(reducer, startup.state));
  useEffect(() => {
    if (!isTauri()) return;
    let busy = false;
    const sync = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      try { await syncExternalPersistentItems(); }
      catch { /* 下一轮或显式刷新可重试，不覆盖当前界面或未保存内容。 */ }
      finally { busy = false; }
    };
    const timer = setInterval(() => void sync(), 5000);
    const focus = () => { void sync(); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [store]);
  useEffect(() => {
    const page = (event: Event) => store.dispatch({ type: 'PAGE_SAVED_HISTORY', payload: (event as CustomEvent<HistoryPagingNotice>).detail });
    window.addEventListener(HISTORY_SAVED_EVENT, page);
    const rebase = (event: Event) => store.dispatch({ type: 'REBASE_SAVED_HISTORY', payload: (event as CustomEvent<HistoryRebaseNotice>).detail });
    window.addEventListener(HISTORY_REBASED_EVENT, rebase);
    const preference = (event: Event) => store.dispatch({ type: 'SYNC_MODEL_PREFERENCE', payload: readPrefs((event as CustomEvent<string | null>).detail) });
    window.addEventListener('codeghost:external-model-preference', preference);
    return () => { window.removeEventListener(HISTORY_SAVED_EVENT, page); window.removeEventListener(HISTORY_REBASED_EVENT, rebase);
      window.removeEventListener('codeghost:external-model-preference', preference); };
  }, [store]);
  useEffect(() => {
    if (!startup.hadSessions) { return; }
    persistSessions(store.getSnapshot().sessions);
    persistentStorage.removeItem(LEGACY_ACTIVE_SESSIONS_KEY);
  }, [startup, store]);
  return <StoreCtx.Provider value={store}>{children}</StoreCtx.Provider>;
}

type StartupAttempt = SessionStartupResult<RestoredStartup> | Promise<SessionStartupResult<RestoredStartup>>;
function StartupAttemptProvider({ children, startup, retry }: { children: ReactNode; startup: StartupAttempt; retry: () => void }) {
  const result = startup instanceof Promise ? use(startup) : startup;
  useEffect(() => {
    if (result.status === 'failed') { reportPersistenceIssue(SESSION_STORAGE_KEY, SESSION_STARTUP_MESSAGES[result.reason]); }
    if (result.status === 'ready') {
      for (const message of Object.values(SESSION_STARTUP_MESSAGES)) { resolvePersistenceIssue(SESSION_STORAGE_KEY, message); }
    }
  }, [result]);
  return result.status === 'ready'
    ? <RestoredAppProvider startup={result.value}>{children}</RestoredAppProvider>
    : <SessionStartupNotice reason={result.reason} retry={retry} />;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [startup, setStartup] = useState<StartupAttempt>(() => isTauri() ? loadNativeStartupState() : loadBrowserStartupState());
  const retry = () => {
    setStartup(isTauri() ? loadNativeStartupState() : loadBrowserStartupState());
    setAttempt(current => current + 1);
  };
  return <Suspense fallback={<SessionStartupNotice retry={retry} />}>
    <StartupAttemptProvider key={attempt} startup={startup} retry={retry}>{children}</StartupAttemptProvider>
  </Suspense>;
}

export function useAppSelector<Selection>(select: (state: AppState) => Selection,
  equal: (previous: Selection, next: Selection) => boolean = Object.is): Selection {
  const store = useContext(StoreCtx);
  const snapshot = useMemo(() => selectSnapshot(store.getSnapshot, select, equal), [store, select, equal]);
  return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

export function useAppState(): AppState;
export function useAppState<Key extends keyof AppState>(keys: readonly Key[]): Pick<AppState, Key>;
export function useAppState(keys?: readonly (keyof AppState)[]) {
  const store = useContext(StoreCtx);
  const fields = keys?.join(',');
  const snapshot = useMemo(() => {
    if (fields === undefined) { return store.getSnapshot; }
    const selectedKeys = (fields ? fields.split(',') : []) as (keyof AppState)[];
    return selectSnapshot(store.getSnapshot,
      state => Object.fromEntries(selectedKeys.map(key => [key, state[key]])) as Partial<AppState>,
      (previous, next) => selectedKeys.every(key => Object.is(previous[key], next[key])));
  }, [store, fields]);
  return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

export function useAppDispatch() {
  return useContext(StoreCtx).dispatch;
}

export function useAppSnapshot() {
  return useContext(StoreCtx).getSnapshot;
}

let toastSequence = 0;
// Different mounted callers share the same toast surface; old timers cannot clear newer notices.
export function useToast() {
  const dispatch = useAppDispatch();
  return useCallback((msg: string) => {
    const sequence = ++toastSequence;
    dispatch({ type: 'TOAST', payload: msg });
    setTimeout(() => { if (sequence === toastSequence) dispatch({ type: 'TOAST', payload: null }); }, 2200);
  }, [dispatch]);
}
