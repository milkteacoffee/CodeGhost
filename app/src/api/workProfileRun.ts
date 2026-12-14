import { readPersistentItem } from './persistentKv';
import { WORK_PROFILE_PREFS_KEY, workProfilePreferences, workProfileStore } from './workProfileData';

/** 跨端切换不能让在途任务混用两个画像；切回同一画像也必须重新发送。 */
export async function workProfileRunGuard(): Promise<() => Promise<void>> {
  const token = async () => {
    const value = workProfileStore(workProfilePreferences(await readPersistentItem(WORK_PROFILE_PREFS_KEY)));
    return JSON.stringify([value.activeId, value.activation ?? '']);
  };
  const expected = await token();
  return async () => {
    if (await token() !== expected) { throw new Error('工作画像已在其他窗口切换，已停止继续调用模型或执行操作；请核对新画像后重新发送'); }
  };
}
