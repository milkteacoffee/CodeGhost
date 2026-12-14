import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createLocalToolLibrary, type LocalToolLibrary as Library } from '../api/localToolLibrary';
import { dailyRunIsSuccess, dailyRunLabel } from '../api/localToolLibraryTypes';
import { describeLocalTool } from '../api/localToolTypes';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import { DailyCountsView, LocalToolLibraryResult } from './LocalToolLibraryResult';
import { LocalToolMeasurements } from './LocalToolMeasurements';
import { activePin, readToolPins, updateToolPin } from '../api/localToolPins';
import type { ToolRegistration } from '../api/localToolLibraryTypes';
import '../styles/local-tools.css';
import '../styles/local-tool-library.css';

const BUSY = { opening: '打开本地工具库', refreshing: '刷新登记与历史', registering: '本地复核首版本资产',
  selecting: '选择固定工具或本批文件', preflight: '本地预检（不写成果）', running: '固定规则运行中',
  inspecting: '读回核对历史成果', cleaning: '仅清理确认的索引记录' };
export function LocalToolLibrary({ onClose, library: supplied, pinnedId }: { onClose: () => void; library?: Library; pinnedId?: string }) {
  const [library] = useState(() => supplied ?? createLocalToolLibrary());
  const state = useSyncExternalStore(library.subscribe, library.getSnapshot);
  const [pins, setPins] = useState(readToolPins);
  const [pinError, setPinError] = useState('');
  const opened = useRef(false);
  const pin = (entry: ToolRegistration | string, enabled: boolean) => {
    try { setPins(updateToolPin(entry, enabled)); setPinError(''); }
    catch (error) { setPinError(String(error)); }
  };
  const target = pins.find(item => item.id === pinnedId);
  const missingPin = pinnedId && state.view && !state.busy && (!target || !activePin(state.view, target));
  useEffect(() => {
    if (!pinnedId || opened.current || !state.view || state.busy) return;
    opened.current = true;
    if (target && activePin(state.view, target)) void library.selectTool(target.id);
  }, [library, pinnedId, target, state.view, state.busy]);
  const [allowRegistration, setAllowRegistration] = useState(false);
  const [measurementsOpen, setMeasurementsOpen] = useState(false);
  const [confirmedBatch, setConfirmedBatch] = useState<typeof state.selection.preflight>(null);
  const [cleanupConfirmation, setCleanupConfirmation] = useState<typeof state.cleanup>();
  const lifecycle = useRef(0);
  const close = () => { if (!state.busy) onClose(); };
  const ref = useDialogFocus<HTMLElement>(!measurementsOpen, close);
  useEffect(() => {
    lifecycle.current += 1; void library.start();
    return () => {
      const cleanup = ++lifecycle.current;
      queueMicrotask(() => {
        if (lifecycle.current === cleanup) void library.dispose().catch(() => console.warn('工具库会话释放失败，请重新打开并核对未完成记录。'));
      });
    };
  }, [library]);
  const disabled = !!state.busy;
  const selected = state.view?.tools.find(tool => tool.registration.id === state.selection.registrationId)?.registration;
  const prepared = state.selection.preflight;
  const make = () => { if (!disabled) { onClose(); window.dispatchEvent(new Event('codeghost:local-tool-maker')); } };
  return <><div className="modal-mask local-tool-mask"><section ref={ref} className="local-tool-maker local-tool-library" role="dialog"
    aria-modal="true" aria-labelledby="local-tool-library-title" tabIndex={-1}>
    <header className="local-tool-header"><div><p className="local-tool-eyebrow">我的本地小工具 · 固定规则，重复使用</p>
      <h1 id="local-tool-library-title" data-dialog-initial tabIndex={-1}>选文件，直接得到结果</h1>
      <p>日常使用不找旧聊天、不配置模型、不自动付费修复。</p></div>
      <button type="button" className="icon-btn" aria-label="关闭工具库" disabled={disabled} onClick={close}><I name="i-x" size={18} /></button>
    </header><div className="local-tool-body">
      <section className="local-tool-section" aria-label="本地工具列表">
        <div className="local-tool-library-actions"><h2>已登记工具 {state.view?.tools.length ?? 0}/{state.view?.maxTools ?? 50}</h2>
          <button disabled={disabled} onClick={() => void library.refresh()}>刷新登记与历史</button><button disabled={disabled} onClick={make}>制作新工具</button>
          <button disabled={disabled} onClick={() => setMeasurementsOpen(true)}>长期复用度量</button>
          <button disabled={disabled} onClick={() => window.dispatchEvent(new CustomEvent('codeghost:local-tool-transfer'))}>导入开放工具包</button></div>
        <p className="local-tool-hint">这里只登记你选择的本机 U 首版本清单，不扫描磁盘。版本资产中的业务样本只在本地复核，登记不自动运行。</p>
        <label className="local-tool-check"><input type="checkbox" checked={allowRegistration} disabled={disabled}
          onChange={event => setAllowRegistration(event.target.checked)} />允许本地读取所选 .version.json 及同目录列出的合同、样本/期望和校验成果。</label>
        <button disabled={disabled || !allowRegistration} onClick={() => { setAllowRegistration(false); void library.register(allowRegistration); }}>选择首版本清单并登记</button>
        {state.view?.error && <div className="local-tool-error" role="alert"><p>{state.view.error}</p>
          <button disabled={disabled} onClick={() => library.prepareCleanup({ scope: 'reset', key: 'catalog', label: '整份损坏的工具索引（全部登记与历史，不删除文件）' })}>审阅重置损坏索引</button></div>}
        {state.view && !state.view.error && !state.view.tools.length && <p className="local-tool-library-empty">还没有登记的小工具。已有制作成果就选清单；没有则从“制作新工具”开始。</p>}
        {missingPin && <p role="alert">固定版本已不可用，请核对登记和活动版本。</p>}
        {pinError && <p role="alert">{pinError}</p>}
        {state.view && pins.filter(item => !activePin(state.view, item)).map(item =>
          <p key={item.id}>{item.name} v{item.version} 已不可用 <button disabled={disabled} onClick={() => pin(item.id, false)}>移除快捷入口</button></p>)}
        <div className="local-tool-library-cards">{state.view?.tools.toSorted((a,b) =>
          Number(pins.some(p => p.id === b.registration.id)) - Number(pins.some(p => p.id === a.registration.id))).map(tool => {
          const pinned = pins.some(item => item.id === tool.registration.id);
          const entry = tool.registration;
          const last = state.view?.runs.filter(run => run.record.registrationId === entry.id).at(-1);
          return <article key={entry.id} className={'local-tool-library-card' + (selected?.id === entry.id ? ' selected' : '')}>
            <h3>{entry.contract.name} <span>v{entry.version} · 纯规则 · {tool.active === false ? '历史版本' : '活动版本'}</span></h3>
            <p>UTF-8 CSV · {entry.contract.fields.length} 个输入列 → {entry.contract.output.length} 个输出列</p>
            <p className="local-tool-hint">{last ? '上次：' + dailyRunLabel(last) + ' · ' + new Date(last.record.startedAt).toLocaleString() : '尚无日常运行记录'}</p>
            {tool.error && <p className="local-tool-error" role="alert">不可使用：{tool.error}</p>}
            <details className="local-tool-details"><summary>用途、范围与规则/版本</summary>
              <ul>{describeLocalTool(entry.contract).map(rule => <li key={rule}>{rule}</li>)}</ul>
              <p>登记：<code>{entry.id}</code>；固定引擎 csv-rules-v1；每批 1～8 文件、每个 2 MiB、合计 12 MiB、20,000 记录、64 列、每字段 8192 字节、输出 4 MiB。</p>
              <p>本机资产目录：<code>{entry.root.path}</code>。每次预检/运行重核全部版本资产，缺失或更改不能沿用上次成功。</p>
            </details><div className="local-tool-library-actions"><button disabled={disabled || !!tool.error || tool.active === false} onClick={() => void library.selectTool(entry.id)}>使用此固定版本</button>
              {!tool.error && tool.active === true && <button disabled={disabled} aria-pressed={pinned}
                onClick={() => pin(entry, !pinned)}>{pinned ? '取消固定' : '固定到命令面板'}</button>}
              <button disabled={disabled || !!tool.error || tool.active === false} onClick={() => window.dispatchEvent(new CustomEvent('codeghost:local-tool-maintenance', { detail: { registrationId: entry.id } }))}>维护规则与版本</button>
              <button disabled={disabled || !!tool.error} onClick={() => window.dispatchEvent(new CustomEvent('codeghost:local-tool-transfer', { detail: { registrationId: entry.id } }))}>审阅导出开放资产</button>
              <button disabled={disabled} onClick={() => library.prepareCleanup({ scope: 'tool', key: entry.id, label: '工具登记「' + entry.contract.name + '」v' + entry.version })}>移除登记</button></div>
          </article>;
        })}</div>
        {state.view?.quarantined.map(item => <div className="local-tool-error" key={item.scope + item.key} role="alert">
          <p>损坏记录已隔离（{item.count} 条同内容项）：{item.error}</p><button disabled={disabled} onClick={() => library.prepareCleanup({ scope: item.scope, key: item.key, label: '损坏索引项 ' + item.key.slice(0, 12) + '（' + item.count + ' 条同内容项）' })}>审阅清理此损坏项</button>
        </div>)}
      </section>
      {selected && <section className="local-tool-section" aria-labelledby="local-tool-batch-title">
        <h2 id="local-tool-batch-title">本批 · {selected.contract.name} v{selected.version}</h2>
        <div className="local-tool-selections"><div className="local-tool-selection"><div><strong>本批新输入 CSV</strong>
          {state.selection.inputs.length ? state.selection.inputs.map((source, index) => <p key={source.identity}>{index + 1}. {source.name} · {source.bytes} 字节</p>) : <p>尚未选择，不复用上批输入授权。</p>}</div>
          <button disabled={disabled} onClick={() => void library.pick('inputs')}>选择新输入</button></div>
          <div className="local-tool-selection"><div><strong>本批新的空成果目录</strong><p>{state.selection.destination?.path || '只写新目录，不覆盖已有文件。'}</p></div>
            <button disabled={disabled} onClick={() => void library.pick('destination')}>选择空目录</button></div></div>
        <div className="local-tool-library-actions"><button disabled={disabled || !state.selection.inputs.length || !state.selection.destination} onClick={() => void library.preflight()}>预检本批输入</button></div>
        {prepared && <div aria-label="本批预检报告"><h3>预检：{prepared.passed ? '符合当前固定规则 · 尚未运行' : '已停止 · 不适用'}</h3>
          {prepared.error && <div className="local-tool-error" role="alert">{prepared.error}</div>}
          {prepared.checks.map((check, index) => <div key={index} className="local-tool-library-check"><strong>{check.name}</strong>
            <p>{check.error || (check.orderMatches ? '列名和顺序一致' : '列结构不一致')}</p>
            {!!check.missing.length && <p>缺少：{check.missing.join('、')}</p>}{!!check.unexpected.length && <p>多出：{check.unexpected.join('、')}</p>}
            {!check.orderMatches && <p>实际列（每列最多 120 字符）：{check.headers.join(' → ')}</p>}</div>)}
          {prepared.counts && <DailyCountsView counts={prepared.counts} />}
          {prepared.passed ? <><p>已预检 {prepared.outputBytes} 字节输出，{prepared.durationMs} ms；尚未写成果。输入或授权变化后必须重新预检。</p>
            <label className="local-tool-check"><input type="checkbox" disabled={disabled} checked={confirmedBatch === prepared}
              onChange={event => setConfirmedBatch(event.target.checked ? prepared : null)} />确认当前固定版本、输入顺序与新目录，使用本地规则运行本批，不调用模型。</label>
            <button className="local-tool-primary" disabled={disabled || confirmedBatch !== prepared} onClick={() => void library.run(confirmedBatch === prepared)}>确认运行本批</button></>
            : <p>可重新选择修正后的输入。需要改变规则时，<button disabled={disabled} onClick={make}>显式进入制作新版本需求</button>；不会自动传文件或请求模型。已有版本的受保护维护由任务 W 交付，不在此覆盖旧规则。</p>}
        </div>}
      </section>}
      {state.result && <LocalToolLibraryResult view={state.result} />}
      <section className="local-tool-section" aria-label="运行历史"><h2>运行历史 {state.view?.runs.length ?? 0}/{state.view?.maxRuns ?? 200}</h2>
        <p className="local-tool-hint">重启后保留全部记录；历史成功先显示“待复核”，不以旧状态保证文件仍在。达到上限先确认清理，不自动淘汰。</p>
        <div className="local-tool-library-history">{state.view?.runs.toReversed().map(run => <article key={run.record.id}>
          <h3>{run.record.toolName} · v{run.record.version}</h3>
          <p><span className={'local-tool-status ' + (dailyRunIsSuccess(run) ? 'passed' : 'pending')}>{dailyRunLabel(run)}</span> · {new Date(run.record.startedAt).toLocaleString()} · {run.record.durationMs} ms</p>
          {run.record.error && <p className="local-tool-error">{run.record.error}</p>}
          <p className="local-tool-hint">模型请求 0 · {run.record.counts ? '处理 ' + run.record.counts.processed + ' / 异常 ' + run.record.counts.rejected : '未得到可用条数'} · {run.record.id}</p>
          <div className="local-tool-library-actions"><button disabled={disabled || run.record.status === 'running'} onClick={() => void library.inspect(run.record.id)}>查看并复核本次成果</button>
            <button disabled={disabled || run.record.status === 'running'} onClick={() => library.prepareCleanup({ scope: 'run', key: run.record.id, label: '运行记录 ' + run.record.id })}>清理此记录</button></div>
        </article>)}</div>
      </section>
      {state.cleanup && <section className="local-tool-section local-tool-library-cleanup" aria-label="清理范围确认"><h2>仅清理索引，不删除文件</h2>
        <p>准确对象：{state.cleanup.label}</p><p>不会删除原 CSV、首版本资产、其他好版本或任何另存成果；移除工具登记也不自动清掉其运行记录。</p>
        <label className="local-tool-check"><input type="checkbox" disabled={disabled} checked={cleanupConfirmation === state.cleanup}
          onChange={event => setCleanupConfirmation(event.target.checked ? state.cleanup : undefined)} />确认仅清理此对象，刷新或对象变化后需要重新确认。</label>
        <div className="local-tool-library-actions"><button disabled={disabled || cleanupConfirmation !== state.cleanup} onClick={() => void library.cleanup(cleanupConfirmation === state.cleanup)}>确认清理此对象</button>
          <button disabled={disabled} onClick={() => library.dismissCleanup()}>保留不清理</button></div>
      </section>}
    </div><footer className="local-tool-footer"><div role={state.error ? 'alert' : 'status'}>{state.busy ? BUSY[state.busy] : state.error || state.notice || '本地工具 · 纯规则日常运行 · 原文件只读'}
      {state.busy && state.error && <p role="alert">{state.error}</p>}</div>
      {disabled ? <button onClick={() => void library.cancel()}>请求停止</button> : <button onClick={close}>返回对话</button>}
    </footer>
  </section></div>{measurementsOpen && <LocalToolMeasurements onClose={() => setMeasurementsOpen(false)} />}</>;
}
