import { Select } from './ui/Select';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createLocalToolMaker, type LocalToolMaker as Maker } from '../api/localToolMaker';
import type { CsvDelimiter, LocalToolRole } from '../api/localToolTypes';
import { useAppState } from '../store/store';
import { useDialogFocus } from './useDialogFocus';
import { I } from './Icons';
import { LocalToolRules } from './LocalToolRules';
import { ColumnRecipe } from './ColumnRecipe';
import { LocalToolReport } from './LocalToolReport';
import '../styles/local-tools.css';

const ROLES: Array<{ role: LocalToolRole; label: string; hint: string }> = [
  { role: 'inputs', label: '制作输入 CSV', hint: '显式选择 1～8 份；按下方显示顺序追加，不扫描目录。' },
  { role: 'expected', label: '制作期望 CSV', hint: '你已核对的完整预期，独立文件；平台绝不替你改答案。' },
  { role: 'holdout', label: '独立保留输入 CSV', hint: '未参与制作的新样本；与制作样本内容不同，只留本地。' },
  { role: 'holdoutExpected', label: '保留样本期望 CSV', hint: '你独立准备并确认的完整预期；不会默认发送给模型。' },
  { role: 'destination', label: '新成果目录', hint: '先在文件窗口新建空目录，再选择它；全部成果只新增，不覆盖。' },
];
const BUSY = { opening: '准备制作窗口', selecting: '等待文件选择', previewing: '读取本地预览',
  proposing: '模型提出规则草稿（可能计费）', freezing: '冻结并校验身份', running: '受限规则试运行', activating: '独立重验并保存首版本' };

