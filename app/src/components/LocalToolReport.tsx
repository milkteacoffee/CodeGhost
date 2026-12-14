import type { LocalToolMakerState } from '../api/localToolMaker';
import type { LocalToolVerification } from '../api/localToolTypes';
import { TaskArtifacts } from './TaskArtifacts';

function Verification({ title, result }: { title: string; result: LocalToolVerification }) {
  const counts = result.counts;
  return <section className="local-tool-verification">
    <h3>{title} <span className={'local-tool-status ' + (result.passed ? 'passed' : 'failed')}>{result.passed ? '符合当前预期' : '未通过'}</span></h3>
    <dl className="local-tool-counts">
      <div><dt>处理</dt><dd>{counts.processed}</dd></div><div><dt>有效保留</dt><dd>{counts.accepted}</dd></div>
      <div><dt>异常</dt><dd>{counts.rejected}</dd></div><div><dt>显式过滤</dt><dd>{counts.skipped}</dd></div>
      <div><dt>差异单元格</dt><dd>{result.differenceCount}</dd></div>
    </dl>
    {counts.rejected > 0 && <p>整批失败：有效记录也不作为可用结果发布。</p>}
    {counts.issuesTotal > 0 && <><p>异常 {counts.issuesTotal} 项，展示前 {counts.issues.length} 项：</p>
      <ul>{counts.issues.map((issue, index) => <li key={index}>文件 {issue.file} · 记录 {issue.row} · {issue.rule}：{issue.message}</li>)}</ul></>}
    {result.differences.length > 0 && <><p>对照按解析后的完整列、记录顺序和原样单元值比较；以下为前 20 项、每值最多 120 字符。</p>
      <div className="local-tool-table"><table><thead><tr><th>位置</th><th>冻结期望</th><th>实际输出</th></tr></thead>
        <tbody>{result.differences.map((difference, index) => <tr key={index}><td>记录 {difference.row} / 列 {difference.column}</td>
          <td>{difference.expected === null ? '（缺失）' : JSON.stringify(difference.expected)}</td>
          <td>{difference.actual === null ? '（缺失）' : JSON.stringify(difference.actual)}</td></tr>)}</tbody></table></div></>}
    <details className="local-tool-details"><summary>规则对应与未覆盖范围</summary>
      <ul>{Object.entries(counts.rules).map(([rule, count]) => <li key={rule}>{rule}：检查/命中 {count} 次</li>)}</ul>
      <ul>{result.uncovered.map(item => <li key={item}>{item}</li>)}</ul>
      <p>规则计数不是覆盖率。有限业务样本不证明所有场景正确，不能替代人工边界验收。</p>
    </details>
  </section>;
}

export function LocalToolReport({ state }: { state: LocalToolMakerState }) {
  const { trial, activation } = state;
  if (!trial && !activation) return null;
  const artifacts = activation?.artifacts ?? trial?.artifacts ?? [];
  return <section className="local-tool-section" aria-labelledby="local-tool-report-title">
    <h2 id="local-tool-report-title">{activation ? '首版本已保存' : '试运行与独立校验'}</h2>
    {trial && <><Verification title="制作样本" result={trial.training} /><Verification title="独立保留样本（仅本地）" result={trial.holdout} />
      <details className="local-tool-details"><summary>当前验证身份</summary>
        <p>合同/候选 SHA-256：<code>{trial.candidateId}</code></p><p>验证 SHA-256：<code>{trial.verificationId}</code></p>
      </details></>}
    {activation && <div className="local-tool-success" role="status"><strong>v{activation.version} 已激活到本次授权目录。</strong>
      <p>入口清单：<code>{activation.manifestPath}</code></p><p>合同、样本副本、完整期望、输出及校验记录均已保存。此状态不是已通过真人或跨机验收。</p>
      <button onClick={() => window.dispatchEvent(new Event('codeghost:local-tool-library'))}>前往工具库登记并日常使用</button></div>}
    <h3>可定位的本地成果</h3>
    <p className="local-tool-hint">试运行 CSV 只是候选结果，未激活不代表正式可用。打开 CSV 会交给系统默认应用；公式风险值已按合同拒绝。</p>
    <TaskArtifacts workspacePath={state.selection.destination?.path} artifacts={artifacts.map(item => ({
      id: item.path, path: item.path, title: item.path.split(/[\\/]/).at(-1) || item.path,
      kind: 'change', status: 'ok', detail: item.bytes + ' 字节 · SHA-256 ' + item.sha256,
    }))} />
  </section>;
}
