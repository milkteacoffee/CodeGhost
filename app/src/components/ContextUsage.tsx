import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CONTEXT_CATEGORIES, contextUsageTotal, hasUnloadedContext, sessionUsageSnapshot, sessionContextUsage, type RecordedSessionUsage, type ContextUsage as ContextUsageSnapshot } from '../api/contextUsage';
import type { MemoryRecallSnapshot } from '../api/memoryRecall';
import { SessionMemoryNotice } from './SessionMemoryNotice';
import { contextCheckpointIndex, sessionReplayMemory } from '../api/sessionHistory';
import type { Message, SessionMemory } from '../data/types';
import { useBoundedMenu } from './useBoundedMenu';
import './context-usage.css';

const labels = { messages: '消息', systemTools: '系统工具', skills: '技能', systemPrompt: '系统提示词', mcpTools: 'MCP 工具', other: '其他' };
const colors = { messages: '#4b9eff', systemTools: '#ae83e8', skills: '#25b6aa', systemPrompt: '#e8a25a', mcpTools: '#54b877', other: '#999999' };
const descriptions = { messages: '实际请求中的对话、附件和保留的摘要', systemTools: '内置工具定义、调用参数与返回结果', skills: '读取技能和技能资源的调用与返回内容', systemPrompt: '实际发送的系统提示、项目规则及语言增强', mcpTools: 'MCP 工具定义、调用参数与返回结果', other: '消息封装与可重放的思考内容等开销' };
export const formatContextTokens = (count: number): string => count >= 1_000_000 ? `${+(count / 1_000_000).toFixed(2)}M` : count >= 1_000 ? `${+(count / 1_000).toFixed(2)}K` : String(count);

