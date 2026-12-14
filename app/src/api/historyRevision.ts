let revision: string | undefined;
let baseSnapshot: string | undefined;

/** 仅由已载入的会话快照或本客户端成功提交回执推进，不由任意后台检索推进。 */
export function rememberHistoryRevision(value: unknown): void {
  const candidate = (value as { historyStore?: { revision?: unknown } })?.historyStore?.revision;
  if (typeof candidate === 'string' && /^[a-f0-9]{64}$/.test(candidate)) revision = candidate;
  if (value && typeof value === 'object' && ['work', 'code'].some(key => Array.isArray((value as Record<string, unknown>)[key]))) baseSnapshot = JSON.stringify(value);
}

/** 已成功写入的本地快照用于三方比较，不能以后台读取悄悄推进版本。 */
export function rememberSavedHistory(raw: string, receipt: unknown): void {
  rememberHistoryRevision(receipt);
  baseSnapshot = withHistoryRevision(raw);
}
export function historyBaseSnapshot(): string | undefined { return baseSnapshot; }

/** 发送队列使用本客户端最近一次成功提交版本，外部并发写入由原生CAS拒绝。 */
export function withHistoryRevision(raw: string): string {
  if (!revision) return raw;
  const value = JSON.parse(raw);
  return JSON.stringify({ ...value, historyStore: { revision } });
}
