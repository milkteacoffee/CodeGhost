// ══════════════════════════════════════════════════
// 计划卡片：计划模式产出的可审批执行计划
// ══════════════════════════════════════════════════
import { useRef, useState } from 'react';
import type { PlanBlock } from '../data/types';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { inspectFailedTaskRetry } from '../api/sessionTasks';

interface Props {
  plan: PlanBlock;
  onApprove: () => void;
  onReject: () => void;
  messageId?: string;
  sessionId?: string;
  workspacePath?: string;
  busy?: boolean;
  onRetry?: () => Promise<void>;
}

const STATUS_TEXT: Record<PlanBlock['status'], string> = {
  drafting: '正在调研',
  pending: '待你确认',
  approved: '执行中',
  rejected: '已取消',
  interrupted: '已中断',
  done: '已完成',
};

function StepIcon({ s }: { s: 'done' | 'doing' | 'todo' | 'skipped' }) {
  if (s === 'done') return <I name="i-check" size={13} className="c-ok" />;
  if (s === 'doing') return <I name="i-zap" size={13} className="c-think" />;
  if (s === 'skipped') return <I name="i-x" size={13} className="dim" />;
  return <I name="i-chev-r" size={13} className="dim" />;
}

export function PlanCard({ plan, onApprove, onReject, messageId, sessionId = '', workspacePath = '', busy = false, onRetry }: Props) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retryLock = useRef(false);
  const preview = inspectFailedTaskRetry(plan, sessionId, workspacePath);
  const retryDisabled = busy || retrying || !preview.allowed || !onRetry;
  const confirmRetry = async () => {
    if (retryDisabled || retryLock.current || !previewOpen) return;
    retryLock.current = true;
    setRetrying(true);
    try { await onRetry?.(); }
    finally { retryLock.current = false; setRetrying(false); setPreviewOpen(false); }
  };
  const pending = plan.status === 'pending';
  const done = plan.status === 'done';
  const rejected = plan.status === 'rejected';
  const finished = plan.steps.filter((s) => s.s === 'done').length;

  return (
    <div id={messageId} tabIndex={messageId ? -1 : undefined} className={`card plan-card ${plan.status}`}>
      <div className="plan-head">
        <I name={done ? 'i-check' : rejected ? 'i-x' : 'i-bulb'} size={14} className={done ? 'c-ok' : rejected ? 'dim' : 'c-think'} />
        <span className="plan-title">执行计划</span>
        <span className={`plan-status ${plan.status}`}>{STATUS_TEXT[plan.status]}</span>
        <div className="flex-sp" />
        {plan.steps.length > 0 && plan.status !== 'drafting' && (
          <span className="plan-progress">{finished} / {plan.steps.length}</span>
        )}
      </div>

      {plan.summary && <p className="plan-summary">{plan.summary}</p>}

      {plan.status === 'drafting' ? (
        <div className="thinking">
          <i className="dot" /><i className="dot" /><i className="dot" />
          <span>正在只读调研，暂不改动任何文件…</span>
        </div>
      ) : (
        <ol className="plan-steps">
          {plan.steps.map((step) => (
            <li key={step.id} className={`plan-step ${step.s}`}>
              <StepIcon s={step.s} />
              <span className="plan-step-text">{step.text}
                {step.failureReason && <small role="status" style={{ display: 'block' }}>失败原因：{step.failureReason}</small>}
                <details className="plan-step-details"><summary>范围与验收</summary>
                {step.evidence && <small style={{ display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>模型报告（非独立验收）：{step.evidence}</small>}
                <small style={{ display: 'block' }}>验收：{step.acceptance || '尚未定义独立验收条件'}{step.reportedStatus === 'done' && step.s !== 'done' ? ' · 自报完成，待验收' : ''}</small>
                {step.checks?.map((check, index) => <small key={index} style={{ display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  独立验收 {index + 1}：{check.kind === 'command'
                    ? `命令 ${JSON.stringify(check.cmd)} · 参数 ${JSON.stringify(check.args || [])}（安全重试不支持）`
                    : `${check.kind === 'file_exists' ? '文件存在' : check.kind === 'file_absent' ? '文件不存在' : '文件包含文本'} · 路径 ${JSON.stringify(check.path)}${check.kind === 'file_contains' ? ` · 文本 ${JSON.stringify(check.text)}` : ''}`}
                </small>)}
                <small style={{ display: 'block', overflowWrap: 'anywhere' }}>范围：{step.paths?.join('、') || '未限定'} · 依赖：{step.dependsOn?.map(id => plan.steps.find(item => item.id === id)?.text || id).join('、') || '无'}{step.s === 'done' ? ' · 已完成，重试时保留且不重放' : ''}</small>
                {!!step.evidenceRefs?.length && <details><summary>真实工具记录（{step.evidenceRefs.length}）</summary>{step.evidenceRefs.map(ref => <small key={ref.id} style={{ display: 'block', overflowWrap: 'anywhere' }}>{ref.status === 'passed' ? '工具成功' : '工具失败'} · {ref.tool} · {ref.summary}（不自动等于本步骤验收通过）</small>)}</details>}
                </details>
              </span>
            </li>
          ))}
        </ol>
      )}

      {pending && (
        <div className="plan-actions">
          <Tooltip
            label="批准并执行"
            description="同意方案后执行，默认逐次确认改动。若本轮选择全部放行，仍受须确认和禁止规则约束。"
            placement="top"
          >
            <button className="btn primary" onClick={onApprove}>
              <I name="i-check" size={13} />批准并执行
            </button>
          </Tooltip>
          <Tooltip
            label="放弃这个计划"
            description="不改动任何文件，把控制权交回给你。你可以补充要求后重新发起。"
            status="warning"
            placement="top"
          >
            <button className="btn" onClick={onReject}>放弃</button>
          </Tooltip>
          <div className="flex-sp" />
          <span className="plan-hint">同意方案后才开始改文件</span>
        </div>
      )}

      {rejected && <p className="plan-note">已取消。请以工具记录和项目文件夹变更为准。{plan.note ? `备注：${plan.note}` : ''}</p>}
      {plan.status === 'interrupted' && <p className="plan-note">{plan.note || '执行已中断，请检查项目文件夹后重新发起任务；不会自动重放操作。'}</p>}
      {plan.status === 'interrupted' && <div className="plan-note">
        <Tooltip label="预览失败分项重试" description="检查失败原因、依赖和范围，不执行任何操作。" placement="top"><button className="btn" aria-expanded={previewOpen} disabled={busy || retrying} onClick={() => setPreviewOpen(open => !open)}>预览失败分项重试</button></Tooltip>
        {previewOpen && <section aria-label="失败分项重试预览">
          <p>仅重试失败分项及必要依赖；已完成 {finished} 项保留、不重放。最多三次尝试（含首次），当前 {plan.attempts?.length || 0} / 3。</p>
          <p>预览不代表安全授权。确认后仍须原生核验原目录身份、文件前像与冲突；新尝试需要重新审批，不复用历史授权。</p>
          <p>安全重试仅支持明确列出的文件路径和内置文件验收。重试不允许任意 Shell、MCP、进程或 Git 副作用，也不执行命令型验收；启用的命令 Hook 会接受安全检查并阻断重试，不会被静默跳过。</p>
          <ul>{plan.steps.filter(step => preview.stepIds.includes(step.id)).map(step => <li key={step.id} style={{ overflowWrap: 'anywhere' }}>{step.text} · {step.failureReason || '必要依赖'} · 范围：{step.paths?.join('、') || '未限定'} · 依赖：{step.dependsOn?.join('、') || '无'}</li>)}</ul>
          {preview.reasons.map(reason => <p key={reason} role="status">{reason}</p>)}
          {plan.safety?.blockedReason && <p role="status">{plan.safety.blockedReason}</p>}
          {busy && <p role="status">当前有任务执行中，请等待结束。</p>}
          <Tooltip label="确认重试并申请新审批" description={preview.reasons.join('；') || '核验原项目文件夹快照，通过后重新申请计划和工具审批。'} placement="top"><button className="btn primary" disabled={retryDisabled} onClick={() => void confirmRetry()}>{retrying ? '正在核验或执行…' : '确认重试并申请新审批'}</button></Tooltip>
        </section>}
      </div>}
      {plan.attemptId && <details className="plan-note"><summary>任务与尝试记录（{plan.attempts?.length || 0} / 3）</summary>
        <p style={{ overflowWrap: 'anywhere' }}>计划 {plan.planId} · 尝试 {plan.attemptId} · 会话 {plan.sessionId || '未知'} · 项目文件夹 {plan.workspace || '未知'}</p>
        <ol>{plan.attempts?.map(attempt => <li key={attempt.attemptId} style={{ overflowWrap: 'anywhere' }}>
          <p>{attempt.attemptId} · {{ pending: '待审批', running: '执行中', interrupted: '已中断', done: '已完成' }[attempt.status]}{attempt.reason ? ` · ${attempt.reason}` : ''}</p>
          <p>范围：{attempt.stepIds.map(id => plan.steps.find(step => step.id === id)?.text || id).join('、') || '未记录'} · 工具调用：{attempt.toolCalls ?? '未记录'} / 预算 {attempt.budget ?? '未记录'}</p>
          <p>开始：{attempt.startedAt || '未记录'} · 结束：{attempt.endedAt || '未结束'}</p>
        </li>)}</ol>
      </details>}
      {done && <p className="plan-note">计划已执行完毕，可在右侧「变更审查」查看完整 Diff。</p>}
    </div>
  );
}
