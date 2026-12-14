import type { GenerationStudioController, StudioState } from '../api/generation/studioController';
import { supportsReference } from '../api/generation/registry';
import type { GenerationEndpoint } from '../api/generation/types';
import { BoundedSelect } from './BoundedSelect';
import { GenerationProtocolPreview } from './GenerationSettings';
import { generationProtocolLabel } from '../api/generation/protocols';

export function GenerationStudioOptions({ state, controller, endpoint }: {
  state: StudioState; controller: GenerationStudioController; endpoint: GenerationEndpoint;
}) {
  const input = state.input;
  const exactSize = !['gemini-image', 'gemini-content-image', 'openrouter-image'].includes(endpoint.shape);
  const timed = ['custom', 'qwen-video'].includes(endpoint.shape);
  return <details className="generation-studio-options">
    <summary>更多选项 <span>模型、参考图、尺寸与文件名</span></summary>
    <div className="generation-studio-options-grid">
      <label>生成模型<BoundedSelect aria-label="素材生成模型" value={input.model}
        onChange={event => controller.change({ model: event.target.value })}>
        <option value="">请选择模型</option>{endpoint.models.map(model => <option key={model}>{model}</option>)}
      </BoundedSelect></label>
      {supportsReference(endpoint) && <label>参考图片（保存目录内的相对路径）
        <input aria-label="素材参考图片" value={input.referencePath ?? ''} placeholder="assets/reference.png"
          onChange={event => controller.change({ referencePath: event.target.value })} />
      </label>}
      {exactSize && !!endpoint.limits?.sizes?.length && <label>尺寸
        <BoundedSelect aria-label="素材生成尺寸" value={input.size ?? ''}
          onChange={event => controller.change({ size: event.target.value })}>
          <option value="">供应商默认</option>{endpoint.limits.sizes.map(size => <option key={size}>{size}</option>)}
        </BoundedSelect>
      </label>}
      {!!endpoint.limits?.voices?.length && <label>音色
        <BoundedSelect aria-label="素材生成音色" value={input.voice ?? ''}
          onChange={event => controller.change({ voice: event.target.value })}>
          <option value="">请选择音色</option>{endpoint.limits.voices.map(voice => <option key={voice}>{voice}</option>)}
        </BoundedSelect>
      </label>}
      {timed && !!endpoint.limits?.maxSeconds && <label>时长（秒）
        <input aria-label="素材生成时长" type="number" min={endpoint.shape === 'qwen-video' ? 2 : 0.01}
          max={endpoint.limits.maxSeconds} value={input.seconds ?? ''}
          onChange={event => controller.change({ seconds: event.target.value ? Number(event.target.value) : undefined })} />
      </label>}
      <label>输出文件名（默认自动创建，不覆盖旧文件）
        <input aria-label="素材输出路径" value={input.path}
          onChange={event => controller.change({ path: event.target.value })} />
      </label>
      {!state.automaticPath && <button type="button" className="btn" onClick={() => controller.useAutomaticPath()}>
        恢复自动命名
      </button>}
    </div>
    <p className="hint" aria-label="当前生成协议">{generationProtocolLabel(endpoint.shape)}</p>
    <GenerationProtocolPreview endpoint={{ ...endpoint, models: input.model ? [input.model] : [] }}
      reference={Boolean(input.referencePath)} label="当前生成请求地址" />
  </details>;
}
