import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GENERATION_CHANGED } from '../api/generation/registry';
import { createGenerationStudio } from '../api/generation/studioController';
import { STUDIO_KINDS, STUDIO_KIND_LABELS, studioKind, type StudioLaunch } from '../api/generation/studioDefaults';
import type { Message } from '../data/types';
import { BoundedSelect } from './BoundedSelect';
import { GenerationSettings } from './GenerationSettings';
import { GenerationStudioOptions } from './GenerationStudioOptions';
import { GenerationStudioPreview } from './GenerationStudioPreview';
import { I } from './Icons';
import './generation-studio.css';

export function GenerationStudio({ workspacePath = '', prompt = '', sessionId, mode, initialTarget, initialKind, requestReview,
  incoming, active = true, onClose, onComplete }: {
  incoming?: { id: string; launch: StudioLaunch }; active?: boolean;
  onClose: () => void; onComplete?: (message: Message, origin: StudioLaunch) => void;
} & StudioLaunch) {
  const [controller] = useState(() => createGenerationStudio({ workspacePath, prompt, sessionId, mode, initialTarget, initialKind, requestReview }));
  useEffect(() => { controller.setOnComplete(onComplete); }, [controller, onComplete]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const received = useRef(incoming?.id);
  const reviewPanel = useRef<HTMLElement>(null);
  const resultPanel = useRef<HTMLDivElement>(null);
  const [viewedOutcome, setViewedOutcome] = useState<{ id: string; latestId: string }>();
  const latest = state.outcomes.at(-1);
  const outcome = (viewedOutcome?.latestId === latest?.id
    && state.outcomes.find(entry => entry.id === viewedOutcome?.id)) || latest;
  const endpoint = state.catalog.endpoints.find(entry => entry.id === state.input.endpointId);
  const candidates = state.catalog.endpoints.filter(entry => studioKind(entry) === state.kind);
  const busy = state.activity !== undefined;
  const locked = busy || Boolean(state.review);
  useEffect(() => {
    const release = controller.attachView();
    const refresh = () => controller.refresh();
    window.addEventListener(GENERATION_CHANGED, refresh);
    return () => {
      window.removeEventListener(GENERATION_CHANGED, refresh);
      release();
    };
  }, [controller]);
  useEffect(() => {
    if (incoming && incoming.id !== received.current) {
      received.current = incoming.id;
      controller.offerLaunch(incoming.launch);
    }
  }, [controller, incoming]);
  useEffect(() => {
    if (active && state.review) { reviewPanel.current?.focus({ preventScroll: true }); }
  }, [active, state.review]);
  useEffect(() => {
    if (active && latest) { resultPanel.current?.scrollIntoView({ block: 'nearest' }); }
  }, [active, latest]);
  const reviewItem = state.review?.plan.items[0];
  return <section className="generation-studio generation-settings" aria-labelledby="generation-studio-title">
    <header className="generation-studio-header">
      <div><h1 id="generation-studio-title"><I name="i-image" size={24} />生成素材</h1>
        <p className="hint">描述你的想法，生成图片、语音、音效或视频，直接在这里预览。</p></div>
      <button type="button" className="btn" disabled={locked} onClick={() => controller.configure(!state.configuring)}>
        {state.configuring ? '返回生成' : '生成服务设置'}
      </button>
    </header>
    {state.pendingLaunch && <div className="generation-studio-notice" role="status">
      收到另一条生成需求。当前草稿和生成记录已保留，是否切换到新需求？
      <button className="btn" disabled={busy} onClick={() => controller.resolveLaunch(true)}>使用新需求</button>
      <button className="btn" disabled={busy} onClick={() => controller.resolveLaunch(false)}>保留当前草稿</button>
    </div>}
    {(state.error || state.catalog.error) && <p role="alert" className="generation-studio-error generation-studio-notice">
      {state.error || state.catalog.error}
    </p>}
    {state.notice && <p role="status" className="hint generation-studio-notice">{state.notice}</p>}
    {state.configuring ? <div className="generation-studio-setup">
      <GenerationSettings key={state.configuration?.id || state.kind} simplified initialKind={state.kind}
        initialEndpoint={state.configuration} suggestedProviderId={state.origin.initialTarget?.providerId}
        onSaved={endpoint => controller.saved(endpoint)} />
    </div> : <>
      <div className="generation-studio-stage">
        {state.outcomes.length > 1 && <div className="generation-studio-history" aria-label="本次打开期间的生成记录">
          {state.outcomes.map((entry, index) => <button type="button" className="btn" key={entry.id}
            aria-pressed={entry.id === outcome?.id}
            onClick={() => setViewedOutcome({ id: entry.id, latestId: latest?.id || '' })}>
            第 {index + 1} 次 · {entry.result.success ? '已生成' : '未完成'}
          </button>)}
        </div>}
        <div ref={resultPanel}>{outcome ? <GenerationStudioPreview key={outcome.id} outcome={outcome} active={active} />
          : <div className="generation-studio-empty"><I name="i-image" size={42} />
            <h2>把想法变成看得见、听得到的素材</h2>
            <p>在下方输入描述。生成后会自动保存，并展示本地预览。</p>
            <div className="generation-studio-examples"><span>一只骑自行车的鹅，动画电影风格</span>
              <span>把这段欢迎词读得自然、温暖</span></div>
            {!state.catalog.endpoints.length && <div className="generation-studio-onboarding">
              <p>首次使用先连接一个生成服务，后续复用，不必反复配置。</p>
              <button className="btn" onClick={() => controller.configure(true)}>连接生成服务</button>
              <p className="hint">使用你自己的服务与密钥；文本套餐不一定包含生成权限，不会自动发起付费请求。</p>
            </div>}
          </div>}
        </div>
      </div>
      <div className="generation-studio-composer">
        <fieldset disabled={locked} className="generation-studio-form">
          <div className="generation-studio-kinds" role="group" aria-label="素材类型">
            {STUDIO_KINDS.map(kind => <button className="btn" type="button" key={kind}
              aria-pressed={kind === state.kind} onClick={() => controller.selectKind(kind)}>{STUDIO_KIND_LABELS[kind]}</button>)}
          </div>
          <div className="generation-studio-source">
            <label>生成服务<BoundedSelect aria-label="素材生成端点" value={endpoint?.id || ''}
              onChange={event => controller.selectEndpoint(event.target.value)}>
              <option value="">{candidates.length ? '请选择生成服务 / 密钥分组' : '当前类型尚未配置服务'}</option>
              {candidates.map(entry => <option key={entry.id} value={entry.id}>
                {STUDIO_KIND_LABELS[studioKind(entry)]} · {entry.label}
              </option>)}
            </BoundedSelect></label>
            {endpoint && <p className="hint generation-studio-model" aria-label="当前素材模型">{state.input.model || '请选择生成模型'}
              {state.input.size && ` · ${state.input.size}`}{state.input.voice && ` · ${state.input.voice}`}
              {state.input.seconds !== undefined && ` · ${state.input.seconds} 秒`}</p>}
          </div>
          <label className="generation-studio-prompt">你想生成什么
            <textarea aria-label="素材生成描述" rows={3} maxLength={4000} value={state.input.prompt}
              onChange={event => controller.change({ prompt: event.target.value })}
              placeholder={state.kind === 'audio-speech' ? '输入要朗读的文字…' : '描述内容、风格或氛围，例如：一只鹅骑着自行车，明亮活泼的动画电影风格…'} />
          </label>
          {endpoint && <GenerationStudioOptions state={state} controller={controller} endpoint={endpoint} />}
        </fieldset>
        <div className="generation-studio-footer">
          <div className="generation-studio-location"><label>保存到
            <input aria-label="素材保存目录" readOnly value={state.input.workspacePath} placeholder="首次使用请选择保存目录" />
          </label><button className="btn" disabled={locked} onClick={() => { void controller.chooseWorkspace(); }}>
            选择保存目录
          </button></div>
          {!state.review && <button className="btn generation-studio-primary" disabled={busy || !endpoint}
            onClick={() => controller.prepare()}>生成素材</button>}
        </div>
        {state.review && reviewItem && <section ref={reviewPanel} tabIndex={-1} className="generation-studio-review"
          aria-label="素材生成费用确认">
          <h3>确认本次生成</h3>
          <p>服务：{reviewItem.endpoint.label} · 模型：{reviewItem.request.model}</p>
          <p>发送至：{new URL(reviewItem.endpoint.baseUrl).host}
            {reviewItem.request.reference_path ? '（描述与参考图片）' : '（描述）'}</p>
          <p>{reviewItem.estimatedCost === undefined ? '费用未知（不是免费）'
            : `预估 ${reviewItem.endpoint.pricing!.currency} ${reviewItem.estimatedCost.toFixed(4)}（非实际账单）`}
            {reviewItem.request.size && ` · ${reviewItem.request.size}`}
            {reviewItem.request.voice && ` · ${reviewItem.request.voice}`}
            {reviewItem.request.seconds !== undefined && ` · ${reviewItem.request.seconds}秒`}</p>
          <p className="hint">新建：{state.review.workspacePath} / {reviewItem.request.path}。只写新文件，不自动重试；失败或取消仍可能计费。</p>
          <details><summary>完整请求与安全说明</summary><p>{state.review.plan.summary}</p></details>
          <div className="generation-studio-review-actions"><button className="btn" disabled={busy}
            onClick={() => controller.revise()}>返回修改</button>
            <button className="btn generation-studio-primary" disabled={busy}
              onClick={() => { void controller.generate(); }}>确认发送并生成（可能计费）</button></div>
        </section>}
        {busy && <div className="generation-studio-progress" role="status">
          {state.activity === 'generating' ? '正在生成并校验素材，可切回任务对话，任务会继续。' : '正在选择保存目录…'}
          {state.activity === 'generating' && <button className="btn" onClick={() => controller.cancel()}>取消等待</button>}
        </div>}
        {!busy && <p className="hint generation-studio-safety">自动命名并保存新文件。发送前确认费用；不会调用聊天模型，也不会自动切换密钥分组。</p>}
      </div>
    </>}
    <button type="button" className="generation-studio-back" onClick={onClose}>返回任务对话</button>
  </section>;
}
