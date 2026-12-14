import { useEffect, useRef, useState } from 'react';
import { SettingsDisclosure } from '../components/SettingsDisclosure';
import { SettingRow } from '../components/SettingRow';
import { Switch } from '../components/ui/Switch';
import { useAutoSave } from '../components/useAutoSave';
import { request } from './protocol';
import { PanelState } from './PanelState';

interface GeneralConfiguration { revision: string; autoVerifyAfterEdits: boolean; outputStyleId: string; outputStyles: Array<{ id: string; name: string }> }
type GeneralPatch = Partial<Pick<GeneralConfiguration, 'autoVerifyAfterEdits' | 'outputStyleId'>>;

/** 常规偏好写入共享 Agent 配置，保存队列归父设置页所有，离开子页仍可重试失败。 */
export function General({ saveQueue }: { saveQueue: ReturnType<typeof useAutoSave> }) {
  const [value, setValue] = useState<GeneralConfiguration>();
  const [error, setError] = useState('');
  const revision = useRef('');
  const lifecycle = useRef({ generation: 0 });
  async function load() {
    const scope = lifecycle.current;
    const token = ++scope.generation; setError('');
    try {
      const result = await request<GeneralConfiguration>('inspect', { operation: 'workspace', payload: { action: 'general' } });
      if (token === scope.generation) { revision.current = result.revision; setValue(result); }
    } catch (cause) { if (token === scope.generation) { setError(cause instanceof Error ? cause.message : '常规设置读取失败'); } }
  }
  useEffect(() => { const scope = lifecycle.current; let active = true;
    queueMicrotask(() => { if (active) { void load(); } });
    return () => { active = false; scope.generation++; }; }, []);
  const update = (patch: GeneralPatch) => {
    setValue(previous => previous && { ...previous, ...patch });
    const scope = Object.keys(patch).join(',');
    saveQueue.schedule(JSON.stringify(patch), async () => {
      const result = await request<GeneralConfiguration>('inspect', { operation: 'workspace', payload: { action: 'saveGeneral', revision: revision.current, patch } });
      revision.current = result.revision;
    }, 'general:' + scope);
  };
  if (error) { return <PanelState kind="error" title="常规设置读取失败" description={error} onRetry={() => void load()} />; }
  if (!value) { return <PanelState kind="loading" title="正在读取共享偏好…" />; }
  return <SettingsDisclosure label="日常偏好" icon="i-gear">
    <SettingRow title="修改后自动验证" description="任务结束前发现测试、Lint 或构建命令；执行仍遵守当前审批规则。"><Switch aria-label="修改后自动验证" checked={value.autoVerifyAfterEdits} onCheckedChange={autoVerifyAfterEdits => update({ autoVerifyAfterEdits })} /></SettingRow>
  </SettingsDisclosure>;
}
