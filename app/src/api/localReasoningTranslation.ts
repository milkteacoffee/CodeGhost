import type { ReasoningLanguage } from './reasoningLanguage';

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
type Detector = { detect(text: string): Promise<Array<{ detectedLanguage: string; confidence: number }>>; destroy(): void };
type Translator = { translate(text: string): Promise<string>; destroy(): void };
type LanguagePair = { sourceLanguage: string; targetLanguage: string };
type TranslationRuntime = {
  LanguageDetector?: { availability(): Promise<Availability>; create(): Promise<Detector> };
  Translator?: { availability(pair: LanguagePair): Promise<Availability>; create(pair: LanguagePair): Promise<Translator> };
};

const PROSE_BLOCK = /^[\p{L}\p{N} ,.!?;:()，。！？；：（）“”‘’'’-]+$/u;
const SOURCE_LITERAL = /(?:\b[\w-]+\.[\w-]+\b|[\\/`<>{}\[\]_=@$#|]|(?:^|\s)--?\w|^\s*(?:git|npm|pnpm|yarn|cargo|node|python|curl|cd)\s)/iu;

/** Translate prose blocks when a runtime and its language packs are already available. */
export async function translateReasoningLocally(text: string, language: ReasoningLanguage,
  signal: AbortSignal, runtime = globalThis as TranslationRuntime): Promise<string | undefined> {
  if (language === 'auto' || text.length > 16_000 || !runtime.LanguageDetector || !runtime.Translator) return;
  const parts = text.split(/(\r?\n[\t \r]*\r?\n)/);
  const prose: number[] = [];
  let fence: string | undefined;
  for (let index = 0; index < parts.length; index += 2) {
    const block = parts[index];
    const wasFenced = Boolean(fence);
    let hasFence = false;
    for (const line of block.split('\n')) {
      const marker = /^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (!marker) continue;
      hasFence = true;
      if (!fence) fence = marker[1];
      else if (fence[0] === marker[1][0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    }
    if (!wasFenced && !hasFence && /^\p{L}/u.test(block) && block.length >= 20
      && PROSE_BLOCK.test(block) && !SOURCE_LITERAL.test(block)) prose.push(index);
  }
  if (!prose.length || prose.length > 80 || await runtime.LanguageDetector.availability() !== 'available') return;
  signal.throwIfAborted();
  const detector = await runtime.LanguageDetector.create();
  const translators = new Map<string, Translator>();
  try {
    let changed = false;
    for (const index of prose) {
      signal.throwIfAborted();
      const best = (await detector.detect(parts[index]))[0];
      if (!best || best.confidence < 0.65 || best.detectedLanguage === language ||
        (best.detectedLanguage === 'zh' && language === 'zh-Hans')) continue;
      const sourceLanguage = best.detectedLanguage;
      let translator = translators.get(sourceLanguage);
      if (!translator) {
        const pair = { sourceLanguage, targetLanguage: language };
        if (await runtime.Translator.availability(pair) !== 'available') continue;
        signal.throwIfAborted();
        translator = await runtime.Translator.create(pair);
        translators.set(sourceLanguage, translator);
      }
      const translated = await translator.translate(parts[index]);
      signal.throwIfAborted();
      if (translated.trim() && translated !== parts[index]) { parts[index] = translated; changed = true; }
    }
    if (changed) return parts.join('');
  } finally {
    detector.destroy();
    for (const translator of translators.values()) translator.destroy();
  }
}
