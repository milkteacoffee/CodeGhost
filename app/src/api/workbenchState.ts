import { compareExchangePersistentItem, persistentStorage, readPersistentItem } from './persistentKv';
import { redactCredentialText } from './credentialRedaction';
import { workbenchDay, type CalendarNotice } from './workbenchCalendar';

export const WORKBENCH_KEY = 'codeghost.workbench.v1';
const MAX_TODOS = 50;
const MAX_TODO_CHARS = 160;
const MAX_NOTICE_IDS = 256;
const SAVE_RETRIES = 4;
export interface WorkbenchTodo { id: string; text: string; done: boolean; day: string }
export interface WorkbenchState {
  version: 1;
  celebrations: boolean;
  seen: string[];
  todos: WorkbenchTodo[];
}

/** 只保存本地提醒与手动待办；损坏时保留原文并显式失败。 */
export function parseWorkbench(raw: string | null): WorkbenchState {
  if (raw === null) { return { version: 1, celebrations: true, seen: [], todos: [] }; }
  const value = JSON.parse(raw) as WorkbenchState;
  if (!value || value.version !== 1 || typeof value.celebrations !== 'boolean'
    || !Array.isArray(value.seen) || value.seen.length > MAX_NOTICE_IDS
    || !value.seen.every(id => typeof id === 'string' && /^(annual|programmer-day):\d{4}$/.test(id))
    || new Set(value.seen).size !== value.seen.length
    || !Array.isArray(value.todos) || value.todos.length > MAX_TODOS
    || !value.todos.every(item => item && typeof item.id === 'string' && /^[\w-]{1,80}$/.test(item.id)
      && typeof item.text === 'string' && item.text.trim().length > 0 && item.text.length <= MAX_TODO_CHARS
      && typeof item.done === 'boolean' && typeof item.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.day))
    || new Set(value.todos.map(item => item.id)).size !== value.todos.length) {
    throw new Error('工作台本地记录损坏，原数据已保留');
  }
  return { version: 1, celebrations: value.celebrations, seen: [...value.seen],
    todos: value.todos.map(item => ({ id: item.id, text: item.text, done: item.done, day: item.day })) };
}

/** 读取缓存快照供界面订阅，不访问会话正文或项目文件。 */
export function workbenchSnapshot(): string | null { return persistentStorage.getItem(WORKBENCH_KEY); }

async function changeWorkbench(change: (state: WorkbenchState) => WorkbenchState) {
  for (let attempt = 0; attempt < SAVE_RETRIES; attempt++) {
    const raw = await readPersistentItem(WORKBENCH_KEY);
    const state = parseWorkbench(raw);
    const next = change(state);
    if (next === state) { return { state, changed: false }; }
    const serialized = JSON.stringify(next);
    parseWorkbench(serialized);
    if ((await compareExchangePersistentItem(WORKBENCH_KEY, raw, serialized)).swapped) {
      return { state: next, changed: true };
    }
  }
  throw new Error('工作台正在被其他窗口更新，请重试；没有覆盖其他修改');
}

/** 多窗口原子领取提醒，同一年同一节日只自动展示一次。 */
export function claimCalendarNotice(notice: CalendarNotice) {
  return changeWorkbench(state => {
    if (!state.celebrations || state.seen.includes(notice.id)) { return state; }
    if (state.seen.length >= MAX_NOTICE_IDS) { throw new Error('节日提醒记录已满，请保留数据并检查'); }
    return { ...state, seen: [...state.seen, notice.id] };
  });
}

/** 关闭自动问候不影响手动查看年度回顾和已有待办。 */
export function setWorkbenchCelebrations(enabled: boolean) {
  return changeWorkbench(state => ({ ...state, celebrations: enabled }));
}

/** 只创建手动待办，不会启动 Agent、定时任务或模型请求。 */
export function addWorkbenchTodo(text: string, now = new Date()) {
  const normalized = text.trim();
  if (!normalized || normalized.length > MAX_TODO_CHARS || redactCredentialText(normalized) !== normalized) {
    throw new Error('待办请填写160字以内的文字，不要包含密钥或密码');
  }
  const item = { id: crypto.randomUUID(), text: normalized, done: false, day: workbenchDay(now) };
  return changeWorkbench(state => {
    if (state.todos.length >= MAX_TODOS) { throw new Error('最多保留50条待办，请先清理已完成项'); }
    return { ...state, todos: [item, ...state.todos] };
  });
}

/** 更新指定待办，丢失或并发删除的条目不能被复活。 */
export function toggleWorkbenchTodo(id: string, done: boolean) {
  return changeWorkbench(state => {
    if (!state.todos.some(item => item.id === id)) { throw new Error('待办已被其他窗口删除'); }
    return { ...state, todos: state.todos.map(item => item.id === id ? { ...item, done } : item) };
  });
}

/** 由用户点击清理已完成项，保留所有未完成待办。 */
export function clearCompletedTodos() {
  return changeWorkbench(state => ({ ...state, todos: state.todos.filter(item => !item.done) }));
}

export const WORKBENCH_OPEN_EVENT = 'codeghost:workbench';
export const COMPANION_CALENDAR_EVENT = 'codeghost:companion-calendar';

/** 打开本地工作台，不改变当前会话或中断执行。 */
export function openPersonalWorkbench(year?: number) {
  window.dispatchEvent(new CustomEvent(WORKBENCH_OPEN_EVENT, { detail: { year } }));
}

/** 仅发送可见节日文案，不携带统计正文、路径或工具回调。 */
export function celebrateWithCompanion(notice: CalendarNotice, manual = false) {
  window.dispatchEvent(new CustomEvent(COMPANION_CALENDAR_EVENT, { detail: { ...notice, manual } }));
}
