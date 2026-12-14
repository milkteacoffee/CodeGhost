import { useEffect, useState } from 'react';
import { getProviderOverride, type ModelRouteTarget } from '../api/providerConfig';
import { modelOutputProfile } from '../api/modelOutput';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { I } from './Icons';
import './model-capability-badges.css';

/** 附件只在输入区提示，不丢弃、不转换、不额外发送能力探测请求。 */
export function ModelImageInputNotice({ selection, hasImages, onChooseModel }: {
  selection: ModelRouteTarget; hasImages: boolean; onChooseModel: () => void;
}) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!hasImages) return;
    const changed = () => refresh(value => value + 1);
    window.addEventListener('codeghost:provider-health', changed);
    return () => window.removeEventListener('codeghost:provider-health', changed);
  }, [hasImages]);
  if (!hasImages || !selection.model) return null;
  const config = getProviderOverride(selection.providerId);
  const profile = modelOutputProfile(selection.providerId, selection.model);
  if (profile.type !== 'text') return null;
  const value = modelCapabilityPresentation(selection.model, config.modelCapabilities?.[selection.model], config.catalogCapabilities?.[selection.model], profile);
  if (value.vision === true) return null;
  return <div className="model-image-input-notice" role="status" aria-label="图片输入能力提示">
    <I name="i-image" size={14} /><span>{value.vision === false ? '当前模型不支持图片输入，请切换到视觉模型。' : '当前模型尚未确认图片输入能力，请核对设置或切换到视觉模型。'}附件已保留。</span>
    <button type="button" onClick={onChooseModel}>切换模型</button>
  </div>;
}
