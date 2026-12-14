import { useCallback, useRef, useState } from 'react';
import type { ScheduledTask } from '../api/scheduledTaskTypes';
import { scheduledTaskStore } from '../api/scheduledTaskStore';
import { useToast } from '../store/store';
import { getScheduledTaskScheduler } from './ScheduledTaskRuntime';
import type { AutomationTaskAction } from './AutomationTaskCard';

export function useAutomationActions(onEdit: (task: ScheduledTask) => void) {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [stoppingId, setStoppingId] = useState('');
  const toast = useToast();
  const action = useCallback(async (operation: () => Promise<unknown>) => {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    try { await operation(); }
    catch (error) { toast(error instanceof Error ? error.message : '操作失败，请重试'); }
    finally { locked.current = false; setPending(false); }
  }, [toast]);
  const perform = (task: ScheduledTask, kind: AutomationTaskAction) => {
    if (locked.current) return;
    if (kind === 'edit') { onEdit(task); return; }
    if (kind === 'pause') { void action(() => scheduledTaskStore.pause(task.id)); return; }
    if (kind === 'delete') {
      if (window.confirm('删除“' + task.name + '”？已保存的结果会话和运行记录不会删除。')) {
        void action(() => scheduledTaskStore.remove(task.id));
      }
      return;
    }
    if (kind === 'run' && !window.confirm('立即运行“' + task.name + '”？\n\n将在独立会话中调用 ' + task.model
      + '，使用已保存的权限和单次预算 ¥' + task.budget + '；原定时规则不变。')) return;
    void action(async () => {
      const scheduler = getScheduledTaskScheduler();
      if (!scheduler) throw new Error('定时执行仅在 CodeGhost 桌面端可用');
      if (kind === 'stop') { scheduler.stop(task.id); setStoppingId(task.id); }
      else { setStoppingId(''); await scheduler.runNow(task.id); }
    });
  };
  const retry = () => { void action(async () => {
    await scheduledTaskStore.refresh();
    window.dispatchEvent(new Event('codeghost:scheduled-tasks-retry'));
  }); };
  return { pending, stoppingId, perform, retry };
}
