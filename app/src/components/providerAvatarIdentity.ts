export const PROVIDER_AVATAR_TONES = ['blue', 'violet', 'emerald', 'amber', 'rose', 'cyan'] as const;
const DEFAULT_AVATAR_SIZE = 20;
const MIN_AVATAR_SIZE = 12;
const MAX_AVATAR_SIZE = 48;
const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

/** 从实际名称提取首个文字或数字，并以固定哈希分配色系；不依赖地区、随机数或网络。 */
export function providerAvatarIdentity(name?: string | null) {
  const normalized = (name ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const initial = normalized.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? '';
  let hash = FNV_OFFSET_BASIS;
  for (const character of normalized.toLowerCase()) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, FNV_PRIME) >>> 0;
  }
  return { initial, tone: PROVIDER_AVATAR_TONES[hash % PROVIDER_AVATAR_TONES.length] };
}

/** 将组件尺寸限制在图标范围，避免异常配置撑开供应商列表。 */
export function providerAvatarSize(size?: number): number {
  if (size === undefined || !Number.isFinite(size)) {
    return DEFAULT_AVATAR_SIZE;
  }
  return Math.min(MAX_AVATAR_SIZE, Math.max(MIN_AVATAR_SIZE, Math.round(size)));
}

/** 自定义图像仅接受已上传的本地数据或对象URL，打开列表不会请求外部站点。 */
export function providerAvatarLogoSource(value?: string): string {
  const source = value?.trim() ?? '';
  if (/^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[a-z0-9+/=\s]+$/i.test(source)) {
    return source;
  }
  if (source.startsWith('blob:')) {
    return source;
  }
  return '';
}
