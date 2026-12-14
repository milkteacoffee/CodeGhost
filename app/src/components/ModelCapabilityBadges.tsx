import { capabilitySourceLabel, formatModelContext, type ModelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { I } from './Icons';
import './model-capability-badges.css';

/** 仅展示能力，不是类型切换按钮；上下文长度不使用未知模型的预算兜底值。 */
export function ModelCapabilityBadges({ value }: { value: ModelCapabilityPresentation }) {
  return <span className="model-capability-badges">
    {value.flash && <span className="model-capability-badge is-context" title="快速响应档，实际速度取决于连接与任务">快速</span>}
    {value.reasoning && <span className="model-capability-badge is-context" title="支持思考，实际档位取决于本次设置">思考</span>}
    {value.vision === true && <span className="model-capability-badge is-vision" aria-label="支持图片输入"
      title={`视觉：支持文本和图片输入；${capabilitySourceLabel(value.visionSource)}`}><I name="i-eye" size={12} />视觉</span>}
    {value.vision === undefined && value.outputType === 'text' && <span className="model-capability-badge is-unknown" title="图片输入自动处理，可从右侧编辑能力">自动识别</span>}
    {value.outputTypes.some(type => type !== 'text') && <span className="model-capability-badge is-generation" aria-label={`模型用途：${value.outputLabel}`}>{value.outputLabel}</span>}
    {value.contextTokens !== undefined && <span className="model-capability-badge is-context"
      title={`上下文窗口：${value.contextTokens.toLocaleString('zh-CN')} Token；${capabilitySourceLabel(value.contextSource)}`}>{formatModelContext(value.contextTokens)}</span>}
  </span>;
}
