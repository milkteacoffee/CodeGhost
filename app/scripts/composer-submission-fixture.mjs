import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as preferences from '../src/api/workspacePreferences.ts';
import { expandSlashCommand, expandSlashCommandFromCommands, listSlashCommands } from '../src/api/commands.ts';
import { remainingComposerInput } from '../src/api/composerSubmission.ts';
import { matchesComposerContinuation } from '../src/api/composerContinuation.ts';
import { continuationReference, referenceIndex } from '../src/api/messageQuote.ts';
import { unsubmittedTurnPatch } from '../src/api/sessionTurn.ts';
import { TaskUsageBudget } from '../src/api/taskUsageBudget.ts';
import { formatPreparationFailure } from '../src/api/failurePresentation.ts';
import { abortable } from '../src/api/requestDeadline.ts';
import { containsPastedCredential } from '../src/api/pasteConfig/chatGuard.ts';
import { normalizeTaskExecution } from '../src/api/taskExecutionConfig.ts';
import { pendingTaskLimit, samePendingModel } from '../src/api/pendingTaskQueue.ts';
import { createBackgroundWorkStore } from '../src/api/backgroundWork.ts';
import { hasModelAccess } from '../src/api/providerConfig.ts';
import { retainMessageAttachments } from '../src/api/messageResources.ts';
import { sessionProjectRoot } from '../src/api/sessionProjectBinding.ts';
import { executionPreferenceOptions } from '../src/api/executionPreferences.ts';

