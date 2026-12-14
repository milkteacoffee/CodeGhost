import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAppSelector } from '../store/store';
import { readUsageLedger, USAGE_LEDGER_KEY } from '../api/usageLedger';
import { readAnnualCoding } from '../api/annualCoding';
import { calendarNotices, type CalendarNotice } from '../api/workbenchCalendar';
import { createWorkbenchReminderCheck, nextWorkbenchDayDelay } from '../api/workbenchReminders';
import { celebrateWithCompanion, claimCalendarNotice, openPersonalWorkbench, parseWorkbench,
  workbenchSnapshot, WORKBENCH_OPEN_EVENT } from '../api/workbenchState';
import { persistentStorage, subscribePersistence } from '../api/persistentKv';
import { ErrorBoundary } from './ErrorBoundary';
import { DialogReturnFocusProvider } from './DialogReturnFocus';
import './personal-workbench.css';

const PersonalWorkbench = lazy(() => import('./PersonalWorkbench').then(module => ({ default: module.PersonalWorkbench })));

/** 跟随主窗口生命周期检查本地节日，不启动后台服务或付费模型。 */
export function WorkbenchRuntime() {
  const busy = useAppSelector(state => state.sessions.work.some(session => session.status === 'run'));
  const [open, setOpen] = useState<{ year?: number }>();
  const [notice, setNotice] = useState<CalendarNotice>();
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(!document.hidden);
  const busyRef = useRef(busy);
  const checking = useRef(false);
  const announced = useRef('');
  const latest = useRef({ notice, open, celebrations: false });
  const checkNow = useRef<() => void>(() => {});
  const raw = useSyncExternalStore(subscribePersistence, workbenchSnapshot);
  let celebrations = false;
  try { celebrations = parseWorkbench(raw).celebrations; } catch { /* 检查函数显示持久化错误。 */ }
  busyRef.current = busy;
  latest.current = { notice, open, celebrations };
  useEffect(() => {
    const show = (event: Event) => {
      const year = (event as CustomEvent<{ year?: unknown }>).detail?.year;
      setOpen({ year: Number.isInteger(year) && Number(year) >= 1970
        && Number(year) <= new Date().getFullYear() ? Number(year) : undefined });
    };
    window.addEventListener(WORKBENCH_OPEN_EVENT, show);
    return () => window.removeEventListener(WORKBENCH_OPEN_EVENT, show);
  }, []);
  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    let dialogDeferred = false;
    const reminders = createWorkbenchReminderCheck({
      preferences: () => parseWorkbench(workbenchSnapshot()),
      annualYears: () => readAnnualCoding(readUsageLedger()).years,
      annualRevision: () => persistentStorage.getItem(USAGE_LEDGER_KEY),
      claim: claimCalendarNotice,
    });
    const check = async () => {
      setVisible(!document.hidden);
      if (latest.current.notice && !calendarNotices(new Date(), true).some(item => item.id === latest.current.notice?.id)) {
        setNotice(undefined); return;
      }
      if (checking.current || document.hidden || busyRef.current || latest.current.notice || latest.current.open) { return; }
      if (document.querySelector('[role="dialog"]')) { dialogDeferred = true; return; }
      dialogDeferred = false;
      checking.current = true;
      try {
        const item = await reminders(new Date());
        if (!disposed && item) { setNotice(item); }
      } catch (failure) {
        if (!disposed) { setError(failure instanceof Error ? failure.message : '本地节日提醒读取失败'); }
      } finally { checking.current = false; }
    };
    const refresh = () => {
      clearTimeout(timer);
      if (!document.hidden && latest.current.celebrations) {
        timer = window.setTimeout(refresh, nextWorkbenchDayDelay(new Date()));
      }
      void check();
    };
    checkNow.current = refresh;
    refresh();
    const dialogReturn = () => {
      if (dialogDeferred && !document.querySelector('[role="dialog"]')) { refresh(); }
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    document.addEventListener('focusin', dialogReturn);
    return () => {
      disposed = true; clearTimeout(timer); window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      document.removeEventListener('focusin', dialogReturn);
    };
  }, []);
  useEffect(() => { checkNow.current(); }, [busy, notice, open, raw]);
  useEffect(() => {
    if (notice && visible && !busy && !open && celebrations && announced.current !== notice.id) {
      announced.current = notice.id;
      celebrateWithCompanion(notice);
    }
  }, [notice, visible, busy, open, celebrations]);
  return <>
    {notice && visible && !busy && !open && celebrations && <aside className="workbench-notice" aria-label="节日与年度提醒" role="status">
      <strong>{notice.title}</strong><p>{notice.speech}</p>
      <button type="button" onClick={() => {
        openPersonalWorkbench(notice.kind === 'annual' ? notice.year : undefined); setNotice(undefined);
      }}>{notice.kind === 'annual' ? '查看年度回顾' : '年度与节日设置'}</button>
      <button type="button" aria-label="关闭本次节日提醒" onClick={() => setNotice(undefined)}>稍后再看</button>
    </aside>}
    {error && <aside className="workbench-notice" role="alert"><p>{error}</p>
      <button type="button" onClick={() => { openPersonalWorkbench(); setError(''); }}>检查年度与节日设置</button>
      <button type="button" onClick={() => setError('')}>关闭</button></aside>}
    {open && <DialogReturnFocusProvider><ErrorBoundary><Suspense fallback={<div role="status">正在打开年度回顾…</div>}>
      <PersonalWorkbench initialYear={open.year} onClose={() => setOpen(undefined)} />
    </Suspense></ErrorBoundary></DialogReturnFocusProvider>}
  </>;
}
