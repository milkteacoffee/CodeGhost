import type { Session } from '../data/types';
import type { PortableSessionData } from './sessionPortable';
import { compareExchangePersistentItem, flushPersistentKv, readPersistentItem } from './persistentKv';
import { MEMORY_ANCHOR_NOTE } from './memoryArchiveData';

function signature(session: Session): string {
  return JSON.stringify([session.title, session.model, session.turnCount, session.memory, session.messages]);
}

export async function importMemoryAnchor(source: PortableSessionData, id: string): Promise<{ sessions: Session[]; status: 'imported' | 'already-present' }> {
  if (!source.memory || !/^work-memory-[a-f0-9]{64}-\d+$/.test(id)) throw new Error('会话记忆导入标识无效');
  const now = new Date().toISOString();
  const session: Session = {
    id, title: source.title, model: source.model || '未记录', time: source.time || '时间未知',
    createdAt: now, updatedAt: now, archivedAt: now, status: 'done', badge: ['done', '记忆已导入'],
    meta: '仅迁移会话记忆 · 未绑定工作区 · 未在本机验证', chips: [], files: [],
    memory: source.memory, turnCount: source.turnCount, continuationState: null,
    messages: [{ id: id + '-note', t: 'text', text: MEMORY_ANCHOR_NOTE }],
  };
  await flushPersistentKv();
  let raw = await readPersistentItem('codeghost.sessions');
  for (let attempt = 0; attempt < 4; attempt++) {
    let stored: Record<string, unknown>;
    try { stored = raw === null ? { work: [] } : JSON.parse(raw); }
    catch { throw new Error('原会话数据损坏，未覆盖或导入'); }
    if (!stored || typeof stored !== 'object' || Array.isArray(stored) || !Array.isArray(stored.work)) throw new Error('原会话列表无效，未覆盖或导入');
    const work = stored.work as Session[];
    if (work.some(item => !item || typeof item.id !== 'string') || new Set(work.map(item => item.id)).size !== work.length) throw new Error('原会话标识无效或重复，未覆盖或导入');
    if (work.some(item => item.status === 'run')) throw new Error('存在运行中会话，请等待结束后再导入记忆');
    const existing = work.find(item => item.id === id);
    if (existing) {
      if (signature(existing) !== signature(session)) throw new Error('同一归档的会话记忆已被修改，未覆盖');
      return { sessions: work, status: 'already-present' };
    }
    const sessions = [...work, session];
    const exchange = await compareExchangePersistentItem('codeghost.sessions', raw, JSON.stringify({ ...stored, work: sessions }));
    if (exchange.swapped) return { sessions, status: 'imported' };
    raw = exchange.currentValue;
  }
  throw new Error('会话列表持续变化，未取得导入提交，请重试');
}
