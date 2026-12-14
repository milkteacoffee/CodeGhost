import { useState } from 'react';
import { ListChecks } from 'lucide-react';
import { useAppState } from '../store/store';
import { checkDevelopmentReadiness } from '../api/developmentReadiness';
import { getAgentSettings } from '../api/agentSettings';
import { getConfiguredProviderIds, getEffectiveProtocol, getFlagshipModel } from '../api/providerConfig';
import { providerById } from '../data/providers';
import { AGENT_TOOL_DEFINITIONS } from '../api/toolSchemas';
import { isReadOnlyTool } from '../api/tools';
import { Tooltip } from './Tooltip';
import { getDevelopmentSnapshot } from '../api/developmentSnapshot';
import { DiagnosticsSection } from './DiagnosticsSection';
import { SettingsDisclosure } from './SettingsDisclosure';

export function DevelopmentReadiness() {
  const state = useAppState(['exec', 'mode', 'model', 'modelSelectionExplicit', 'providerId', 'sessionId', 'sessions', 'workspacePath']);
  const [report, setReport] = useState<ReturnType<typeof checkDevelopmentReadiness> | null>(null);
  const [requestHint, setRequestHint] = useState('');
  const run = () => {
    const snapshot = getDevelopmentSnapshot();
    const session = state.sessions[state.mode].find(item => item.id === state.sessionId);
    const profile = getAgentSettings().customAgents.find(item => item.enabled && item.id === (snapshot?.agentId ?? session?.agentId));
    const bound = !state.modelSelectionExplicit && Boolean(profile?.providerId || profile?.model);
    const providerId = bound && profile?.providerId ? profile.providerId : state.providerId;
    const model = (bound ? profile?.model : state.model) || getFlagshipModel(providerById(providerId));
    const registeredTools = AGENT_TOOL_DEFINITIONS.map(tool => tool.name);
    setReport(checkDevelopmentReadiness({
      workspacePath: snapshot?.workspacePath ?? state.workspacePath, mode: snapshot?.mode ?? state.exec, registeredTools,
      effectiveTools: profile?.allowedTools.length ? registeredTools.filter(name => profile.allowedTools.includes(name)) : registeredTools,
      filteredBy: profile?.name, isReadOnlyTool,
      providerConfigured: getConfiguredProviderIds().includes(providerId),
      model, protocol: getEffectiveProtocol(providerId),
      pendingCount: snapshot?.pendingCount ?? 0,
    }));
    setRequestHint(snapshot?.lastRequest
      ? `最近一次请求：${snapshot.lastRequest.model}，实际传入 ${snapshot.lastRequest.tools.length} 个工具（总结请求可为 0；包括子任务请求）。`
      : '本会话尚无请求快照；实际工具数量在发起请求时记录。');
  };
  return <DiagnosticsSection title="开始前检查" icon={ListChecks} actions={
    <Tooltip label="检查当前设置" description="本机检查，不请求模型。" placement="bottom"><button type="button" className="btn ghost" onClick={run}>检查当前设置</button></Tooltip>
  }>
    {report && <div role="status">
      <p>{report.workspace.ok ? '已选择项目文件夹；实际可用性会在开始时确认。' : '尚未选择项目文件夹；开始任务时会检查如何准备。'}</p>
      <p>{report.execMode.mode === 'plan' ? '当前先看计划；同意后才能执行。' : report.tools.available === 0 ? '当前没有可用操作，请检查设置。' : report.tools.writeTools === 0 ? '当前只能查看，不能修改文件。' : '可以申请修改文件，权限和确认规则仍有效。'}</p>
      <p>{report.provider.configured ? `已设置模型：${report.provider.model || '已选择'}；连接和写代码能力尚未验证。` : '尚未设置可用模型。'}</p>
      <p>待确认操作：{report.approval.pendingCount ?? 0} 项。</p>
      <SettingsDisclosure label="查看检查细节" icon="i-doc">
        <p>项目文件夹：{report.workspace.ok ? report.workspace.hint : '尚未选择；发送时会按当前会话和准备条件确认目录。'}</p>
        <p>执行方式：{report.execMode.hint}</p>
        <p>工具：已注册 {report.tools.registered} · 当前配置允许 {report.tools.available} · 写入类 {report.tools.writeTools}{report.tools.filteredBy && ` · Agent：${report.tools.filteredBy}`}。{report.tools.hint}</p>
        <p>供应商：{report.provider.model || '未选模型'} · {report.provider.protocol}。{report.provider.hint}</p>
        <p>{requestHint}</p>
        <p>审批：{report.approval.policy}。当前会话等待审批 {report.approval.pendingCount} 项，请在会话审批卡片中处理。</p>
      </SettingsDisclosure>
    </div>}
  </DiagnosticsSection>;
}
