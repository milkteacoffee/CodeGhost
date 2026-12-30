import { Languages } from 'lucide-react';
import { SettingLabel } from './SettingLabel';
import { useSyncExternalStore } from 'react';
import { getReasoningLanguage, normalizeReasoningLanguage, REASONING_LANGUAGES,
  setReasoningLanguage, subscribeReasoningLanguage } from '../api/reasoningLanguage';
import { BoundedSelect } from './BoundedSelect';
import { SettingTip } from './Tooltip';

export function useReasoningLanguage() {
  return useSyncExternalStore(subscribeReasoningLanguage, getReasoningLanguage, getReasoningLanguage);
}

export function ReasoningLanguageSettings() {
  const value = useReasoningLanguage();
  return <div className="set-row">
    <div className="grow">
      <SettingTip label="思考摘要语言" description="随现有模型请求发送语言偏好。模型直接返回的原文始终可查看。">
        <SettingLabel icon={Languages}>思考摘要语言</SettingLabel>
      </SettingTip>
    </div>
    <BoundedSelect aria-label="思考摘要语言" value={value}
      onChange={event => setReasoningLanguage(normalizeReasoningLanguage(event.target.value))}>
      {Object.entries(REASONING_LANGUAGES).map(([language, label]) => <option value={language} key={language}>{label}</option>)}
    </BoundedSelect>
  </div>;
}
