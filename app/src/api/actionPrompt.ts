export interface PromptAction { label: string; value: string; variant: 'primary' | 'ghost' }
export interface ActionPrompt { type: 'action_prompt'; question: string; actions: PromptAction[] }
export interface ActionPromptRecord extends ActionPrompt { id: string; status: 'pending' | 'answered' | 'cancelled'; selected?: string }
export function actionPromptText(prompt: ActionPromptRecord): string {
  const selected = prompt.status === 'answered' ? prompt.actions.find(action => action.value === prompt.selected)?.label : undefined;
  return `Agent提问：${prompt.question}\n${selected ? '用户选择了：' + selected : '未回答或已取消'}\n该选择仅为回答，不提供额外执行权限。`;
}
const bounded = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
  && !Array.from(value).some(character => { const code = character.charCodeAt(0); return code < 9 || code > 10 && code < 32; });

/** 仅标准工具参数生成卡片；不从普通正文、代码或HTML推测可执行操作。 */
export function parseActionPrompt(value: unknown): ActionPrompt {
  const row = value as Partial<ActionPrompt> | null;
  if (!row || !bounded(row.question, 1200) || !Array.isArray(row.actions) || row.actions.length < 1 || row.actions.length > 6) throw new Error('提问格式无效，需要问题和1–6个选项');
  const seen = new Set<string>();
  const actions = row.actions.map(action => {
    if (!action || !bounded(action.label, 80) || !bounded(action.value, 160) || seen.has(action.value)
      || action.variant !== undefined && !['primary', 'ghost'].includes(action.variant)) throw new Error('提问选项无效或重复');
    seen.add(action.value);
    return { label: action.label, value: action.value, variant: action.variant ?? 'ghost' };
  });
  return { type: 'action_prompt', question: row.question!, actions };
}

/** 历史卡片只保存选择事实，不恢复等待回调或任何执行授权。 */
export function restoreActionPrompt(value: unknown): ActionPromptRecord | undefined {
  if (value === undefined) return;
  const row = value as Partial<ActionPromptRecord>, prompt = parseActionPrompt(value);
  if (!bounded(row.id, 256) || !['pending', 'answered', 'cancelled'].includes(row.status ?? '')
    || row.status === 'answered' && !prompt.actions.some(action => action.value === row.selected)) throw new Error('提问记录无效');
  return { ...prompt, id: row.id!, status: row.status === 'answered' ? 'answered' : 'cancelled', selected: row.status === 'answered' ? row.selected : undefined };
}

/** 选项只回传回答；不会把yes、全部允许等文字转换为工具或预算授权。 */
export async function executeActionPrompt(value: unknown, request?: (prompt: ActionPrompt) => Promise<string | undefined>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prompt = parseActionPrompt(value);
  if (!request) return { success: false, error: '当前宿主未接入交互提问，请用普通对话询问；不能默认确认' };
  let cancel: (() => void) | undefined;
  let selected: string | undefined;
  try {
    selected = await Promise.race([Promise.resolve().then(() => { signal?.throwIfAborted(); return request(prompt); }), new Promise<never>((_, reject) => {
      cancel = () => reject(signal?.reason ?? new DOMException('已取消', 'AbortError'));
      signal?.addEventListener('abort', cancel, { once: true });
    })]);
    signal?.throwIfAborted();
  } finally { if (cancel) signal?.removeEventListener('abort', cancel); }
  const action = prompt.actions.find(item => item.value === selected);
  return action ? { success: true, changed: false, result: { type: 'action_prompt_answer', question: prompt.question, value: action.value,
    label: action.label, text: `用户选择了：${action.label}`, authorization: 'answer-only' } }
    : { success: false, error: '用户尚未回答或本次提问已取消，不能视为同意' };
}
