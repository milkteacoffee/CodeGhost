import { flushPersistentKv, retryPersistentKv, PersistentKvFlushError } from './persistentKv';

const UPDATE_SAVE_TIMEOUT_MS = 10_000;

async function saveBeforeUpdate(): Promise<void> {
  try { await flushPersistentKv(); }
  catch (error) {
    if (!(error instanceof PersistentKvFlushError)) throw error;
    await retryPersistentKv();
  }
}

export async function prepareUpdatePersistence(): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([saveBeforeUpdate(), new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('UPDATE_STORAGE_UNSAVED: 更新前保存超时，已下载的更新包和当前数据均保留，程序不会退出。请检查顶部保存提示后重试。')), UPDATE_SAVE_TIMEOUT_MS);
    })]);
  } catch (error) {
    if (!(error instanceof PersistentKvFlushError)) throw error;
    throw new Error('UPDATE_STORAGE_UNSAVED: 更新前重试保存仍未完成，已下载的更新包和待保存内容均保留，程序不会退出。请处理顶部保存提示后点击“重试保存并更新”；不要清空应用数据或强制关闭。');
  } finally { clearTimeout(timeout); }
}
