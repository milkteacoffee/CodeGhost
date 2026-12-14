import { useState } from 'react';
import type { McpServerConfig } from '../api/agentSettings';
import { codeModeTrustIdentity, trustedCodeModeTool } from '../api/mcpCodeMode';
import { parseShellRecoveryRules } from '../api/externalShellProof';

/** 只注册用户确认的精确调用，不在设置页运行命令或连接状态服务。 */
export function ShellRecoverySettings({ server, onChange }: { server: McpServerConfig; onChange: (patch: Partial<McpServerConfig>) => void }) {
  const [text, setText] = useState(() => JSON.stringify(server.shellRecovery || [], null, 2));
  const [notice, setNotice] = useState(''), [error, setError] = useState(false);
  return <details><summary>Shell 发布恢复 · 可选</summary>
    <label>项目、发布命令与状态工具<textarea aria-label="Shell 发布恢复适配器" rows={6} value={text}
      onChange={event => { setText(event.target.value); setNotice(''); }}
      placeholder={'[{"id":"publish","workspace":"D:/project","cmd":"node","args":["publish.mjs"],"cwd":".","statusTool":"deployment_status"}]'} /></label>
    <button type="button" className="btn" onClick={() => {
      try {
        const rules = parseShellRecoveryRules(JSON.parse(text));
        if (rules.some(rule => !trustedCodeModeTool(server, server.id + '/' + rule.statusTool))) {
          throw new Error('请先启用连接，并在可信只读名单中确认每个状态工具');
        }
        onChange({ shellRecovery: rules, shellRecoveryTrustDigest: rules.length ? codeModeTrustIdentity(server) : undefined });
        setError(false); setNotice('已保存；匹配的发布须逐次确认，尚未执行命令或核验服务');
      } catch (cause) { setError(true); setNotice(cause instanceof Error ? cause.message : 'Shell 恢复配置无效'); }
    }}>确认并保存 Shell 恢复</button>
    {notice && <p className="sub" role={error ? 'alert' : 'status'}>{notice}</p>}
    {!!server.shellRecovery?.length && server.shellRecoveryTrustDigest !== codeModeTrustIdentity(server)
      && <p className="sub">连接已变化，请重新确认适配器。历史发布保持待核对。</p>}
    <p className="sub">普通 Shell 在本机运行，无需云服务器。命令须读取宿主提供的 CODEGHOST_OPERATION_ID、CODEGHOST_ARGUMENTS_DIGEST 并关联真实发布。可信只读状态工具须核实目标状态，返回含 operation_id、arguments_digest、state: "completed" 的单段 JSON 文本。仅回显参数不构成外部证明。</p>
    <p className="sub">跨重启只查状态，不重放命令。外部发布完成不代替本地零退出码、验证或停止确认。这是应用级恢复与审批，不是系统沙箱。</p>
  </details>;
}