export const source = readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
export const ast = ts.createSourceFile('Chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const handlers = new Map();
function visit(node) {
  if (ts.isVariableDeclaration(node) && ['send', 'stop'].includes(node.name.getText(ast))) handlers.set(node.name.getText(ast), node.initializer);
  ts.forEachChild(node, visit);
}
visit(ast);
const send = handlers.get('send');
assert.ok(send); assert.ok(handlers.get('stop'));
const outer = send.body.statements.findLast(ts.isTryStatement);
const boundary = outer.tryBlock.statements.find(node => node.getText(ast).startsWith('const activityIndex ='));
assert.ok(boundary, '执行真实发送到用户消息提交，停在 Agent 启动之前');
const prefix = source.slice(outer.tryBlock.getStart(ast) + 1, boundary.getStart(ast));
const code = ts.transpileModule(`const send = ${send.getText(ast).replace(outer.tryBlock.getText(ast), `{${prefix}\nreturn 'submitted';\n}`)};
const stop = ${handlers.get('stop').getText(ast)}; Object.assign(globalThis, { send, stop });`, {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
}).outputText;
export const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// 等待真实处理器的目标边界：提前返回或拒绝要直接失败，不能退化为整批 cancelled。
export async function awaitEntered(entered, pending, label = '上下文准备', timeoutMs = 3000) {
  let timer;
  try {
    await Promise.race([
      entered,
      pending.then(() => { throw new Error(`发送提前结束，未进入${label}`); }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`发送未在${timeoutMs}毫秒内进入${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const attachment = name => ({ name, path: name, kind: 'text', mime: 'text/plain', size: 1, content: name });
export const reference = text => ({ sessionId: 'one', messageId: text, block: 'text', text });

export function fixture({ newSession = false, editing = null, apiKey = 'offline-fixture', workspacePath = 'D:/fixture', workspaceSource = 'explicit', hasAuthorizedFallback = false, draft = '原任务', commandsEnabled = true, userCommands = [] } = {}) {
  const gate = deferred();
  const entered = deferred();
  const log = [];
  let workspaceCalls = 0;
  let workspaceName = '';
  let apiKeyReads = 0;
  let preparationCalls = 0;
  const budgets = [];
  const interceptedCredentials = [];
  const session = { id: newSession ? '' : 'one', workspacePath: 'D:/fixture', status: 'done', messages: [] };
  const state = { mode: 'work', draftKind: 'project', draftRevision: 0, ctxMax: 200000,
    providerId: 'fixture', model: 'fixture-model', modelSelectionExplicit: true,
    defaultWorkspacePath: '', recentWorkspacePaths: [], sessionId: session.id, sessions: { work: [session] } };
  const sentAttachment = attachment('原附件.txt');
  const sentReference = reference('原引用');
  const sourceKey = newSession ? 'work:draft-project-0' : 'work:one';
  const agentSettings = { commandsEnabled, userCommands, customAgents: [] };
  let input = { draft, attachments: [sentAttachment], references: [sentReference], editing };
  const originalController = AbortController;
  const controllers = [];
  class Controller extends originalController { constructor() { super(); controllers.push(this); } }
  const update = (key, value) => { input = { ...input, [key]: typeof value === 'function' ? value(input[key]) : value }; box.composerInput.current = input; };
  const box = {
    draftInteractionMode: 'execute', draftAccessScope: undefined, computerSelection: undefined,
    setComputerSelection: value => { box.computerSelection = value; log.push({ type: 'COMPUTER_SELECTION', value }); }, sessionProjectRoot,
    performance, wishLimits: undefined, latestWish: { current: undefined }, measureTurnPhase: () => {},
    isTauri: () => false, getAppSnapshot: () => box.latestState.current,
    backgroundWork: createBackgroundWorkStore(), executionPreferenceOptions,
    getExecutionPreferences: () => ({ accessScope: 'project', computerEnabled: false }),
    appUpdate: { getSnapshot: () => ({ status: box.updateStatus || 'idle' }) },
    conversationGeneration: { getSnapshot: () => undefined }, selectedGeneration: undefined, generatingInSession: false,
    routeComposerGeneration: () => ({ action: 'text' }),
    ...preferences, remainingComposerInput, matchesComposerContinuation, continuationReference, referenceIndex, unsubmittedTurnPatch, formatPreparationFailure, abortable, hasModelAccess, retainMessageAttachments, Symbol, AbortController: Controller, crypto: globalThis.crypto,
    normalizeTaskExecution, pendingTaskLimit, samePendingModel, draftTaskExecution: normalizeTaskExecution(),
    state, s: session, draft: input.draft, draftKey: sourceKey, sessionSending: false, editingMessage: editing,
    draftAttachments: input.attachments, references: input.references, selectedAgentId: '', agentProfiles: [],
    workspacePath, currentDraft: { current: input.draft }, composerInput: { current: input },
    sessionDrafts: { current: new Map() }, startingSessionDraft: { current: null }, followLatestRef: { current: true },
    sessionEpoch: { current: { key: sourceKey, value: 1 } }, workspaceResolutionRef: { current: 1 },
    visibleSessionRef: { current: { mode: 'work', id: session.id } }, workspaceSourceRef: { current: workspaceSource },
    runsRef: { current: new Map() }, queueRef: { current: [] }, preparingSend: { current: null },
    manualCompactionPending: { current: false },
    promptHistory: { remember: (text, workspace) => log.push({ type: 'PROMPT_HISTORY', text, workspace }) },
    savedComposerDraft: { acknowledge: text => log.push({ type: 'DRAFT_ACKNOWLEDGED', text }) },
    preparingTurn: { current: null }, currentRunKey: `work:${session.id}`,
    taskContinuationRef: { current: null }, setTaskContinuation: () => {},
    setRunRevision: () => {}, abortPendingConfirmations: () => log.push({ type: 'ABORT_CONFIRMATIONS' }),
    checkpointOperation: { current: false }, workspaceSelectionPending: { current: false },
    MAX_PARALLEL_RUNS: 3, runKey: (mode, id) => `${mode}:${id}`, curSession: value => value.sessions.work.find(item => item.id === value.sessionId),
    containsPastedCredential, interceptCredential: text => { interceptedCredentials.push(text); return true; }, canStartQuickTask: () => true, validateAttachments: () => {},
    availableCommands: listSlashCommands(agentSettings), listSlashCommands, expandSlashCommandFromCommands,
    setSendPreparing: value => { box.preparing = value; }, setWorkspaceSelecting: () => {},
    setWorkspacePath: () => {}, setWorkspaceFailure: () => {}, setWorkspacePathError: () => {},
    notifyWorkspaceChanged: () => {}, scrollToLatest: () => {}, window: { dispatchEvent: () => {}, requestAnimationFrame: callback => callback() }, Event: class {},
    prepareProjectWorkspace: async (text, stillCurrent) => { workspaceCalls++; workspaceName = text; return stillCurrent() ? { path: 'D:/fixture', name: 'fixture' } : null; },
    setWorkspaceRoot: async path => { workspaceCalls++; return { path, name: 'fixture' }; }, authorizeWorkspace: async path => ({ path, name: 'fixture' }),
    setCreatedProject: () => {}, evaluateParallelStart: () => ({ allowed: true }),
    loadProjectAgentConfig: async () => null, mergeSafeProjectConfig: value => value, getAgentSettings: () => agentSettings,
    expandSlashCommand: text => expandSlashCommand(text, agentSettings),
    selectedModelRoute: route => ({ providerId: route.providerId || 'fixture', model: route.model || 'fixture' }),
    providerById: () => ({ name: 'fixture' }), getTurnProviderSnapshot: () => ({ hasAuthorizedFallback }),
    getModelCredential: () => box.getApiKey(), getApiKey: async () => { apiKeyReads++; return apiKey; }, getProviderOverride: () => ({}),
    parseAllReferences: async () => [], collectExplicitWebContexts: async () => ({ contexts: [], errors: [] }),
    withImageLabels: items => items,
    buildUserContentWithAttachments: text => text,
    createTaskUsageBudget: (decide, id) => { const budget = new TaskUsageBudget(undefined, decide, id); budgets.push(budget); return budget; },
    setRunCheckpoints: () => { log.push({ type: 'CHECKPOINTS' }); }, taskWorkspacesOverlap: () => false,
    prepareSessionTurn: async () => { preparationCalls++; entered.resolve(); await gate.promise; return { messages: [], history: [] }; },
    setEditingMessage: value => update('editing', value), setReferences: value => update('references', value),
    bumpEditorRevision: () => {}, setDraft: value => update('draft', value), setAttachments: value => update('attachments', value),
    setShowAutocomplete: () => {}, setShowCommandAutocomplete: () => {}, nowStr: () => '12:00',
    setRequestQueue: updater => { box.queueRef.current = updater(box.queueRef.current); },
    dispatch: action => log.push(action), toast: message => log.push({ type: 'TOAST', message }),
  };
  box.latestState = { current: state };
  box.sendContext = { state, s: session, route: box.selectedModelRoute(state), workspacePath: box.workspacePath, selectedAgentId: '' };
  vm.runInNewContext(code, box);
  return { box, log, controllers, budgets, entered: entered.promise, release: gate.resolve, sentAttachment, sentReference, workspaceCalls: () => workspaceCalls, workspaceName: () => workspaceName, apiKeyReads: () => apiKeyReads, preparationCalls: () => preparationCalls, interceptedCredentials,
    input: () => input, edit: patch => { for (const [key, value] of Object.entries(patch)) update(key, value); },
    users: () => log.filter(item => item.type === 'APPEND_SESSION_MESSAGE' && item.payload.message.t === 'user'),
  };
}
