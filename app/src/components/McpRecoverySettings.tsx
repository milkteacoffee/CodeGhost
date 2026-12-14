import { useState } from 'react';
import type { McpServerConfig } from '../api/agentSettings';
import { codeModeTrustIdentity } from '../api/mcpCodeMode';
import { parseMcpRecoveryRules } from '../api/externalOperationProof';

/** 恢复协议由用户注册，连接变化使信任失效；此编辑器不连接或执行服务。 */
export function McpRecoverySettings({ server, onChange }: { server: McpServerConfig; onChange: (patch: Partial<McpServerConfig>) => void }) {
  const [text, setText] = useState(() => JSON.stringify(server.operationRecovery || [], null, 2));
  const [notice, setNotice] = useState(''), [error, setError] = useState(false);
  return <details><summary>外部操作恢复适配器 · 可选</summary>
    <label>操作与状态工具映射<textarea aria-label="外部操作恢复适配器" rows={5} value={text} onChange={event => { setText(event.target.value); setNotice(''); }}
      placeholder={'[{"id":"deploy","writeTool":"deploy","statusTool":"deployment_status"}]'} /></label>
    <button type="button" className="btn" onClick={() => {
      try {
        const rules = parseMcpRecoveryRules(JSON.parse(text));
        const digest = codeModeTrustIdentity(server);
        if (rules.some(rule => server.codeModeTrustDigest !== digest || !server.codeModeReadOnlyTools?.includes(rule.statusTool)
          || server.codeModeReadOnlyTools?.includes(rule.writeTool))) throw new Error('请先在可信只读名单中确认每个状态工具；写工具不能加入只读名单');
        onChange({ operationRecovery: rules, operationRecoveryTrustDigest: rules.length ? digest : undefined });
        setError(false); setNotice('已保存并绑定当前连接；尚未执行真实服务核验');
      } catch (cause) { setError(true); setNotice(cause instanceof Error ? cause.message : '恢复适配器配置无效'); }
    }}>确认并保存核对适配器</button>
    {notice && <p className="sub" role={error ? 'alert' : 'status'}>{notice}</p>}
    {!!server.operationRecovery?.length && server.operationRecoveryTrustDigest !== codeModeTrustIdentity(server) && <p className="sub">连接配置已变化，请重新核对并保存适配器。旧操作保持待核对。</p>}
    <p className="sub">可使用本地 stdio 或已授权的远端 MCP 服务。写工具须接收宿主生成的 operation_id、arguments_digest；状态工具须只读查询真实外部状态，并返回含同值与 state: "completed" 的 JSON 文本。普通成功文字不能确认未知操作。没有适配器的操作仍禁止自动重放。</p>
  </details>;
}