export function LocalToolMaker({ onClose, maker: supplied }: { onClose: () => void; maker?: Maker }) {
  const app = useAppState(['model', 'providerId']);
  const [maker] = useState(() => supplied ?? createLocalToolMaker());
  const state = useSyncExternalStore(maker.subscribe, maker.getSnapshot);
  const [confirmation, setConfirmation] = useState<{
    contract: typeof state.contract; selection: typeof state.selection; notes: string;
  } | null>(null);
  const [authorizedRequest, setAuthorizedRequest] = useState<typeof state.request>();
  const [confirmedTrial, setConfirmedTrial] = useState<typeof state.trial>();
  const confirmed = confirmation?.contract === state.contract && confirmation?.selection === state.selection
    && confirmation?.notes === state.notes;
  const authorized = !!state.request && authorizedRequest === state.request;
  const activationConfirmed = !!state.trial && confirmedTrial === state.trial;
  const lifecycle = useRef(0);
  const close = () => { if (!state.busy) onClose(); };
  const ref = useDialogFocus<HTMLElement>(true, close);
  useEffect(() => {
    lifecycle.current += 1;
    void maker.start();
    return () => {
      const cleanup = ++lifecycle.current;
      queueMicrotask(() => {
        if (lifecycle.current === cleanup) {
          void maker.dispose().catch(() => console.warn('本地工具制作会话释放失败，请重启应用后重试。'));
        }
      });
    };
  }, [maker]);
  const disabled = !!state.busy || !!state.activation;
  return <div className="modal-mask local-tool-mask">
    <section ref={ref} className="local-tool-maker" role="dialog" aria-modal="true" aria-labelledby="local-tool-title" tabIndex={-1}>
      <header className="local-tool-header"><div><p className="local-tool-eyebrow">本地小工具 · 首版本制作</p>
        <h1 id="local-tool-title" data-dialog-initial tabIndex={-1}>用样本，把规则做成工具</h1><p>AI 可选参与制作，已确认规则在本地执行。先小样本，再独立验证。</p></div>
        <button type="button" className="icon-btn" aria-label="关闭工具制作" disabled={!!state.busy} onClick={close}><I name="i-x" size={18} /></button>
      </header>
      <div className="local-tool-body">
        <section className="local-tool-section" aria-labelledby="local-tool-samples-title">
          <h2 id="local-tool-samples-title">1 · 选择授权样本与去向</h2>
          <p className="local-tool-hint">仅 UTF-8 CSV，支持 BOM、引号和引号内换行。不会读取模型配置、个人目录或未选择的文件。</p>
          <label className="local-tool-inline-label">CSV 分隔符<Select value={state.contract.delimiter} disabled={disabled}
            onChange={event => maker.setContract({ ...state.contract, delimiter: event.target.value as CsvDelimiter })}>
            <option value="comma">逗号 ,</option><option value="semicolon">分号 ;</option><option value="tab">制表符 Tab</option>
          </Select></label>
          <div className="local-tool-selections">{ROLES.map(item => {
            const sources = item.role === 'destination' ? [] : state.selection.samples[item.role] ?? [];
            return <div key={item.role} className="local-tool-selection"><div><strong>{item.label}</strong><p>{item.hint}</p>
              {sources.map((source, index) => <details key={source.identity}><summary>{index + 1}. {source.name} · {source.bytes} 字节</summary>
                <p className="local-tool-path">{source.path}</p><p className="local-tool-path">SHA-256：{source.sha256}</p>
              </details>)}
              {item.role === 'destination' && <p className="local-tool-path">{state.selection.destination?.path || '尚未选择'}</p>}
            </div><button type="button" disabled={disabled || !state.sessionId} onClick={() => { void maker.select(item.role); }}>选择</button></div>;
          })}</div>
          <div className="local-tool-actions"><button type="button" disabled={disabled || !state.sessionId}
            onClick={() => { void maker.preview(); }}>本地预览制作样本</button>
            <button type="button" disabled={disabled || !state.preview} onClick={() => maker.usePreviewHeaders()}>采用输入列名</button></div>
          {state.preview && <details className="local-tool-details"><summary>制作样本预览（本地读取，尚未发送）</summary>
            <p>{state.preview.notice}</p><pre>{JSON.stringify(state.preview, null, 2)}</pre></details>}
        </section>

        <section className="local-tool-section" aria-labelledby="local-tool-rules-title"><h2 id="local-tool-rules-title">2 · 编辑和审阅规则</h2>
          <ColumnRecipe contract={state.contract} disabled={disabled} onChange={maker.setContract} />
          <LocalToolRules contract={state.contract} disabled={disabled} onChange={maker.setContract} />
          <details className="local-tool-details"><summary>让当前模型提出规则建议（可选，需单独授权）</summary>
            <p>手工制作无需配置模型。模型只返回未确认草稿，没有命令、文件写入、安装或执行权限。</p>
            <label>补充白话规则<textarea rows={3} maxLength={4000} value={state.notes} disabled={disabled}
              placeholder="例如：按顺序追加；SKU 保留前导零；数量必填且为非负整数；sku + warehouse 不得重复。"
              onChange={event => maker.setNotes(event.target.value)} /></label>
            <p>目标：{app.providerId} / {app.model || '尚未选择模型'}；当前费用预算与用量台账继续生效。</p>
            <button type="button" disabled={disabled || !state.preview} onClick={() => maker.prepareProposal({ providerId: app.providerId, model: app.model })}>预览实际模型请求</button>
            {state.request && <><pre aria-label="实际将发送的模型请求">{JSON.stringify(state.request, null, 2)}</pre>
              <label className="local-tool-check"><input type="checkbox" checked={authorized} disabled={disabled}
                onChange={event => setAuthorizedRequest(event.target.checked ? state.request : undefined)} />我已确认以上全部请求内容、目标模型及潜在费用，同意发送（保留样本不发送）。</label>
              <button type="button" disabled={disabled || !authorized} onClick={() => { void maker.propose(authorized); }}>授权发送并生成草稿</button></>}
          </details>
        </section>

        <section className="local-tool-section" aria-labelledby="local-tool-confirm-title"><h2 id="local-tool-confirm-title">3 · 冻结合同并试运行</h2>
          <p>请用你自己的编辑器核对两份完整期望。平台按全量单元格比对，不通过修改预期刷绿。样本不能仅凭模型自行断言正确。</p>
          <details className="local-tool-details"><summary>固定执行边界和资源上限</summary>
            <ul><li>每组输入最多 8 个文件；每个源文件最多 2 MiB；全部选择合计最多 12 MiB。</li>
              <li>每组最多 20,000 行、64 列；每字段最多 8,192 UTF-8 字节；每份输出最多 4 MiB。</li>
              <li>每次冻结/执行检查 10 秒期限（不含文件选择等待）；这是协作式检查，不是硬实时中断。最多 5 次试运行；超限失败，不截断冒充完成。</li>
              <li>仅本机固定磁盘；拒绝链接、重解析点、多硬链接、UNC/映射网络盘和歧义路径；读源文件期间不允许并发写入或替换。</li>
              <li>固定算子解释器不是操作系统沙箱；没有网络、任意 JS、命令、动态表达式、npm 安装或后台模型修复。</li>
            </ul>
          </details>
          <label className="local-tool-check"><input type="checkbox" checked={confirmed} disabled={disabled}
            onChange={event => setConfirmation(event.target.checked ? {
              contract: state.contract, selection: state.selection, notes: state.notes,
            } : null)} />我确认当前规则、两份完整预期及样本来源；同意试运行写新成果，并在激活时将所选样本和预期副本保存到本次授权目录。</label>
          <div className="local-tool-actions"><button type="button" disabled={disabled || !confirmed} onClick={() => { void maker.freeze(confirmed); }}>确认并冻结合同</button>
            <button type="button" className="local-tool-primary" disabled={disabled || !state.frozen} onClick={() => { void maker.trial(); }}>本地试运行与独立校验</button></div>
          {state.frozen && <details className="local-tool-details"><summary>已冻结合同 · {state.frozen.candidateId.slice(0, 16)}</summary>
            <pre>{JSON.stringify(state.frozen, null, 2)}</pre></details>}
        </section>

        <LocalToolReport state={state} />
        {state.trial?.passed && !state.activation && <section className="local-tool-section">
          <h2>4 · 确认当前首版本</h2><label className="local-tool-check"><input type="checkbox" checked={activationConfirmed} disabled={disabled}
            onChange={event => setConfirmedTrial(event.target.checked ? state.trial : undefined)} />我审阅了当前候选的两组全量对照、异常条数、输出与未覆盖范围，确认激活 v1。应用会再次独立执行和核对身份。</label>
          <button type="button" className="local-tool-primary" disabled={disabled || !activationConfirmed}
            onClick={() => { void maker.activate(activationConfirmed); }}>确认激活并保存首版本</button>
        </section>}
      </div>
      <footer className="local-tool-footer"><div aria-live="polite">
        {state.busy && <p role="status">{BUSY[state.busy]}…</p>}
        {state.error && <p className="local-tool-error" role="alert">{state.error}</p>}
        {state.notice && <p>{state.notice}</p>}
        {!state.busy && !state.error && !state.notice && <p>原文件只读 · 未发送样本 · 未确认不激活</p>}
      </div>{state.busy && state.busy !== 'opening' && <button type="button" onClick={() => { void maker.cancel(); }}>请求取消</button>}
        <button type="button" disabled={!!state.busy} onClick={close}>返回对话</button></footer>
    </section>
  </div>;
}
