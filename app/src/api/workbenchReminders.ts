import { calendarNotices, workbenchDay, type CalendarNotice } from './workbenchCalendar';
import type { WorkbenchState } from './workbenchState';

interface ReminderSources {
  preferences: () => WorkbenchState;
  annualYears: () => readonly { year: number; requests: number }[];
  annualRevision?: () => unknown;
  claim: (notice: CalendarNotice) => Promise<{ changed: boolean }>;
}

/** 按设备下一个本地午夜唤醒，夏令时不按固定24小时回推。 */
export function nextWorkbenchDayDelay(now: Date): number {
  workbenchDay(now);
  return Math.max(1, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime());
}

/** 日期/领取状态/账本内容不变时不重读概要；关闭提醒或已领取时直接跳过。 */
export function createWorkbenchReminderCheck(sources: ReminderSources) {
  let checked = '';
  let checkedRevision: unknown;
  return async (now: Date): Promise<CalendarNotice | undefined> => {
    const preferences = sources.preferences();
    if (!preferences.celebrations) { return undefined; }
    const key = `${workbenchDay(now)}:${preferences.seen.join('|')}`;
    const immediate = calendarNotices(now, false).filter(item => !preferences.seen.includes(item.id));
    const annual = calendarNotices(now, true).find(item => item.kind === 'annual')!;
    if (!immediate.length && preferences.seen.includes(annual.id)) { return undefined; }
    const revision = immediate.length ? undefined : sources.annualRevision?.();
    if (key === checked && revision === checkedRevision) { return undefined; }
    for (const item of immediate) {
      if ((await sources.claim(item)).changed) { checked = key; checkedRevision = revision; return item; }
    }
    if (!preferences.seen.includes(annual.id) && !immediate.some(item => item.kind === 'annual')) {
      let available = false;
      try { available = sources.annualYears().some(row => row.year === annual.year && row.requests > 0); }
      catch { /* 概要不可读时不补造；手动查看回顾会展示原始错误状态。 */ }
      if (available && (await sources.claim(annual)).changed) { checked = key; checkedRevision = revision; return annual; }
    }
    checked = key;
    checkedRevision = revision;
    return undefined;
  };
}
