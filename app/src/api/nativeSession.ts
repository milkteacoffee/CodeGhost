import type { Session } from '../data/types';
import { readPersistentItem } from './persistentKv';

/** 读取桌面同一份会话；缺失或损坏不能悄悄新建并丢弃用户指定的历史。 */
export async function readNativeSession(id: string): Promise<Session> {
  if (!id.trim() || id.length > 256) throw new Error('会话 ID 无效');
  const raw = await readPersistentItem('codeghost.sessions');
  const saved: unknown = raw === null ? null : JSON.parse(raw);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)
    || !('work' in saved) || !Array.isArray(saved.work)) throw new Error('工作会话存储缺失或格式无效');
  const matches = saved.work.filter(item => item && typeof item === 'object' && item.id === id);
  if (matches.length !== 1) throw new Error(matches.length ? '会话 ID 重复，拒绝覆盖' : '指定会话不存在');
  const session = matches[0] as Session;
  if (!Array.isArray(session.messages) || !Array.isArray(session.files) || typeof session.workspacePath !== 'string') {
    throw new Error('指定会话的数据格式无效');
  }
  // 归档及工作区绑定仍由共享 createHeadlessSession 再检查，不在此另设判断规则。
  return session;
}
