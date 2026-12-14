import type { ModelOutputType } from '../api/modelOutputTypes';
import './model-output.css';

export function ModelOutputBadge({ profile }: { profile: { type: ModelOutputType; label: string } }) {
  return <span className={'model-output-badge model-output-' + profile.type} aria-label={'模型类型：' + profile.label}>{profile.label}</span>;
}
