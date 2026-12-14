import { useState } from 'react';

const choices = new Map<string, boolean>();
const MAX_CHOICES = 256;

/** UI-only有界缓存：仅稳定身份可跨重挂恢复，正文和模型上下文不受影响。 */
export function useExecutionDisclosure(defaultOpen: boolean, lifecycle: string, identity?: string) {
  const key = JSON.stringify([identity ?? null, lifecycle]);
  const [choice, setChoice] = useState<{ key: string; open: boolean }>();
  const open = choice?.key === key ? choice.open : identity && choices.has(key) ? choices.get(key)! : defaultOpen;
  return [open, (value: boolean) => {
    if (identity) {
      choices.delete(key); choices.set(key, value);
      if (choices.size > MAX_CHOICES) choices.delete(choices.keys().next().value!);
    }
    setChoice({ key, open: value });
  }] as const;
}
