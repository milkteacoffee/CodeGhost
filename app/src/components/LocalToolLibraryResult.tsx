import { dailyRunIsSuccess, dailyRunLabel, type DailyCounts, type DailyRunView, type TreeSample } from '../api/localToolLibraryTypes';
import { TaskArtifacts } from './TaskArtifacts';

export function DailyCountsView({ counts }: { counts: DailyCounts }) {
  return <><dl className="local-tool-counts">
    <div><dt>处理</dt><dd>{counts.processed}</dd></div><div><dt>有效保留</dt><dd>{counts.accepted}</dd></div>
    <div><dt>异常记录</dt><dd>{counts.rejected}</dd></div><div><dt>显式过滤</dt><dd>{counts.skipped}</dd></div>
  </dl>{counts.issuesTotal > 0 && <div className="local-tool-error" role="alert">
    <p>整批停止；共 {counts.issuesTotal} 项异常，显示前 {counts.issues.length} 项，不代表其余不存在。</p>
    <ul>{counts.issues.map((issue, index) => <li key={index}>文件 {issue.file} · 记录 {issue.row} · {issue.rule}：{issue.message}</li>)}</ul>
  </div>}<details className="local-tool-details"><summary>查看规则检查次数</summary>
    <ul>{Object.entries(counts.rules).map(([rule, count]) => <li key={rule}>{rule}：{count}</li>)}</ul>
    <p>规则计数不是测试覆盖率；原样文本/数字只校验，不猜值或自动修正。</p>
  </details></>;
}
const mib = (value: number) => (value / 1024 / 1024).toFixed(1) + ' MiB';
function ResourceSample({ title, sample }: { title: string; sample: TreeSample | null }) {
  if (!sample) return <p>{title}：未观测</p>;
  return <p>{title}：进程树 {sample.measuredCount}/{sample.processCount} 个进程可测 · 工作集 {mib(sample.workingSetBytes)} ·
    私有提交 {mib(sample.privateBytes)} · {sample.complete ? '快照内全部可测' : '采样不完整，不能当全量资源'}。</p>;
}
export function LocalToolLibraryResult({ view }: { view: DailyRunView }) {
  const record = view.record;
  const success = dailyRunIsSuccess(view);
  return <section className="local-tool-section" aria-labelledby="local-tool-daily-result-title">
    <h2 id="local-tool-daily-result-title">本批结果 <span className={'local-tool-status ' + (success ? 'passed' : 'failed')}>{dailyRunLabel(view)}</span></h2>
    {(record.error || view.error) && <div role="alert" className="local-tool-error">{record.error}{view.error && <p>{view.error}</p>}</div>}
    <p>{record.toolName} · v{record.version} · 执行至提交前 {record.durationMs} ms · 模型请求 {record.cost.modelRequests} 次。</p>
    {record.counts && <DailyCountsView counts={record.counts} />}
    {success && <><h3>正式成果</h3><p className="local-tool-hint">新 CSV 与运行回执已经读回核对。历史记录重新打开时须再次复核；不代表后续文件永不变化。</p>
      <TaskArtifacts expandFiles workspacePath={record.destination.path} artifacts={record.artifacts.map(artifact => ({
        id: artifact.path, path: artifact.path, title: artifact.path.endsWith('.result.csv') ? '本批正式 CSV 结果' : '本批运行回执',
        kind: 'change', status: 'ok', detail: artifact.bytes + ' 字节 · SHA-256 ' + artifact.sha256,
      }))} /></>}
    <details className="local-tool-details"><summary>身份、授权、时间与资源观测</summary>
      <p>运行：<code>{record.id}</code>；引擎 {record.engine}；规则/候选 <code>{record.candidateId}</code></p>
      <p>起止：{new Date(record.startedAt).toLocaleString()} → {record.endedAt ? new Date(record.endedAt).toLocaleString() : '尚未结算'}</p>
      <p>授权成果目录：<code>{record.destination.path}</code></p>
      <ul>{record.inputs.map(source => <li key={source.identity}>{source.name} · {source.bytes} 字节 · <code>{source.sha256}</code></li>)}</ul>
      <ResourceSample title="运行前" sample={record.resourcesBefore} /><ResourceSample title="提交前/结束后" sample={record.resourcesAfter} />
      <p>Windows 原生进程树时点观测，非峰值；共享工作集可能重复计算。动态新生/退出进程、访问失败会影响完整性，不能用此证明固定内存占用或轻量领先。</p>
      <p>耗时记录原生执行至最终记录提交前的区间，含资产复核与文件写入，不含文件选择、预检、最终回执/索引提交和界面响应；完整用户耗时需人工另测。</p>
      <p>纯规则本次没有供应商请求、模型输入/输出 Token 均为 0；不是计算/存储/维护成本为零，也不是 OS 网络沙箱。制作/维护费用仍在已有用量台账。</p>
    </details>
  </section>;
}
