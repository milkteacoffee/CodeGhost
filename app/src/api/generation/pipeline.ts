import { getApiKey } from '../keyring';
import { assertFreshGlobalUsageBudget, UsageBudgetExceeded, UsageBudgetUnavailable } from '../usageBudget';
import { pathExists, writeBinaryFile, writeFile, writeGeneratedVideo } from '../fs';
import { readWorkspaceAttachment } from '../attachments';
import { classifyProviderFailure, failEndpoint, getEndpointHealth, recoveryDecision, succeedEndpoint } from '../providerHealth';
import type { ToolCall } from '../tools';
import type { AttachmentData } from '../attachments';
import { generationCredentialId, generationHealthKey, getGenerationEndpoints, supportsReference, validateGenerationEndpoint } from './registry';
import { encodeGeneratedBytes, inspectGeneratedMedia } from './media';
import { generateImageBytes } from './image';
import { generateAudioBytes } from './audio';
import { generateVideoBytes } from './video';
import { renderGenerationTemplate } from './custom';
import { generationVideoMapping } from './polling';
import { captureGenerationHeaders, generationConnectionHeaders } from './connectionHeaders';
import { validateQwenGeneration } from './qwen';
import { recordGenerationUsage, type GenerationUsage } from './usage';
import { accountGenerationLedger, generationAccountedCost } from './usageAccounting';
import { captureGenerationUsage } from './usageCapture';
import { currentGeminiCache, readCurrentGeminiCache } from '../geminiCacheObjects';
import { estimateMediaCost, resolveGenerationPricing } from '../modelGenerationConfig';
export { listGenerationUsage, type GenerationUsage } from './usage';
import type { GeneratedArtifact, GenerationContext, GenerationEndpoint, GenerationFailure, GenerationKind, GenerationPlan, GenerationRequest, GenerationResult, PreparedGenerationItem } from './types';

export const GENERATION_TOOL_NAMES = new Set(['generate_image', 'generate_audio', 'generate_video', 'generate_asset_batch']);
const approvedPlans = new WeakSet<GenerationPlan>();

