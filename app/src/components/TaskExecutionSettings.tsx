import { Select } from './ui/Select';
import { useState } from 'react';
import { normalizeTaskExecution, TASK_INSTRUCTION_LIMIT, TASK_ROUND_LIMIT,
  type TaskExecutionConfig } from '../api/taskExecutionConfig';
import { useDialogFocus } from './useDialogFocus';
import './task-composer.css';

interface Props {
  value?: TaskExecutionConfig;
  onSave: (value: TaskExecutionConfig) => boolean;
  onClose: () => void;
}

export function TaskExecutionSettings({ value, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(() => normalizeTaskExecution(value));
  const dialog = useDialogFocus<HTMLDivElement>(true, onClose);
  const field = (key: 'goal' | 'acceptance' | 'contextNotes', label: string, placeholder: string) =>
    <label>{label}<textarea aria-label={label} value={draft[key]} maxLength={TASK_INSTRUCTION_LIMIT} placeholder={placeholder}
      onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} /></label>;
  return <div className="modal-mask" onClick={onClose}>
    <div ref={dialog} className="modal task-execution-modal" role="dialog" aria-modal="true"
      aria-labelledby="task-execution-title" tabIndex={-1} onClick={event => event.stopPropagation()}>
      <form onSubmit={event => { event.preventDefault(); if (onSave(normalizeTaskExecution(draft))) { onClose(); } }}>
        <div className="modal-head"><strong id="task-execution-title">目标与上下文</strong>
          <button type="button" aria-label="关闭目标与上下文" onClick={onClose}>×</button></div>
        <div className="modal-body task-execution-fields">
          <p>下条任务生效；不无限运行，不绕过权限和费用确认。</p>
          {field('goal', '持久目标', '例如：完成当前项目的桌面端发布，每次修改后运行相关测试')}
          {field('acceptance', '完成标准', '例如：专项与回归通过，交付可运行产物；未通过项如实记录')}
          <label>任务上下文<Select aria-label="任务上下文" value={draft.contextMode} onChange={event => setDraft(current => ({
            ...current, contextMode: event.target.value as TaskExecutionConfig['contextMode'],
          }))}>
            <option value="conversation">沿用当前会话上下文与记忆（默认）</option>
            <option value="current-task">仅当前任务与固定上下文</option>
          </Select></label>
          <small>仅当前任务模式不发送旧聊天和记忆，不删除历史；显式继续未完成任务或重试仍保留必要执行证据。项目规则和工具权限始终有效。</small>
          {field('contextNotes', '固定上下文', '填写需要每次携带的项目约束或背景；不要填写密钥')}
          <label>每次任务最多执行轮次<input type="number" min="1" max={TASK_ROUND_LIMIT}
            value={draft.roundBudget ?? ''} placeholder="沿用全局设置" onChange={event => setDraft(current => ({
              ...current, roundBudget: event.target.value ? Number(event.target.value) : undefined,
            }))} /></label>
          <small>1～{TASK_ROUND_LIMIT}轮；留空沿用全局设置。文字会占用少量输入Token，费用上限和停止按钮始终生效。</small>
        </div>
        <div className="modal-foot"><button type="button" className="btn"
          onClick={() => setDraft(normalizeTaskExecution())}>恢复默认</button>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="submit" className="btn btn-primary">保存配置</button></div>
      </form>
    </div>
  </div>;
}
