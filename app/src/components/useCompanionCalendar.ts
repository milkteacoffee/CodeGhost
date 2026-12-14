import { useEffect, useState } from 'react';
import { normalizeCalendarNotice, type CalendarNotice } from '../api/workbenchCalendar';
import { COMPANION_CALENDAR_EVENT } from '../api/workbenchState';

const CELEBRATION_MS = 10_000;

/** 排队展示固定本地问候，不修改任务状态、工作时长或成长计数。 */
export function useCompanionCalendar(busy: boolean, greetings: boolean) {
  const [cue, setCue] = useState<{ notice: CalendarNotice; manual: boolean }>();
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const notice = normalizeCalendarNotice(detail);
      if (notice) { setCue({ notice, manual: detail.manual === true }); }
    };
    window.addEventListener(COMPANION_CALENDAR_EVENT, receive);
    return () => window.removeEventListener(COMPANION_CALENDAR_EVENT, receive);
  }, []);
  const active = !busy && Boolean(cue && (greetings || cue.manual));
  useEffect(() => {
    if (!active) { return; }
    const timer = window.setTimeout(() => setCue(undefined), CELEBRATION_MS);
    return () => clearTimeout(timer);
  }, [active, cue]);
  return { notice: active ? cue?.notice : undefined, dismiss: () => setCue(undefined) };
}
