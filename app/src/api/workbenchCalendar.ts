export type CalendarKind = 'annual' | 'programmer-day';
export interface CalendarNotice {
  id: string;
  kind: CalendarKind;
  year: number;
  title: string;
  speech: string;
}

/** 桌面精灵只接受固定节日种类和年份，文案由本地生成。 */
export function normalizeCalendarNotice(value: unknown): CalendarNotice | undefined {
  if (!value || typeof value !== 'object') { return undefined; }
  const row = value as Partial<CalendarNotice>;
  if (!Number.isInteger(row.year) || Number(row.year) < 1970 || Number(row.year) > 9999
    || !['annual', 'programmer-day'].includes(row.kind ?? '') || row.id !== `${row.kind}:${row.year}`) {
    return undefined;
  }
  const year = Number(row.year);
  return row.kind === 'annual' ? { id: `annual:${year}`, kind: 'annual', year,
    title: `${year} 年度编码回顾`, speech: `新的一年，也记得看看走过的路。一起打开 ${year} 年的编码回顾吧！` }
    : { id: `programmer-day:${year}`, kind: 'programmer-day', year,
      title: '今天是 1024 程序员节', speech: '今天是1024程序员节，记得给自己放放假。一起伸个懒腰吧！' };
}

/** 使用设备本地日期；跨年和跨时区不借用 UTC 日历判断节日。 */
export function workbenchDay(now = new Date()): string {
  if (!Number.isFinite(now.getTime())) { throw new Error('工作台日期无效'); }
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
}

/** 元旦提供去年回顾；错过当天时，仅对有去年记录的用户补提示。 */
export function calendarNotices(now: Date, hasPreviousYear: boolean): CalendarNotice[] {
  workbenchDay(now);
  const year = now.getFullYear();
  const notices: CalendarNotice[] = [];
  if (now.getMonth() === 0 && now.getDate() === 1 || hasPreviousYear) {
    notices.push({ id: `annual:${year - 1}`, kind: 'annual', year: year - 1,
      title: `${year - 1} 年度编码回顾`,
      speech: `新的一年，也记得看看走过的路。一起打开 ${year - 1} 年的编码回顾吧！` });
  }
  if (now.getMonth() === 9 && now.getDate() === 24) {
    notices.unshift({ id: `programmer-day:${year}`, kind: 'programmer-day', year,
      title: '今天是 1024 程序员节',
      speech: '今天是1024程序员节，记得给自己放放假。一起伸个懒腰吧！' });
  }
  return notices;
}
