import { searchJson } from './searchHttp';

export const OFFICIAL_SEARCH_ENDPOINT = 'https://modelghost.cn/api/public/search/codeghost';
export const OFFICIAL_SEARCH_STATUS_ENDPOINT = 'https://modelghost.cn/api/public/search/status';
export const OFFICIAL_SEARCH_ERRORS: Record<string, string> = {
  SEARCH_DISABLED: '官方搜索尚未启用，可稍后重试或使用高级设置中的自定义供应商。',
  SEARCH_NOT_CONFIGURED: '官方搜索尚未完成配置或资料库暂不可用，请稍后重试。',
  SEARCH_RATE_LIMITED: '官方搜索请求过于频繁，请稍后重试。',
  SEARCH_BUDGET_EXHAUSTED: '官方搜索共享额度已用完，可稍后重试或使用自定义供应商。',
  SEARCH_QUOTA_UNAVAILABLE: '官方搜索额度校验暂不可用，请稍后重试。',
  SEARCH_BUSY: '官方搜索正在处理较多请求，请稍后重试。',
  SEARCH_TIMEOUT: '官方搜索响应超时，请稍后重试。',
  SEARCH_UPSTREAM_UNAVAILABLE: '官方搜索暂不可用，请稍后重试。',
  SEARCH_UPSTREAM_AUTH: '官方搜索授权或额度异常，请联系管理员。',
  SEARCH_INVALID_RESPONSE: '官方搜索返回了无效结果，请联系管理员。',
  SEARCH_INVALID_REQUEST: '搜索关键词须为 1–400 字，结果条数须为 1–10。',
  SEARCH_REQUEST_TOO_LARGE: '搜索请求超过大小限制。',
  SEARCH_REQUEST_TIMEOUT: '搜索请求接收超时，请重试。',
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function officialError(code: unknown, status: number): Error {
  const known = typeof code === 'string' && Object.hasOwn(OFFICIAL_SEARCH_ERRORS, code);
  if (!known && (status === 404 || status === 405)) {
    return new Error('官网搜索服务尚未部署或接口版本不匹配，请联系管理员。');
  }
  return new Error(known ? OFFICIAL_SEARCH_ERRORS[code as string] :
    '官方搜索暂不可用（HTTP ' + status + '），请稍后重试');
}

export async function requestOfficialSearch(query: string, limit: number, signal?: AbortSignal): Promise<unknown> {
  const response = await searchJson(OFFICIAL_SEARCH_ENDPOINT, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, limit }),
  }, signal);
  const envelope = record(response.payload);
  if (!response.ok || envelope.code !== 0) {
    throw officialError(envelope.error_code, response.status);
  }
  const data = record(envelope.data);
  if (!Array.isArray(data.results)) {
    throw new Error(OFFICIAL_SEARCH_ERRORS.SEARCH_INVALID_RESPONSE);
  }
  return data;
}

export interface OfficialSearchStatus {
  ready: boolean;
  curated: boolean;
  message: string;
}

export async function fetchOfficialSearchStatus(signal?: AbortSignal): Promise<OfficialSearchStatus> {
  const response = await searchJson(OFFICIAL_SEARCH_STATUS_ENDPOINT, {
    method: 'GET', headers: { Accept: 'application/json' },
  }, signal);
  const envelope = record(response.payload);
  const data = record(envelope.data);
  if (!response.ok || envelope.code !== 0) {
    throw officialError(envelope.error_code, response.status);
  }
  const knownError = typeof data.error_code === 'string' && Object.hasOwn(OFFICIAL_SEARCH_ERRORS, data.error_code);
  const curated = data.scope === 'programming-curated';
  if (typeof data.ready !== 'boolean' || (!data.ready && !knownError) || (data.ready && data.error_code != null)) {
    throw new Error('官网搜索状态响应无效，请联系管理员');
  }
  if (!data.ready) {
    const message = curated && data.error_code === 'SEARCH_NOT_CONFIGURED'
      ? '自建编程资料库暂不可用，请稍后重试。'
      : OFFICIAL_SEARCH_ERRORS[String(data.error_code)];
    return { ready: false, curated, message };
  }
  if (!curated) return { ready: true, curated, message: '官网配置已就绪，实际可用性以搜索请求为准。' };
  const { indexed_pages: pages, active_sources: sources } = data;
  if (pages === 0 || sources === 0) {
    return { ready: false, curated, message: '资料库暂无可检索内容，请稍后重试。' };
  }
  const counts = typeof pages === 'number' && Number.isSafeInteger(pages) && pages > 0 &&
    typeof sources === 'number' && Number.isSafeInteger(sources) && sources > 0 && sources <= pages
    ? `，已收录 ${pages} 页，来自 ${sources} 个来源` : '';
  return { ready: true, curated, message: `资料库已就绪${counts}。` };
}
