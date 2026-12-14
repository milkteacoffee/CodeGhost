import { modelOutputProfile } from '../modelOutput';
import { getGenerationEndpoints } from './registry';
import { STUDIO_KIND_LABELS, type StudioKind, type StudioLaunch } from './studioDefaults';

const GENERATION_ACTION = /^(?:(?:请|麻烦|帮我|给我|为我|替我|我想要?|我要|我需要|想要)\s*)*(?:生成|画(?:一|个|张|幅|出)|绘制|制作|做(?:一|个|张|段)|合成|朗读|读出|配音|创作)|^(?:(?:please|can you|could you)\s+)?(?:generate|create|draw|make|synthesize|read aloud)\b/i;
const DISCUSSION = /(?:怎么|如何|怎样|为什么|能否|是否|支持|配置|协议|接口|组件|代码|功能|按钮|修复|实现|报错|失败|教程)|(?:how to|why|api|code|component|function|implement|configure|support)\b/i;
const NEGATION = /(?:不要|不需要|无需|别|不想|禁止)\s*(?:再|帮我|给我)?\s*(?:生成|画|绘制|制作|做|合成|朗读|读出|配音|创作)|\b(?:do not|don't|never)\s+(?:generate|create|draw|make|synthesize|read)\b/i;

export function generationIntent(prompt: string): { kinds: StudioKind[]; direct: boolean } {
  const text = prompt.trim();
  if (!GENERATION_ACTION.test(text) || DISCUSSION.test(text) || NEGATION.test(text) || /[?？]$/.test(text)) {
    return { kinds: [], direct: false };
  }
  const kinds: StudioKind[] = [];
  if (/(?:图片|图像|插画|海报|照片|头像|壁纸|一张图|一幅画)|\b(?:image|picture|illustration|photo|poster)\b/i.test(text)
    || /^(?:(?:请|麻烦|帮我|给我|为我|替我)\s*)*(?:画|绘制)/.test(text)) { kinds.push('image'); }
  if (/(?:视频|短片|动画片)|\b(?:video|clip)\b/i.test(text)) { kinds.push('video'); }
  const sfx = /(?:音效|音乐|背景乐)|\b(?:sound effect|sfx|music)\b/i.test(text);
  if (sfx) { kinds.push('audio-sfx'); }
  if (/(?:语音|朗读|配音|读出)|\b(?:speech|tts|read aloud|voiceover)\b/i.test(text)
    || (!sfx && /(?:音频)|\baudio\b/i.test(text))) { kinds.push('audio-speech'); }
  return { kinds, direct: kinds.length > 0 };
}

export type ComposerGenerationRoute = { action: 'chat' } | { action: 'hold'; notice: string }
  | { action: 'studio'; launch: StudioLaunch; notice: string };

export function routeComposerGeneration(input: {
  prompt: string; selection: { providerId: string; model: string }; origin: StudioLaunch;
  explicit?: boolean; attachmentCount?: number; referenceCount?: number; requestReview?: boolean;
}): ComposerGenerationRoute {
  const intent = generationIntent(input.prompt);
  const profile = modelOutputProfile(input.selection.providerId, input.selection.model);
  if (!input.explicit && !intent.direct && profile.type === 'text') { return { action: 'chat' }; }
  if (input.attachmentCount || input.referenceCount) {
    return { action: 'hold', notice: '当前直接生成暂不支持对话附件或引用，未发送请求；请移除后重试，原输入与附件已保留。' };
  }
  if (input.prompt.length > 4000) { return { action: 'hold', notice: '素材描述最多 4000 字，未截断或发送；请精简输入后重试。' }; }
  if (intent.kinds.length > 1 || (profile.ambiguous && (input.explicit || !intent.direct))) {
    return { action: 'hold', notice: '本次包含多个素材类型，请在模型列表选择对应类型并分开发送；未发送请求，原输入已保留。' };
  }
  const mediaTypes = profile.types.filter(type => type !== 'text');
  if (input.explicit && !intent.direct && mediaTypes.length > 1) {
    return { action: 'hold', notice: '所选模型支持多种素材，请明确描述本次生成图片、视频或音频；未发送请求。' };
  }
  const selectedKind = profile.type === 'text' ? undefined : profile.type;
  const kind = intent.kinds[0] ?? (input.explicit && mediaTypes.length === 1 ? mediaTypes[0] : selectedKind);
  if (!kind) { return { action: 'chat' }; }
  if (mediaTypes.length && intent.direct && !profile.types.includes(intent.kinds[0])) {
    return { action: 'hold', notice: `所选模型是${profile.label}模型，与请求的${STUDIO_KIND_LABELS[intent.kinds[0]]}类型不同；请选择对应模型，未发送请求。` };
  }
  const initialTarget = profile.types.includes(kind) ? { ...input.selection, kind } : undefined;
  if (initialTarget && profile.types.length > 1) {
    try {
      if (!getGenerationEndpoints().some(endpoint => endpoint.enabled && endpoint.providerId === input.selection.providerId
        && endpoint.models.includes(input.selection.model) && (endpoint.kind === kind || (kind === 'image' && endpoint.kind === 'image-edit')))) {
        return { action: 'hold', notice: '所选模型已声明此输出能力，但当前连接协议尚无可用生成适配。请核对设置 → 模型；无需重复填写密钥，未自动换模型或发送付费请求。' };
      }
    } catch (error) { return { action: 'hold', notice: error instanceof Error ? error.message : '生成配置读取失败，未发送请求' }; }
  }
  const prompt = kind === 'audio-speech' ? input.prompt.replace(/^(?:请|帮我|给我|为我|麻烦|\s)*(?:(?:生成|制作|合成)(?:一段|一个)?(?:语音|音频)|朗读|读出|配音)\s*[:：]\s*/, '') : input.prompt;
  return { action: 'studio', launch: { ...input.origin, prompt, initialKind: kind, initialTarget, requestReview: input.requestReview === true },
    notice: `将在当前对话生成${STUDIO_KIND_LABELS[kind]}；发送前确认费用，结果直接在对话中展示。` };
}
