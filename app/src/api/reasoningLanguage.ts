import { persistentStorage, subscribePersistence } from './persistentKv';

export const REASONING_LANGUAGES = {
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  auto: '跟随本轮请求',
} as const;

export type ReasoningLanguage = keyof typeof REASONING_LANGUAGES;
const KEY = 'codeghost.reasoning-language.v1';
const listeners = new Set<() => void>();
const OLD_GUIDANCE = '不要输出冗长的内部思维过程；只给用户必要的结论、证据和下一步。';

export function normalizeReasoningLanguage(value: unknown): ReasoningLanguage {
  return typeof value === 'string' && Object.hasOwn(REASONING_LANGUAGES, value)
    ? value as ReasoningLanguage : 'zh-Hans';
}

export function getReasoningLanguage(): ReasoningLanguage {
  return normalizeReasoningLanguage(persistentStorage.getItem(KEY));
}

export function setReasoningLanguage(value: ReasoningLanguage) {
  persistentStorage.setItem(KEY, normalizeReasoningLanguage(value));
  for (const listener of listeners) listener();
}

export function subscribeReasoningLanguage(listener: () => void) {
  listeners.add(listener);
  const unsubscribe = subscribePersistence(listener);
  return () => { listeners.delete(listener); unsubscribe(); };
}

export function localizeReasoningPrompt(prompt: string, language: ReasoningLanguage): string {
  const name = language === 'auto' ? '本轮用户请求所用的语言' : REASONING_LANGUAGES[language];
  const instruction = `供用户查看的简短思考摘要使用${name}。正文遵循用户要求。`;
  if (prompt.includes(OLD_GUIDANCE)) {
    return prompt.replace(OLD_GUIDANCE, instruction + ' 答复只给必要结论、证据和下一步。');
  }
  return prompt ? `${prompt}\n\n${instruction}` : instruction;
}