export const ContextUsage = memo(function ContextUsage({ usage, messages, memory, recall, turnCount, recordedUsage, generationLabel, active, startedAt, streamText, limit, onAdjust }: {
  usage?: ContextUsageSnapshot; messages?: Message[]; memory?: SessionMemory; recall?: MemoryRecallSnapshot;
  turnCount?: number; recordedUsage?: RecordedSessionUsage; generationLabel?: string; limit: number; onAdjust: () => void;
  active?: boolean; startedAt?: string; streamText?: string;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const snapshot = useMemo(() => sessionContextUsage(usage, { messages: messages ?? [], memory }, { active: Boolean(active), startedAt, streamText }), [usage, messages, memory, active, startedAt, streamText]);
  const cumulative = useMemo(() => sessionUsageSnapshot({ messages: messages ?? [], recordedUsage }), [messages, recordedUsage]);
  const replayMemory = sessionReplayMemory(messages ?? [], memory);
  const restored = snapshot?.source === 'saved-history';
  const pendingHistory = snapshot?.pendingHistory || hasUnloadedContext({ messages: messages ?? [], memory });
  const estimated = Boolean(snapshot && (pendingHistory || snapshot.source || !snapshot.reportedTotal));
  const total = snapshot ? contextUsageTotal(snapshot) : undefined;
  const percentage = total !== undefined && limit > 0 ? total * 100 / limit : 0;
  useBoundedMenu(panel, { anchorRef: anchor, side: 'top', align: 'end', onDismiss: () => setOpen(false) });
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !panel.current?.contains(event.target) && !anchor.current?.contains(event.target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div className="context-usage">
    <button ref={anchor} className="ctx-summary" type="button" aria-label="查看上下文用量" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>
      <span className="ctx-val"><b>{total === undefined ? '—' : `${estimated ? '≈' : ''}${formatContextTokens(total)}`}</b> / <span>{formatContextTokens(limit)}</span></span>
    </button>
    {open && <div ref={panel} id={id} role="region" aria-label="上下文用量明细" className="context-usage-panel" onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); anchor.current?.focus(); } }}>
      <header><strong>当前上下文</strong><button type="button" aria-label="收起上下文用量" onClick={() => { setOpen(false); anchor.current?.focus(); }}>×</button></header>
      <div className="context-usage-total"><b>{total === undefined ? '尚无记录' : `已用 ${estimated ? '≈' : ''}${formatContextTokens(total)} / ${formatContextTokens(limit)}`}</b>{total !== undefined && <span>{percentage.toFixed(1)}%</span>}</div>
      <div className="context-usage-meter" role="progressbar" aria-label="上下文占用" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, +percentage.toFixed(1))}><span style={{ width: `${Math.min(100, percentage)}%` }} /></div>
      <p className="context-usage-caption">{pendingHistory ? '活动历史按页保存，当前显示最近一次记录，发送前会先恢复所需原文并重新预检；尚未加载的正文不能按零计算。' : '当前保留上下文的输入估算，包含历轮问答、工具结果、系统提示与摘要。获得供应商真实用量后，按同一会话和模型向上校准。缓存命中仍占窗口，发送时还须预留回复空间。压缩后释放空间。'}</p>
      {snapshot ? <>
        <h4>{pendingHistory ? '最近记录（待恢复核对）' : restored ? '已保存对话（系统开销未知）' : '当前上下文构成'} <small>本地估算 · {formatContextTokens(snapshot.estimatedTotal)}</small></h4>
        <ul>{CONTEXT_CATEGORIES.map(category => {
          const count = snapshot.categories[category];
          const share = snapshot.estimatedTotal ? count * 100 / snapshot.estimatedTotal : 0;
          const known = !restored || category === 'messages' || category === 'other' || count > 0;
          return <li key={category} style={{ '--context-color': colors[category] } as CSSProperties} title={descriptions[category]}>
            <span className="context-usage-label"><i aria-hidden="true" />{labels[category]}</span>
            <span className="context-usage-bar" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
            <span className="context-usage-count">{known ? formatContextTokens(count) : '—'}</span><span className="context-usage-share">{known ? `${share.toFixed(1)}%` : '—'}</span>
          </li>;
        })}</ul>
      </> : <p>本会话尚无请求分类记录。发送下一条消息后显示实际请求构成，不沿用其他会话的数据。</p>}
      <div className="context-usage-status"><span>自动压缩</span><strong>{snapshot?.rejection ? '上游超限，自动整理'
        : replayMemory?.windowReset || contextCheckpointIndex(messages ?? []) >= 0 ? '新窗口已启用'
        : replayMemory?.text ? '已保存摘要' : '按窗口压力触发'}</strong></div>
      <p className="context-usage-caption">整理后以交接记忆开启新窗口，旧聊天与工具原文留在本地。新窗口仍计入摘要、必要规则和当前任务的实际占用，因此不是零 Token；历史计费另行累计。</p>
      {snapshot?.rejection && <p role="status">上游已拒绝此前的上下文，本地估算不能继续作为可发送依据。会话执行将先本地整理历史，再按原模型与预算有限恢复；原始聊天记录保留。</p>}
      <details className="context-usage-details">
        <summary>用量与记忆详情</summary>
      <p>本会话已记录累计计费：输入 {formatContextTokens(cumulative.input)} / 输出 {formatContextTokens(cumulative.output)}{cumulative.estimated ? '（含估算）' : ''}。这是各次请求消费之和，重复发送的历史会重复计费，不是上方的上下文占用；压缩不会清零账单。旧记录缺失或失败未回传请核对供应商账单。</p>
      {snapshot && <p>{restored ? '从本会话保存的历史重建估算；旧版未保存的工具正文无法补回，未知系统开销显示 —。后续执行的工具上下文会随会话保存。' : '按当前保留内容本地估算；供应商实际输入高于估算时保留校准，各轮新增输出继续计入，压缩后按剩余内容重算。'}{active && '运行中包含本轮最新请求的历史与工具结果，以及正在输出的回复。'}{snapshot.containsMedia && '图片使用粗估值，音频 Token 未计入；媒体实际占用以供应商为准。'}</p>}
      {usage && <p>最近请求输入：{usage.reportedTotal ? `${formatContextTokens(usage.reportedTotal)} Token（供应商回传）`
        : `≈${formatContextTokens(contextUsageTotal(usage))} Token（本地估算）`}。</p>}
      {(snapshot?.calibration ?? 1) > 1 && <p>供应商校准系数：×{snapshot!.calibration!.toFixed(2)}。分类保留本地估算，顶部占用包含校准；实际分词仍以供应商为准。</p>}
      <section className="context-usage-memory" aria-label="自动压缩状态">
        <h4>自动压缩 <small>文本对话已启用</small></h4>
        <p>本会话累计 {turnCount ?? (messages ?? []).filter(message => message.t === 'user').length} 轮。上方是模型可用上下文的估算，不是本地聊天记录的总长度；整理后读数会回落，计费记录不清零。</p>
        <p>不再按轮数或固定百分比提前整理。预估输入放不进配置窗口（扣除回复预算），或上游已明确拒绝上下文时，整理较早的历史。上游拒绝后先本地整理，再按原模型和成本预算尝试一次；无法缩小时停止。实际分词和窗口限制以供应商为准。</p>
        <SessionMemoryNotice memory={replayMemory} />
        {generationLabel && <p>当前选择{generationLabel}生成模型：直连生成只发送本次确认的提示词，不发送聊天历史，也不使用这里的聊天上下文额度。后续修改需明确描述要求；切回文本模型后使用保留的对话与摘要。</p>}
      </section>
      <section className="context-usage-memory" aria-label="永久与单日记忆状态">
        <h4>永久 / 单日记忆 <small>本地保存 · 有界召回</small></h4>
        <p>{recall ? `最近任务准备召回：个人永久 ${recall.personal} 条 / 项目永久 ${recall.project} 条 / 单日 ${recall.daily} 条；另有 ${recall.omitted} 条未注入。${recall.chars} 字符，粗估 ${formatContextTokens(recall.estimatedTokens)} Token。${recall.warning || ''}` : '尚无记忆召回记录。新会话也会按工作区读取已启用的永久记忆；单日记忆只自动召回今天其他会话的相关摘录。'}</p>
        <p>本地记录和检索不调用模型；真正发给模型的记忆仍计入输入。固定长期规则 {recall?.rules ?? 0} 条，每轮完整注入，最多 12000 字符，超限会暂停并提示整理；其他背景按最多 6000 字符召回。可在设置 → Agent 与 Skills 管理。明确说“我希望每次…”或“项目记忆：…”可保存约定；可复用流程会生成待审阅 Skill 草稿。</p>
      </section>
      </details>
      <button className="context-usage-adjust" type="button" onClick={() => { setOpen(false); anchor.current?.focus(); onAdjust(); }}>调整上下文上限</button>
    </div>}
  </div>;
});
