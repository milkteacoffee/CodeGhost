// ══════════════════════════════════════════════════
// 文件变更追踪 - 管理本次会话中的文件修改
// ══════════════════════════════════════════════════

export interface FileChange {
  path: string;
  type: 'created' | 'modified' | 'deleted';
  originalContent?: string;
  newContent?: string;
  timestamp: number;
}

export interface FileChangeState {
  changes: FileChange[];
  currentIndex: number;
}

const initialState: FileChangeState = {
  changes: [],
  currentIndex: -1,
};

let state = { ...initialState };
const listeners: Array<(state: FileChangeState) => void> = [];

/**
 * 订阅状态变化
 */
export function subscribe(listener: (state: FileChangeState) => void) {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index > -1) {
      listeners.splice(index, 1);
    }
  };
}

/**
 * 通知所有监听器
 */
function notify() {
  listeners.forEach((listener) => listener(state));
}

/**
 * 获取当前状态
 */
export function getState(): FileChangeState {
  return { ...state };
}

/**
 * 添加文件变更
 */
export function addFileChange(change: Omit<FileChange, 'timestamp'>): void {
  state = {
    ...state,
    changes: [
      ...state.changes,
      {
        ...change,
        timestamp: Date.now(),
      },
    ],
    currentIndex: state.changes.length,
  };
  notify();
}

/**
 * 清空所有变更
 */
export function clearChanges(): void {
  state = { ...initialState };
  notify();
}

/**
 * 撤销变更
 */
export function undoChange(index: number): void {
  state = {
    ...state,
    changes: state.changes.filter((_, i) => i !== index),
  };
  notify();
}

/**
 * 获取指定文件的最新变更
 */
export function getLatestChange(path: string): FileChange | undefined {
  for (let i = state.changes.length - 1; i >= 0; i--) {
    if (state.changes[i].path === path) {
      return state.changes[i];
    }
  }
  return undefined;
}

/**
 * 获取所有已修改的文件路径
 */
export function getModifiedFiles(): string[] {
  const files = new Set<string>();
  state.changes.forEach((change) => {
    if (change.type !== 'deleted') {
      files.add(change.path);
    }
  });
  return Array.from(files);
}
