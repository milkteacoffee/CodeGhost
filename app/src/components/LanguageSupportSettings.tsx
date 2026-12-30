import { useEffect, useRef, useState } from 'react';
import type { IndexStatus } from '../api/indexer';
import { indexBelongsToWorkspace, loadProjectLanguageReport, projectLanguageSummary, type ProjectLanguageReport } from '../api/languageSupport';
import { discoverProjectCheckReport, type ProjectCheckReport } from '../api/verification';
import { Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';
import { SettingsDisclosure } from './SettingsDisclosure';
import { LocalComponentReport, useLocalComponents } from './LocalComponentSettings';
import { automaticLanguageServers } from '../api/localComponentConfiguration';
import './language-support-settings.css';

export function ProjectChecks({ report, error }: { report: ProjectCheckReport | null; error?: string }) {
  if (error) return <p role="alert">验证命令发现失败：{error}</p>;
  if (!report) return <p>正在读取项目清单与本机验证能力…</p>;
  return <div className="language-project-checks">
    {report.checks.length ? <ul>{report.checks.map((check, position) => <li key={position}><strong>{check.label}</strong> <code>{[check.cmd, ...check.args].map(argument => JSON.stringify(argument)).join(' ')}</code><small>来源：{check.source}</small></li>)}</ul>
      : <p>没有发现当前可执行的验证命令；不代表项目已验证通过。</p>}
    {report.unavailable.length > 0 && <ul>{report.unavailable.map((entry, position) => <li key={position} className="language-support-warning">{entry.check.label} 不可用：{entry.reason}（需要 {entry.requirement}）</li>)}</ul>}
    <p className="sub">仅识别清单和已安装能力，不执行项目测试、不安装工具链。命令来自项目文件，执行仍需原有权限确认。</p>
  </div>;
}

export function LanguageSupportReport({ report }: { report: ProjectLanguageReport }) {
  const index = indexBelongsToWorkspace(report.index, report.workspacePath) ? report.index : null;
  return <div className="language-support-report">
    <p>{projectLanguageSummary(index, report.workspacePath)}</p>
    {report.indexError && <p role="alert">索引统计失败：{report.indexError}</p>}
    {index?.languages && <><div className="language-support-scroll"><table><caption>当前项目的实际索引统计</caption><thead><tr><th>语言</th><th>支持级别</th><th>文件</th><th>符号</th><th>范围限制</th></tr></thead>
      <tbody>{index.languages.map(entry => <tr key={entry.language} data-support={entry.support}><th scope="row">{entry.language}</th><td>{entry.support === 'exact' ? '精确语法' : entry.support === 'heuristic' ? '启发式 · 需核对' : '仅全文检索'}</td><td>{entry.files}</td><td>{entry.symbols}</td><td>{entry.support === 'exact' && entry.heuristic_files > 0 && <span className="language-support-warning">{entry.heuristic_files} 个文件含启发式降级；</span>}{entry.limited_files > 0 && <span>Vue 仅解析 script，template/style 不提取符号；</span>}{entry.support !== 'exact' && <span>不提供精确语义，重构前核对清单</span>}</td></tr>)}</tbody></table></div>
      <p>索引 {index.files} 个文件、{index.symbols} 个符号；跳过 {index.skipped_files ?? '数量未知'} 项。忽略规则排除的文件不计入枚举，不代表项目里不存在。</p>
      {index.warnings?.length ? <SettingsDisclosure label={<>查看索引限制（{index.warnings.length} 项）</>}><ul>{index.warnings.map((warning, position) => <li key={position}>{warning}</li>)}</ul></SettingsDisclosure> : null}</>}
    {index?.languages?.some(entry => entry.support !== 'text' && (entry.warning_files ?? 0) > 0) && <p className="language-support-warning">带解析限制的代码文件按语言计数：{index.languages.filter(entry => entry.support !== 'text' && (entry.warning_files ?? 0) > 0).map(entry => `${entry.language} ${entry.warning_files}`).join('、')}。零符号不代表没有代码。</p>}
    <ProjectChecks report={report.checks} error={report.checksError} />
  </div>;
}

export function LanguageSupportSettings({ workspacePath }: { workspacePath: string }) {
  const [report, setReport] = useState<ProjectLanguageReport | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => { generation.current++; setReport(null); setBusy(false); return () => { generation.current++; }; }, [workspacePath]);
  const refresh = async () => {
    const token = ++generation.current;
    setBusy(true);
    try {
      const next = await loadProjectLanguageReport(workspacePath);
      if (generation.current === token) setReport(next);
    } catch (error) {
      if (generation.current === token) setReport({ workspacePath, index: null, checks: null, indexError: String(error) });
    } finally { if (generation.current === token) setBusy(false); }
  };
  return <section className="settings-group" aria-label="语言支持与项目识别">
    <div className="settings-section-head"><h3>当前项目</h3><Tooltip label="刷新语言与验证命令" description={!workspacePath ? '请先选择项目文件夹。' : busy ? '正在识别，请稍候；不会执行项目测试。' : '识别项目语言和验证命令，不执行测试或安装工具链。'}><button type="button" className="btn primary" aria-label="刷新语言与验证命令" disabled={!workspacePath || busy} onClick={() => void refresh()}>{busy ? '正在识别…' : '识别项目'}</button></Tooltip></div>
    <p className="sub">{workspacePath ? report?.workspacePath === workspacePath ? projectLanguageSummary(report.index, workspacePath) : '可识别项目语言、索引与验证命令' : '选择项目文件夹后可识别'}</p>
    {report?.workspacePath === workspacePath && <>
      {report.indexError && <p role="alert">索引统计失败：{report.indexError}</p>}
      {report.checksError && <p role="alert">验证命令发现失败：{report.checksError}</p>}
      <SettingsDisclosure label="项目语言与验证命令" summary={(report.checks?.checks.length ?? 0) + ' 项验证命令'}><LanguageSupportReport report={report} /></SettingsDisclosure>
    </>}
    <HelpDetails label="语言与检索范围"><p>文件读写和命令执行不限定语言；精确语法不等于语义理解，跨语言引用不追踪。</p><p>内置精确语法：TypeScript / JavaScript / Rust / Python / Go / Java / C# / C / C++ / Vue 的 script。其他代码使用启发式匹配；文档和配置主要支持全文检索。</p></HelpDetails>
  </section>;
}

