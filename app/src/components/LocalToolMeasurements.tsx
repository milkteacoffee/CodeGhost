import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createLocalToolMeasurements, type LocalToolMeasurements as Measurements } from '../api/localToolMeasurements';
import { measurementActivities, measurementActivityCost, summarizeMeasurements } from '../api/localToolMeasurementSummary';
import { MEASUREMENT_EXPORT_NOTICE } from '../api/localToolMeasurementExport';
import type { MeasurementPhase, MeasurementTotals } from '../api/localToolMeasurementTypes';
import { LocalToolMeasurementAnnotation } from './LocalToolMeasurementAnnotation';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import '../styles/local-tool-measurements.css';

const PHASES: Record<MeasurementPhase, string> = { creation: '首次制作', reuse: '日常复用', maintenance: '规则维护' };
const STATUS = { running: '未结束/需核对', succeeded: '程序完成，正确性待人工', failed: '运行失败', cancelled: '已取消', stopped: '关闭/停止，未确认完成' };
const utcDate = (at: number) => new Date(at).toISOString().slice(0, 10);
function Totals({ title, total }: { title: string; total: MeasurementTotals }) {
  return <article className="local-tool-measurement-total"><h3>{title} · {total.activities} 次活动</h3>
    <p>观察历时 {(total.observedMs / 60000).toFixed(2)} 分钟 · {total.unknownDurations} 次耗时未知</p>
    <p>用户人工 {total.humanMinutes} 分钟（{total.unknownHuman} 次未知）；帮助 {total.helpMinutes} 分钟（{total.unknownHelp} 次未知）</p>
    <p>人工正确 {total.correct} · 错误 {total.incorrect} · 未核验 {total.unreviewed} · 独立正确复用 {total.independentCorrectReuses}</p>
    <p>终态失败 {total.failed} · 取消 {total.cancelled} · 关闭/停止 {total.stopped} · 未结束 {total.running} · 操作失败 {total.failures}</p>
    <p>修改 {total.ruleEdits} · 切换 {total.versionSwitches} · 停止请求 {total.stopRequests}</p>
    <p>模型回执 {total.modelRequests} · {total.unknownAttempts} 次授权尝试缺回执（不当零请求）</p>
    <p>账单核对 ¥{total.actualCny.toFixed(6)} · 估算 ¥{total.estimatedCny.toFixed(6)} · {total.unknownComponents} 项费用未知</p>
  </article>;
}
export function LocalToolMeasurements({ onClose, controller: supplied }: { onClose: () => void; controller?: Measurements }) {
  const [controller] = useState(() => supplied ?? createLocalToolMeasurements());
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [from, setFrom] = useState(utcDate(state.period.from));
  const [to, setTo] = useState(utcDate(state.period.to - 1));
  const [confirmed, setConfirmed] = useState<string>();
  const lifecycle = useRef(0);
  const close = () => { if (!state.busy) onClose(); };
  const ref = useDialogFocus<HTMLElement>(true, close);
  useEffect(() => {
    lifecycle.current += 1; void controller.refresh();
    return () => { const current = ++lifecycle.current; queueMicrotask(() => { if (current === lifecycle.current) controller.dispose(); }); };
  }, [controller]);
  const activities = measurementActivities(state.journal).filter(activity => activity.start.at >= state.period.from && activity.start.at < state.period.to);
  const summary = state.summary;
  const toolIds = [...new Set(activities.map(activity => activity.finish?.toolId ?? activity.start.toolId))];
  return <div className="modal-mask local-tool-mask local-tool-measurement-mask"><section ref={ref} className="local-tool-maker local-tool-measurements" role="dialog"
    aria-modal="true" aria-labelledby="local-tool-measurement-title" tabIndex={-1}>
    <header className="local-tool-header"><div><p className="local-tool-eyebrow">仅本机 · 复用证据，不是价值宣称</p>
      <h1 id="local-tool-measurement-title" data-dialog-initial tabIndex={-1}>长期复用度量</h1><p>制作、日常和维护分开；失败与未知也算在内。</p></div>
      <button className="icon-btn" disabled={state.busy} onClick={close} aria-label="关闭复用度量"><I name="i-x" size={18} /></button></header>
    <div className="local-tool-body">
      <section className="local-tool-section"><h2>统计范围</h2>
        <p>只记录本版本接入后的本机操作；未接入的旧活动/独立 Node 运行不补造。</p>
        <p>窗口墙钟用于活动起始日期；新活动历时由进程单调时钟计量，含等待，不是人工工时。
          同一采集时间线的记录时刻不倒退；人工补记不早于当时读到的活动事件。
          旧耗时不重算，不保证跨休眠或重启计时。</p>
        <form className="local-tool-library-actions" onSubmit={event => { event.preventDefault(); controller.setPeriod({ from: Date.parse(from + 'T00:00:00Z'), to: Date.parse(to + 'T00:00:00Z') + 86400000 }); }}>
          <label>开始日期（UTC，含）<input aria-label="开始日期" type="date" value={from} disabled={state.busy} onChange={event => setFrom(event.target.value)} required /></label>
          <label>结束日期（UTC，含）<input aria-label="结束日期" type="date" value={to} disabled={state.busy} onChange={event => setTo(event.target.value)} required /></label>
          <button disabled={state.busy}>应用期间</button><button type="button" disabled={state.busy} onClick={() => void controller.refresh()}>刷新本地记录</button></form>
        <p className="local-tool-hint">按活动开始时间归属 UTC [开始, 次日结束)，不按版本活动指针改历史；跨期活动不摊销，迟到回执计入原活动的最新快照。制作前成本需在试验记录单列。</p>
      </section>
      {state.error && <p className="local-tool-error" role="alert">{state.error} 下方活动可能是上次快照，请刷新核对，不能当完整统计。</p>}
      {state.notice && <p className="local-tool-notice" role="status">{state.notice}</p>}
      {summary && <section className="local-tool-section"><h2>期间汇总</h2><div className="local-tool-measurement-grid">
        {Object.entries(PHASES).map(([phase, label]) => <Totals key={phase} title={label} total={summary.phases[phase as MeasurementPhase]} />)}</div>
        <Totals title="本次期间全部直接成本（含失败）" total={summary.total} />
        <p className="local-tool-measurement-unit">每次独立正确复用：{summary.perCorrectReuse.status === 'noSuccess' ? '无成功结果，不能计算单次成本'
          : '已知部分 ¥' + summary.perCorrectReuse.knownCny!.toFixed(6) + (summary.perCorrectReuse.status === 'incomplete' ? '；仍有未知费用/未结束活动，不是完整成本' : summary.perCorrectReuse.status === 'estimate' ? '（包含估算）' : '（人工账单口径）')}</p>
        <p>人工分钟单列，未折算工资；零模型请求不等于零总成本。未执行 8 人/四周真实研究，不据此判断竞争力。</p>
        <details><summary>按工具 ID 分开核对（各版本登记保留在活动详情）</summary>
          {toolIds.map(toolId => <Totals key={toolId} title={toolId} total={summarizeMeasurements(state.journal, state.period, toolId).total} />)}
        </details></section>}
      <section className="local-tool-section"><h2>活动与人工依据（{activities.length}）</h2>
        {!activities.length && <p>所选期间暂无记录；不是零成本或研究完成。</p>}
        {activities.toReversed().map(activity => {
          const identity = activity.finish ?? activity.start; const cost = measurementActivityCost(activity);
          return <details className="local-tool-details local-tool-measurement-activity" key={activity.start.activityId}>
            <summary>{PHASES[activity.start.phase]} · {new Date(activity.start.at).toLocaleString()} · {STATUS[activity.status]}</summary>
            <p>工具 {identity.toolId} · v{identity.version ?? '草稿'} · 活动 {activity.start.activityId}</p>
            <p>登记 {identity.registrationId ?? '未登记/制作中'} · 原生运行/来源 {activity.finish?.sourceId ?? '无终态来源'}</p>
            <p>模型回执 {activity.requests.length} / 授权尝试 {activity.attempts.length} · 账单 ¥{cost.actualCny.toFixed(6)} / 估算 ¥{cost.estimatedCny.toFixed(6)} / 未知 {cost.unknownComponents}</p>
            <p>人工修订 {activity.annotations.length} 次 · 来源 {activity.annotation?.source ?? '未标注'} · 依据 {activity.annotation?.referenceCode ?? '未标注'}</p>
            <LocalToolMeasurementAnnotation key={activity.annotation?.id ?? 'new'} activity={activity} controller={controller} disabled={state.busy} />
            <details><summary>原始事件（不含业务正文）</summary><pre>{JSON.stringify(state.journal.events.filter(event => event.activityId === activity.start.activityId), null, 2)}</pre></details>
          </details>;
        })}</section>
      <section className="local-tool-section"><h2>审阅并脱敏导出</h2><p>{MEASUREMENT_EXPORT_NOTICE}</p>
        <button disabled={state.busy} onClick={() => { setConfirmed(undefined); void controller.reviewExport(); }}>生成完整脱敏预览</button>
        {state.exportReview && <><details open><summary>将写入文件的全部 JSON</summary><pre className="local-tool-measurement-preview">{state.exportReview}</pre></details>
          <label className="local-tool-check"><input type="checkbox" disabled={state.busy} checked={confirmed === state.exportReview}
            onChange={event => setConfirmed(event.target.checked ? state.exportReview : undefined)} />已审阅完整内容，确认导出到新空目录（不上传）</label>
          <button disabled={state.busy || confirmed !== state.exportReview} onClick={() => void controller.export(confirmed, confirmed === state.exportReview)}>选择新空目录并导出</button></>}
      </section>
    </div></section></div>;
}
