import { persistentStorage } from './persistentKv';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { isTauri } from './keyring';
import { CURRENT_VERSION } from '@generated/version-history';

const CONFIG_URL = 'https://modelghost.cn/api/public/client-config/codeghost';
const AUTO_CHECK_KEY = 'codeghost.update.auto-check.v1';
export const FALLBACK_CLIENT_VERSION = CURRENT_VERSION;

export interface CodeGhostRelease {
  channel: string;
  version: string;
  published: boolean;
  downloadUrl: string;
  sha256: string;
  releasedAt: string;
  format: 'portable-exe';
  signed: false;
  /** 官网声明，须等原生下载回执才能展示为已验签。 */
  manifestProof?: { signature: string; sourceCommit: string };
}

export interface CodeGhostClientConfig {
  product: 'codeghost';
  docsUrl: string;
  changelogUrl: string;
  supportUrl: string;
  privacyUrl: string;
  release: CodeGhostRelease;
}

type PublicEnvelope = { code?: number; data?: unknown };

function asHttpsUrl(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.startsWith('https://')) throw new Error(`官网返回了无效的 ${field}`);
  return value;
}

export function compareVersions(left: string, right: string): number {
  const normalize = (value: string) => {
    const match = /^v?(\d+\.\d+\.\d+(?:\.\d+)?)(?:-[a-z0-9.-]+)?$/i.exec(value.trim());
    if (!match) throw new Error('版本号格式无效，请重新检查官网版本');
    const parts = match[1].split('.').map(Number);
    if (parts.some(part => !Number.isSafeInteger(part) || part > 0xffffffff)) throw new Error('版本号超出支持范围');
    return parts;
  };
  const leftParts = normalize(left);
  const rightParts = normalize(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    if ((leftParts[index] ?? 0) !== (rightParts[index] ?? 0)) return (leftParts[index] ?? 0) > (rightParts[index] ?? 0) ? 1 : -1;
  }
  return 0;
}

export function getAutoUpdateCheck(): boolean {
  try { return persistentStorage.getItem(AUTO_CHECK_KEY) !== 'false'; } catch { return true; }
}

export function setAutoUpdateCheck(enabled: boolean): void {
  try { persistentStorage.setItem(AUTO_CHECK_KEY, String(enabled)); } catch { /* 无存储环境时保留默认值 */ }
}

export async function getCurrentClientVersion(): Promise<string> {
  return CURRENT_VERSION;
}

export async function fetchCodeGhostClientConfig(): Promise<CodeGhostClientConfig> {
  const options = {
    method: 'GET',
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(20000),
    redirect: 'error' as const,
    maxRedirections: 0,
    connectTimeout: 15000,
  };
  const response = await (isTauri() ? nativeFetch : globalThis.fetch)(CONFIG_URL, options);
  if (!response.ok) throw new Error(`检查更新失败（HTTP ${response.status}）`);
  const envelope = await response.json() as PublicEnvelope;
  if (!envelope || typeof envelope !== 'object' || envelope.code !== 0 || !envelope.data || typeof envelope.data !== 'object') {
    throw new Error('官网版本信息响应无效，请稍后重试');
  }
  const raw = (envelope.data ?? envelope) as Record<string, unknown>;
  if (raw.product !== 'codeghost') throw new Error('官网返回了错误的产品配置');
  const release = raw.release as Record<string, unknown> | undefined;
  if (!release || typeof release.version !== 'string' || !release.version.trim()) throw new Error('官网缺少有效版本号');
  const published = release.published === true;
  const downloadUrl = published ? asHttpsUrl(release.download_url, '下载地址') : '';
  const sha256 = typeof release.sha256 === 'string' ? release.sha256.toLowerCase() : '';
  compareVersions(release.version, CURRENT_VERSION);
  if (published && (downloadUrl !== 'https://modelghost.cn/downloads/CodeGhost.exe' || release.channel !== 'preview' || release.format !== 'portable-exe' || release.signed !== false)) throw new Error('官网发布信息不符合 Windows 免安装包更新要求');
  if (published && !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('官网发布包缺少有效 SHA-256');
  const proof = release.manifest_signature as Record<string, unknown> | undefined;
  let manifestProof: CodeGhostRelease['manifestProof'];
  if (published && proof !== undefined) {
    if (!proof || typeof proof.signature !== 'string' || !/^[a-f0-9]{128}$/.test(proof.signature)
      || typeof proof.source_commit !== 'string' || !/^[a-f0-9]{40}$/.test(proof.source_commit)
      || proof.target !== 'windows-x86_64') throw new Error('官网发布清单签名格式无效');
    manifestProof = { signature: proof.signature, sourceCommit: proof.source_commit };
  }
  return {
    product: 'codeghost',
    docsUrl: asHttpsUrl(raw.docs_url, '文档地址'),
    changelogUrl: asHttpsUrl(raw.changelog_url, '更新日志地址'),
    supportUrl: asHttpsUrl(raw.support_url, '支持地址'),
    privacyUrl: asHttpsUrl(raw.privacy_url, '隐私地址'),
    release: {
      channel: typeof release.channel === 'string' ? release.channel : 'preview',
      version: release.version.trim(),
      published,
      downloadUrl,
      sha256,
      releasedAt: typeof release.released_at === 'string' ? release.released_at : '',
      format: 'portable-exe',
      signed: false,
      ...(manifestProof && { manifestProof }),
    },
  };
}

export async function checkForCodeGhostUpdate() {
  const [currentVersion, config] = await Promise.all([getCurrentClientVersion(), fetchCodeGhostClientConfig()]);
  return {
    currentVersion,
    config,
    updateAvailable: config.release.published && compareVersions(config.release.version, currentVersion) > 0,
  };
}
