import { CopyCheck, FileClock, FolderClock, GitBranch } from 'lucide-react';
import { SettingLabel } from './SettingLabel';
import { Switch } from './ui/Switch';
import { useSyncExternalStore } from 'react';
import { SettingTip, Tooltip } from './Tooltip';
import { HelpDetails } from './HelpDetails';
import { toolCacheRuns, cacheRunSummary } from '../api/toolCacheRuns';
export { cacheRunSummary } from '../api/toolCacheRuns';
import { sessionFileCache } from '../api/sessionFileCache';

const number = (value: number) => value.toLocaleString('zh-CN');

export function FileReadCacheSettings({ enabled, onChange, directoryEnabled = false, onDirectoryChange, freshEnabled = true, onFreshChange, executionEnabled = false, onExecutionChange }: {
  enabled: boolean; onChange: (enabled: boolean) => void; freshEnabled?: boolean; onFreshChange?: (enabled: boolean) => void;
  directoryEnabled?: boolean; onDirectoryChange?: (enabled: boolean) => void;
  executionEnabled?: boolean; onExecutionChange?: (enabled: boolean) => void;
}) {
  const snapshot = useSyncExternalStore(toolCacheRuns.subscribe, toolCacheRuns.getSnapshot, toolCacheRuns.getSnapshot);
  const idle = useSyncExternalStore(sessionFileCache.subscribe, sessionFileCache.getSnapshot, sessionFileCache.getSnapshot);
  const total = cacheRunSummary(snapshot);
  const latest = snapshot.runs.slice(-8).reverse();
  return <section className="file-cache-settings" aria-label="文件读取缓存设置">
    <div className="set-row">
      <div className="grow"><SettingTip label="文件读取缓存" description={"从下一次工具运行生效；当前运行保持启动时的设置。关闭后不进行缓存指纹探测，不复用或省略重复文件正文。"}><SettingLabel icon={FileClock}>文件读取缓存</SettingLabel></SettingTip></div>
      <Tooltip label="文件读取缓存" description="从下一次工具运行生效；关闭后正常读取文件并回灌全文，不进行缓存指纹探测。" placement="left">
        <Switch aria-label="文件读取缓存" checked={enabled}
           onCheckedChange={() => onChange(!enabled)} />
      </Tooltip>
    </div>
    {onDirectoryChange && <div className="set-row">
      <div className="grow"><SettingTip label="目录执行缓存" description={"默认关闭，真实Token和延迟收益待验收。Windows可靠目录变化租约有效时，第二次不再枚举目录；不支持或租约失效时，探针仍枚举目录并核对完整条目元数据。每次核对授权和目录身份，不校验文件正文。下一次工具运行生效。"}><SettingLabel icon={FolderClock}>目录执行缓存</SettingLabel></SettingTip></div>
      <Tooltip label="目录执行缓存" description="独立于文件缓存与只读重复回灌。关闭后不执行目录探针，恢复实时list_dir查询；探针不可用、含链接或超过4096条时也实时查询，不用TTL代替新鲜度。" placement="left">
        <Switch aria-label="目录执行缓存" checked={directoryEnabled}
           onCheckedChange={() => onDirectoryChange(!directoryEnabled)} />
      </Tooltip>
    </div>}
    {onExecutionChange && <div className="set-row">
      <div className="grow"><SettingTip label="Git与索引执行缓存" description={"默认关闭，真实成本收益待验收。可靠变化租约可用时，同会话跨轮复用只读工具结果；每次核对授权并更新结构化索引元数据。外部变化、写入、取消、超限或租约不可用时重新查询，旧观察不冒充当前扫描。"}><SettingLabel icon={GitBranch}>Git与索引执行缓存</SettingLabel></SettingTip></div>
      <Tooltip label="Git与索引执行缓存" description="包含有界增量观察记忆，每次请求前重新验证身份；不是编辑授权，不替代当前文件复验。项目过大、外置依赖、不支持可靠租约或精确LSP查询时不复用。关闭后清空待复用结果。" placement="left">
        <Switch aria-label="Git与索引执行缓存" checked={executionEnabled}
           onCheckedChange={() => onExecutionChange(!executionEnabled)} />
      </Tooltip>
    </div>}
    {onFreshChange && <div className="set-row">
      <div className="grow"><SettingTip label="只读重复回灌" description={"Git与索引执行缓存关闭或身份不可用时，Git和索引工具每次都真实查询。目录执行缓存关闭或探针不可用时，目录也实时查询。相同正文可复用；结构化索引的最新元数据每次完整回灌，精度和省略说明保留。下一次工具运行生效。"}><SettingLabel icon={CopyCheck}>只读重复回灌</SettingLabel></SettingTip></div>
      <Tooltip label="只读重复回灌" description="保持实时Git、符号/代码/词法引用检索、项目概览和调用图查询；目录执行缓存关闭或探针不可用时也实时查询。只有正文相同时引用，索引元数据每次完整发送；精确位置LSP查询不复用；关闭不影响独立目录缓存。" placement="left">
        <Switch aria-label="只读重复回灌" checked={freshEnabled}
           onCheckedChange={() => onFreshChange(!freshEnabled)} />
      </Tooltip>
    </div>}
    <div className="settings-compact-metrics" role="status" aria-label="缓存运行统计"><span><b>{number(total.runs)}</b>工具运行</span><span><b>{number(total.hits)}</b>缓存命中</span><span><b>{number(total.references)}</b>回灌引用</span><span><b>{number(idle.entries)}</b>待复用项</span></div>
    <HelpDetails label="缓存统计与适用边界"><div className="hint">
      <p>当前进程最近 {number(total.runs)} 次工具运行，进行中 {number(total.active)} 次。规划、执行和子任务分别计数。每轮结束释放引用记录；同会话文件和目录结果可暂存至后续请求，重启后清空。</p>
      {snapshot.omittedRuns > 0 && <p>较早 {number(snapshot.omittedRuns)} 次运行已移出统计，以下合计只包含保留的最近 32 次。</p>}
      <p>文件/目录执行缓存：命中 {number(total.hits)} · 未命中 {number(total.misses)} · 失效条目 {number(total.invalidations)} · 重复回灌引用 {number(total.references)}</p>
      <p>目录探针不可用转实时查询 {number(total.directoryFallbacks)} 次；不会用旧缓存填补授权失败、链接或超限观察。</p>
      <p>实时只读查询 {number(total.freshChecks)} · 正文相同 {number(total.freshMatches)}（仍执行查询，索引元数据可能变化；未计入文件缓存命中）</p>
      <p>Git/索引避免执行 {number(snapshot.runs.reduce((sum, run) => sum + (run.stats.executionHits ?? 0), 0))} 次；身份不可用回退 {number(snapshot.runs.reduce((sum, run) => sum + (run.stats.executionFallbacks ?? 0), 0))} 次；身份探针 {number(snapshot.runs.reduce((sum, run) => sum + (run.stats.identityProbes ?? 0), 0))} 次，其中发生重建或依赖复核的探针 {number(snapshot.runs.reduce((sum, run) => sum + (run.stats.identityEnumerations ?? 0), 0))} 次。此为探针级计数，不是完整遍历次数。命中不代表Token、费用或延迟收益。</p>
      <p>上述Git/索引探针包含增量记忆复验，已记录依赖命令 {number(snapshot.runs.reduce((sum, run) => sum + (run.stats.dependencyCommands ?? 0), 0))} 次；开销未知的探针 {number(snapshot.runs.reduce((sum, run) => sum + (run.stats.unmeasuredIdentityProbes ?? 0), 0))} 次，不能视为零开销。文件/目录探针和网络请求需另核原始宿主记录。</p>
      <p>运行中缓存 {number(total.entries)} 项 / {number(total.bytes)} 字节 · 重复回灌避免 {number(total.avoidedChars)} 个 UTF-16 字符</p>
      <p>待复用文件/目录 {number(idle.entries)} 项 / {number(idle.bytes)} 字节，来自 {number(idle.sessions)} 个会话；共用总上限4 MiB、128项、8个会话，仅5分钟内可复用，过期在下次运行清除；文件命中核对授权与内容，目录命中核对授权及条目元数据。关闭缓存、删除或归档会话时清除。</p>
      <p>字符统计不是 Token、费用或延迟节省。文件指纹仍读取文件；可靠目录租约有效时不枚举，回退时目录探针仍枚举条目并读元数据。未命中也可能是指纹不可用而正常读取，关闭的运行不计命中或未命中。</p>
    </div></HelpDetails>
    {latest.length > 0 && <details><summary>最近工具运行明细（最多 8 次）</summary><ul>{latest.map(run => <li key={run.id}>
      运行 {run.id} · {run.enabled ? '缓存开启' : '缓存关闭'} · {run.ended ? '已结束' : '进行中'} · 目录缓存{run.directoryEnabled ? '开启' : '关闭'}：命中 {number(run.stats.hits)}，未命中 {number(run.stats.misses)}，引用 {number(run.stats.references)}；只读回灌{run.freshEnabled ? '开启' : '关闭'}，实时查询 {number(run.stats.freshChecks)}，正文相同 {number(run.stats.freshMatches)}
    </li>)}</ul></details>}
    <HelpDetails label="统计范围与隐私"><p className="desc">统计仅保存计数和开启状态于内存，不记录文件路径、正文、会话或凭据。桌面窗口和独立 CLI 进程各自统计；文件缓存只覆盖成功 read_file，目录缓存覆盖有可靠探针的 list_dir；重复回灌覆盖 git_status、git_diff、git_list_files、git_list_branches、list_dir、search_symbols、search_code、project_overview、call_hierarchy，以及无精确位置参数的 find_references 词法结果；LSP语义查询不复用。保留精度/置信度/省略说明，不验证文件正文或独立语义正确性。</p></HelpDetails>
  </section>;
}