export function ProjectLanguageStatus({ workspacePath, index, defaultOpen = false }: { defaultOpen?: boolean; workspacePath: string; index: IndexStatus | null }) {
  const components = useLocalComponents(workspacePath);
  const [state, setState] = useState<{ workspacePath: string; report: ProjectCheckReport | null; error?: string } | null>(null);
  useEffect(() => {
    if (!workspacePath) return;
    let active = true;
    void discoverProjectCheckReport([], workspacePath).then(report => { if (active) setState({ workspacePath, report }); },
      error => { if (active) setState({ workspacePath, report: null, error: String(error) }); });
    return () => { active = false; };
  }, [workspacePath]);
  if (!workspacePath) return null;
  const current = state?.workspacePath === workspacePath ? state : null;
  const automatic = automaticLanguageServers(components.settings).length;
  return <SettingsDisclosure defaultOpen={defaultOpen} className="project-language-status" label={<>{projectLanguageSummary(index, workspacePath)} · {components.busy ? '组件识别中' : components.state?.status === 'error' ? '组件识别失败' : components.state?.status === 'disabled' ? '自动配置已关闭' : '自动配置 ' + automatic}</>}><div className="project-language-status-panel">
    <p>项目语言来自文件索引，不代表本机已安装相应运行环境。</p>
    <LocalComponentReport state={components.state} compact />
    <button type="button" className="btn" disabled={components.busy || components.settings.autoDetectLocalComponents === false} onClick={components.refresh}>重新识别本机组件</button>
    <h4>项目验证命令</h4><ProjectChecks report={current?.report ?? null} error={current?.error} />
  </div></SettingsDisclosure>;
}