export function generationPath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 400) throw new Error('生成路径必须是明确的工作区相对文件路径');
  const path = value.replace(/\\/g, '/');
  if (path !== path.trim() || /[:\x00-\x1f<>"|?*]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^\.git$/i.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))) throw new Error('生成路径越界或包含不安全路径分量');
  return path;
}
export function generationTargets(call: ToolCall): string[] {
  if (!GENERATION_TOOL_NAMES.has(call.name)) return [];
  const batch = call.name === 'generate_asset_batch';
  const items = batch ? call.arguments.items : [call.arguments];
  if (!Array.isArray(items) || !items.length || items.length > 24) throw new Error('素材清单必须包含1至24项');
  const paths = items.map(item => generationPath(item?.path));
  const manifest = batch ? generationPath(call.arguments.manifest_path || 'assets/素材清单.json') : `${paths[0]}.generation.json`;
  if (!manifest.toLowerCase().endsWith('.json')) throw new Error('素材清单必须使用.json扩展名');
  if (new Set([...paths, manifest].map(path => path.toLowerCase())).size !== paths.length + 1) throw new Error('素材路径与清单路径不能重复');
  return [...paths, manifest];
}
function selectEndpoint(kind: GenerationKind, endpointId: unknown, endpoints: GenerationEndpoint[]): GenerationEndpoint {
  const candidates = endpoints.filter(endpoint => endpoint.enabled && (endpoint.kind === kind || (kind === 'image-edit' && endpoint.kind === 'image' && supportsReference(endpoint))) && (!endpointId || endpoint.id === endpointId));
  if (!candidates.length) throw new Error(`未配置${kind}生成端点，请在设置中添加；当前不生成任何文件`);
  if (candidates.length > 1) throw new Error('存在多个生成端点，请用endpoint_id明确选择，不自动选择付费路由');
  return validateGenerationEndpoint(candidates[0]);
}
function validateItem(raw: Record<string, unknown>, kind: GenerationKind, endpoints: GenerationEndpoint[], style: string): PreparedGenerationItem {
  const path = generationPath(raw.path);
  if (typeof raw.prompt !== 'string' || !raw.prompt.trim() || raw.prompt.length > 4000 || style.length + raw.prompt.length > 6000) throw new Error('生成提示词为空或过长');
  let endpoint = selectEndpoint(kind, raw.endpoint_id, endpoints);
  if (raw.model !== undefined && typeof raw.model !== 'string') throw new Error('模型必须是字符串');
  const model = raw.model as string | undefined || (endpoint.models.length === 1 ? endpoint.models[0] : undefined);
  if (!model || !endpoint.models.includes(model)) throw new Error('须明确选择该端点已配置的模型');
  endpoint = resolveGenerationPricing(endpoint, model);
  const reference_path = raw.reference_path === undefined ? undefined : generationPath(raw.reference_path);
  if (reference_path && !supportsReference(endpoint)) throw new Error('该端点不支持参考图，不能静默忽略参考图');
  if (kind === 'image-edit' && !reference_path) throw new Error('图像编辑必须提供参考图');
  const image = kind === 'image' || kind === 'image-edit';
  if (image && (raw.voice !== undefined || raw.mode !== undefined)) throw new Error('图像生成不能传入音频参数');
  if (!image && ((raw.size !== undefined && endpoint.shape !== 'qwen-video') || raw.transparent !== undefined || reference_path)) throw new Error('该音视频适配器不支持尺寸、透明背景或参考图参数');
  if (kind === 'video' && (raw.voice !== undefined || raw.mode !== undefined)) throw new Error('视频生成不能传入音频参数');
  if (!new RegExp(image ? '\\.(png|jpe?g|webp)$' : kind === 'video' ? '\\.(mp4|webm)$' : '\\.(mp3|wav|ogg|m4a)$', 'i').test(path)) throw new Error('产物路径扩展名与生成种类不符');
  if (endpoint.shape === 'openai-images' && !path.toLowerCase().endsWith('.png')) throw new Error('该图像适配器输出PNG，请使用.png路径');
  if (['openai-speech', 'openai-chat-audio'].includes(endpoint.shape) && !/\.(mp3|wav)$/i.test(path)) throw new Error('该语音适配器仅支持MP3或WAV');
  if (raw.size !== undefined && (typeof raw.size !== 'string' || !endpoint.limits?.sizes?.includes(raw.size))) throw new Error('尺寸未在端点能力中声明，拒绝猜测');
  if (endpoint.shape === 'gemini-image' && raw.size !== undefined) throw new Error('Imagen适配器暂未实现精确尺寸控制，不能忽略size');
  if (['gemini-content-image', 'openrouter-image', 'openai-chat-image'].includes(endpoint.shape) && raw.size !== undefined) throw new Error('该原生图像适配器暂不支持精确尺寸参数，请留空而不是静默忽略');
  if (raw.voice !== undefined && (typeof raw.voice !== 'string' || !endpoint.limits?.voices?.includes(raw.voice))) throw new Error('音色未在端点能力中声明');
  if (raw.seconds !== undefined && (typeof raw.seconds !== 'number' || !Number.isFinite(raw.seconds) || raw.seconds <= 0 || !endpoint.limits?.maxSeconds || raw.seconds > endpoint.limits.maxSeconds)) throw new Error('生成时长无效或超出端点声明');
  if (raw.seconds !== undefined && !['custom', 'qwen-video'].includes(endpoint.shape)) throw new Error('该适配器没有实现精确时长控制');
  if (raw.transparent !== undefined && typeof raw.transparent !== 'boolean') throw new Error('transparent必须为布尔值');
  if (raw.transparent && !(endpoint.shape === 'openai-images' && model.startsWith('gpt-image-')) && !endpoint.custom?.transparent) throw new Error('端点未声明透明背景能力');
  const request: GenerationRequest = { path, prompt: `${style ? `${style}\n` : ''}${raw.prompt.trim()}`, model,
    endpoint_id: endpoint.id, size: raw.size as string | undefined, voice: raw.voice as string | undefined, seconds: raw.seconds as number | undefined,
    transparent: raw.transparent as boolean | undefined, reference_path, mode: kind === 'audio-sfx' ? 'sfx' : kind === 'audio-speech' ? 'speech' : undefined };
  validateQwenGeneration(request, endpoint);
  if (endpoint.custom) renderGenerationTemplate(endpoint.custom.body, { $prompt: request.prompt, $model: model, $size: request.size,
    $voice: request.voice, $seconds: request.seconds, $transparent: request.transparent ?? false,
    $reference_base64: reference_path ? 'reference' : undefined, $reference_data_url: reference_path ? 'reference' : undefined });
  const pricing = endpoint.pricing;
  const quantity = !pricing ? undefined : pricing.unit === 'artifact' ? 1 : pricing.unit === '1000-characters' ? Array.from(request.prompt).length / 1000 : request.seconds;
  const estimatedCost = estimateMediaCost(pricing, quantity);
  const cachedContent=endpoint.shape==='gemini-content-image'?currentGeminiCache(endpoint,request.model!)?.name:undefined;
  return { request, endpoint, kind, estimatedCost, ...(cachedContent?{cachedContent}:{}) };
}
function freezeDeep(value: object): void { Object.freeze(value); for (const entry of Object.values(value)) if (entry && typeof entry === 'object') freezeDeep(entry); }
export function prepareGenerationCall(call: ToolCall): GenerationPlan {
  if (!GENERATION_TOOL_NAMES.has(call.name)) throw new Error('不是生成工具');
  const targets = generationTargets(call);
  const endpoints = getGenerationEndpoints();
  const batch = call.name === 'generate_asset_batch';
  const style = batch ? call.arguments.style : '';
  if (typeof style !== 'string' || style.length > 2000) throw new Error('批量生成须提供有效的共享风格');
  if (call.name === 'generate_audio' && !['speech', 'sfx'].includes(call.arguments.mode)) throw new Error('音频模式必须明确为speech或sfx');
  const items = (batch ? call.arguments.items : [call.arguments]).map((entry: Record<string, unknown>, index: number) => {
    const raw = batch ? { ...entry, endpoint_id: entry.endpoint_id || call.arguments.endpoint_id, reference_path: entry.reference_path || call.arguments.reference_path } : entry;
    if (batch && index > 0 && !raw.reference_path && supportsReference(selectEndpoint('image', raw.endpoint_id, endpoints))) raw.reference_path = targets[0];
    const kind: GenerationKind = call.name === 'generate_audio' ? call.arguments.mode === 'sfx' ? 'audio-sfx' : 'audio-speech' : call.name === 'generate_video' ? 'video' : raw.reference_path ? 'image-edit' : 'image';
    return validateItem(raw, kind, endpoints, style);
  }) as PreparedGenerationItem[];
  for (const item of items) if (items.filter(candidate => candidate.endpoint.id === item.endpoint.id).length > (item.endpoint.limits?.maxBatch || 24)) throw new Error('批量数量超过端点限制');
  const estimates = new Map<string, number>();
  for (const item of items) if (item.estimatedCost !== undefined) estimates.set(item.endpoint.pricing!.currency, (estimates.get(item.endpoint.pricing!.currency) || 0) + item.estimatedCost);
  const unknown = items.filter(item => item.estimatedCost === undefined).length;
  const cost = [...estimates].map(([currency, amount]) => `${currency} ${amount.toFixed(4)}`).join(' + ');
  const unanchored = batch ? items.slice(1).filter(item => !item.request.reference_path).map(item => item.request.path) : [];
  const referenceImage = items[0].request.reference_path || (batch ? targets[0] : undefined);
  const pollingNotice = items.filter(item => generationVideoMapping(item.endpoint)?.polling).map(item => {
    const polling = generationVideoMapping(item.endpoint)!.polling!;
    return `视频仅提交一次创建请求；随后同源GET最多${polling.maxPolls}次，间隔${polling.intervalMs}毫秒，沿用每项180秒总时限。取消仅停止本地等待，不等于取消供应商任务，仍可能计费。`;
  }).join('');
  const qwenNotice = items.filter(item => item.endpoint.shape.startsWith('qwen-')).map(item =>
    item.endpoint.shape === 'qwen-video' ? `百炼视频 ${item.request.model}，${item.request.size}，${item.request.seconds}秒；保留水印，不启用提示词改写。`
      : item.endpoint.shape === 'qwen-speech' ? `百炼语音 ${item.request.model}，音色${item.request.voice || item.endpoint.limits?.voices?.[0]}，自动识别语言，WAV输出；不是音效或CosyVoice。供应商若只返回HTTP产物将拒绝下载，不自动改写签名URL，仍可能计费。` : '').join('');
  const notice = `共享提示词与参考图不保证风格一致。${batch && !items[0].request.reference_path ? '首张真实生成图片作为支持参考图端点的后续风格锚点；首图失败时依赖项不发送付费请求。' : ''}${unanchored.length ? `以下${unanchored.length}项端点不支持风格锚定，可能存在风格差异：${unanchored.join('、')}。` : ''}${pollingNotice}${qwenNotice}`;
  const summary = `本次生成${items.length}项素材；配置单价预估 ${cost || '未知'}${unknown ? `；${unknown}项费用未知` : ''}。这不是账单实际费用；失败/取消仍可能计费，不自动重试。新建路径：${targets.join('、')}。提示词${items.some(item => item.request.reference_path) ? '与参考图' : ''}将发送至 ${[...new Set(items.map(item => new URL(item.endpoint.baseUrl).host))].join('、')}。${notice}`;
  const cached=items.filter(item=>item.cachedContent).length;
  const plan = { callJson: JSON.stringify(call), items, manifestPath: targets.at(-1)!, style,
    summary:summary+(cached?` ${cached}项将使用已明确绑定的Google缓存前缀；服务持有该前缀，实际读取费用与命中以回执为准。`:''), referenceImage, notice };
  for (const item of items) captureGenerationHeaders(item.endpoint);
  freezeDeep(plan);
  return plan;
}
export function approveGenerationPlan(plan: GenerationPlan): GenerationPlan { approvedPlans.add(plan); return plan; }
export function generationResultHasChanges(result: GenerationResult): boolean {
  return Boolean(result.result?.manifestPath || result.result?.succeeded.length);
}
function recordUsage(item: PreparedGenerationItem, status: GenerationUsage['status'], charged: GenerationUsage['charged'], bytes?: number): void {
  recordGenerationUsage({ endpointId: item.endpoint.id,
    model: item.request.model!, status, bytes, estimate: item.estimatedCost, currency: item.endpoint.pricing?.currency, charged,
    costBasis: item.estimatedCost === undefined ? 'unknown' : 'configured-estimate' });
}
function safeError(error: unknown, key = ''): string {
  let message = error instanceof Error ? error.message : String(error);
  if (key) message = message.split(key).join('[凭据已隐藏]');
  return message.replace(/https:\/\/[^\s]+/g, '[URL已隐藏]').replace(/data:[^\s]+/g, '[数据已隐藏]').slice(0, 240);
}
function compactArtifact(artifact: GeneratedArtifact): GeneratedArtifact {
  const characters = Array.from(artifact.prompt);
  return { ...artifact, prompt: characters.slice(0, 160).join(''), promptOmittedCharacters: Math.max(0, characters.length - 160) };
}
export async function executeGenerationCall(call: ToolCall, context: GenerationContext): Promise<GenerationResult> {
  const { beginExecutionLog } = await import('../executionLog');
  const log = beginExecutionLog('generation', 'generate', { sessionId: context.sessionId });
  try {
    const result = await executeGenerationCallInternal(call, context);
    log.finish(result.success ? 'success' : 'failure', { error: result.error, signal: context.signal, count: result.result?.succeeded.length });
    return result;
  } catch (error) {
    log.finish('failure', { error, signal: context.signal });
    throw error;
  }
}

async function executeGenerationCallInternal(call: ToolCall, context: GenerationContext): Promise<GenerationResult> {
  const plan = context.approval;
  if (!plan || !approvedPlans.delete(plan) || plan.callJson !== JSON.stringify(call)) return { success: false, error: '生成必须逐次通过费用与路径审批；参数变化或已用审批不能复用。未请求端点，未落盘。' };
  if (!context.workspacePath?.trim()) return { success: false, error: '生成缺少明确工作区；未请求端点，未落盘' };
  const workspace = context.workspacePath;
  const succeeded: GeneratedArtifact[] = [];
  const failed: GenerationFailure[] = [];
  const keys = new Map<string, string>();
  const statuses = plan.items.map(item => ({ path: item.request.path, prompt: item.request.prompt, referencePath: item.request.reference_path, size: item.request.size, endpointId: item.endpoint.id, model: item.request.model, status: 'pending', artifact: undefined as GeneratedArtifact | undefined, error: undefined as string | undefined }));
  const manifest = () => JSON.stringify({ version: 1, style: plan.style, referenceImage: plan.referenceImage, notice: `费用为配置估计，非供应商实际账单。${plan.notice}`, items: statuses }, null, 2);
  let manifestWritten = false;
  try {
    context.signal?.throwIfAborted();
    for(const item of plan.items)if(item.endpoint.shape==='gemini-content-image'&&(await readCurrentGeminiCache(item.endpoint,item.request.model!))?.name!==item.cachedContent)
      throw new Error('缓存前缀、绑定或期限已变化，请重新确认生成计划；未调用生成服务');
    for (const item of plan.items) generationConnectionHeaders(item.endpoint);
    for (const target of generationTargets(call)) if (await pathExists(target, workspace)) throw new Error(`生成仅新增文件，目标已存在：${target}；请指定新的路径或清单路径`);
    for (const item of plan.items) {
      if (getEndpointHealth(generationHealthKey(item.endpoint.id)).status === 'open') throw new Error(`生成端点${item.endpoint.label}处于冷却；未调用付费接口`);
      if (!keys.has(item.endpoint.id)) {
        const key = await getApiKey(generationCredentialId(item.endpoint));
        if (typeof key !== 'string' || !key.trim()) throw new Error(`生成端点${item.endpoint.label}未配置独立凭据或显式凭据引用；不自动使用文本Key`);
        keys.set(item.endpoint.id, key);
      }
    }
    if (call.name === 'generate_asset_batch') { await writeBinaryFile(plan.manifestPath, encodeGeneratedBytes(new TextEncoder().encode(manifest())), workspace, true); manifestWritten = true; }
    for (const [index, item] of plan.items.entries()) {
      const key = keys.get(item.endpoint.id)!;
      const started = performance.now();
      let charged: GenerationFailure['charged'] = 'not-requested';
      let returnedUsage: import('../tokenUsage').TokenUsage | undefined;
      let capturedUsage: ReturnType<typeof captureGenerationUsage> | undefined;
      let accounted = generationAccountedCost(item.endpoint.modelPricing, undefined, item.estimatedCost, item.endpoint.pricing?.currency);
      try {
        context.signal?.throwIfAborted();
        const deadline = AbortSignal.timeout(180000);
        const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
        capturedUsage = captureGenerationUsage(signal);
        if (getEndpointHealth(generationHealthKey(item.endpoint.id)).status === 'open') throw new Error('生成端点在本批次中进入冷却，未发送后续请求');
        let reference: AttachmentData | undefined;
        if (item.request.reference_path) {
          if (plan.items.some(candidate => candidate.request.path === item.request.reference_path) && !succeeded.some(artifact => artifact.path === item.request.reference_path)) throw new Error('依赖的风格锚点尚未成功生成，本项未请求付费端点');
          const attachment = await readWorkspaceAttachment(item.request.reference_path, workspace);
          if (attachment.kind !== 'image') throw new Error('生成参考文件必须是工作区位图');
          reference = { ...attachment, kind: 'image' };
        }
        await assertFreshGlobalUsageBudget(signal);
        if(item.endpoint.shape==='gemini-content-image'){
          if((await readCurrentGeminiCache(item.endpoint,item.request.model!))?.name!==item.cachedContent)throw new Error('缓存绑定或期限在本批次中改变，本项未请求生成；请重新确认');
        }
        charged = 'possible';
        let bytes: Uint8Array;
        try {
          bytes = item.kind === 'image' || item.kind === 'image-edit' ? await generateImageBytes(item, key, signal, reference)
            : item.kind === 'video' ? await generateVideoBytes(item, key, signal) : await generateAudioBytes(item, key, signal);
          returnedUsage = capturedUsage();
          accounted = generationAccountedCost(item.endpoint.modelPricing, returnedUsage, item.estimatedCost, item.endpoint.pricing?.currency);
        } catch (error) {
          returnedUsage = capturedUsage();
          if (error instanceof UsageBudgetExceeded || error instanceof UsageBudgetUnavailable) { charged = 'not-requested'; throw error; }
          if (!signal.aborted) {
            const failure = classifyProviderFailure(error);
            failEndpoint(generationHealthKey(item.endpoint.id), failure);
            const decision = recoveryDecision(failure, 0);
            throw new Error(`${safeError(error, key)}；恢复建议${decision}须重新审批，未自动重试`);
          }
          throw error;
        }
        signal.throwIfAborted();
        const metadata = inspectGeneratedMedia(bytes, item.request.path);
        if (item.request.size && metadata.dimensions && `${metadata.dimensions.width}x${metadata.dimensions.height}` !== item.request.size) throw new Error('生成尺寸与请求不一致，未落盘；本次请求可能计费');
        succeedEndpoint(generationHealthKey(item.endpoint.id), performance.now() - started);
        const report = item.kind === 'video'
          ? await writeGeneratedVideo(item.request.path, encodeGeneratedBytes(bytes), workspace)
          : await writeBinaryFile(item.request.path, encodeGeneratedBytes(bytes), workspace, true);
        const artifact: GeneratedArtifact = { path: report.path, manifestPath: plan.manifestPath, bytes: report.bytes, sha256: report.sha256, kind: item.kind, ...metadata,
          endpointId: item.endpoint.id, model: item.request.model!, prompt: item.request.prompt, referencePath: item.request.reference_path, cost: accounted.estimate,
          currency: accounted.currency === 'CNY' || accounted.currency === 'USD' ? accounted.currency : undefined, costBasis: accounted.estimate === undefined ? 'unknown' : 'configured-estimate' };
        succeeded.push(artifact); statuses[index].status = 'done'; statuses[index].artifact = artifact;
      } catch (error) {
        const failure = { path: item.request.path, error: `${safeError(error, key)}${charged === 'possible' ? '；请求可能已计费，禁止盲目重试' : ''}`, charged };
        failed.push(failure); statuses[index].status = context.signal?.aborted ? 'cancelled' : 'failed'; statuses[index].error = failure.error;
      }
      recordUsage({ ...item, estimatedCost: accounted.estimate, endpoint: { ...item.endpoint, pricing: accounted.estimate !== undefined ? { amount: accounted.estimate, currency: accounted.currency === 'USD' ? 'USD' : 'CNY', unit: 'artifact' } : undefined } }, statuses[index].status === 'done' ? 'succeeded' : 'failed', charged, statuses[index].artifact?.bytes);
      if (charged === 'possible') {
        const outcome: 'success' | 'failure' | 'cancelled' = statuses[index].status === 'done' ? 'success'
          : statuses[index].status === 'cancelled' ? 'cancelled' : 'failure';
        accountGenerationLedger({ providerId: item.endpoint.providerId ?? item.endpoint.id, model: item.request.model!, outcome,
          sessionId: context.sessionId, ...accounted, usage: returnedUsage, cache: capturedUsage?.cache(), modelType: item.kind === 'image-edit' ? 'image' : item.kind });
      }
      if (manifestWritten) await writeFile(plan.manifestPath, manifest(), workspace);
    }
    if (!manifestWritten && succeeded.length) {
      await writeBinaryFile(plan.manifestPath, encodeGeneratedBytes(new TextEncoder().encode(manifest())), workspace, true); manifestWritten = true;
    }
    const compact = succeeded.map(compactArtifact);
    const summary = `${succeeded.length}项成功，${failed.length}项失败；${failed.length ? '未完成全部素材，禁止宣称完整交付' : '文件已落盘，尚须项目验证'}`;
    return { success: failed.length === 0, result: { artifact: compact.length === 1 && call.name !== 'generate_asset_batch' ? compact[0] : undefined,
      succeeded: compact, failed, summary, manifestPath: manifestWritten ? plan.manifestPath : undefined,
      notice: `预估费用不是实际账单。完整提示词见素材清单，省略字符数逐项标明。${plan.notice}未返回产物base64。` }, error: failed.length ? summary : undefined };
  } catch (error) {
    return { success: false, error: `${safeError(error)}${succeeded.length ? `；已有${succeeded.length}项真实落盘，清单未完成，请通过检查点核对/回滚` : '；未生成素材'}`,
      result: { succeeded: succeeded.map(compactArtifact), failed, summary: '生成未完整完成', manifestPath: manifestWritten ? plan.manifestPath : undefined, notice: '不得把部分落盘或未知费用当完整交付' } };
  } finally { keys.clear(); }
}
