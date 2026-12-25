import type { LanguageCode } from '../types';

export type SupertonicLanguageCode = 'en' | 'fr' | 'de' | 'it' | 'ja' | 'ko' | 'pt' | 'ru' | 'es';
export type ChromeTtsFallbackLanguageCode = 'zh' | 'zh-Hant' | 'th';
export type TtsLanguageCode = SupertonicLanguageCode | ChromeTtsFallbackLanguageCode;
export type SupertonicVoiceId = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'M1' | 'M2' | 'M3' | 'M4' | 'M5';
export interface SupertonicLanguageInfo { readonly code: SupertonicLanguageCode; readonly name: string; }
export interface SupertonicVoiceOption { readonly id: SupertonicVoiceId; readonly label: string; }

export const SUPERTONIC_HF_BASE_URL = 'https://huggingface.co/Supertone/supertonic-3/resolve/main';
export const SUPERTONIC_MODEL_ID = 'supertonic-3' as const;
export const SUPERTONIC_APPROX_SIZE_MB = 401;
export const SUPERTONIC_SAMPLE_RATE = 44100;
export const DEFAULT_SUPERTONIC_STEPS = 5;

export const SUPERTONIC_LANGUAGES: readonly SupertonicLanguageInfo[] = [
  { code: 'en', name: 'English' }, { code: 'ja', name: 'Japanese' }, { code: 'ko', name: 'Korean' },
  { code: 'fr', name: 'French' }, { code: 'de', name: 'German' }, { code: 'es', name: 'Spanish' },
  { code: 'it', name: 'Italian' }, { code: 'pt', name: 'Portuguese' }, { code: 'ru', name: 'Russian' },
];
export const SUPERTONIC_LANGUAGE_CODES: readonly SupertonicLanguageCode[] = SUPERTONIC_LANGUAGES.map((l) => l.code);
const SUPERTONIC_LANGUAGE_SET = new Set<string>(SUPERTONIC_LANGUAGE_CODES);

export const SUPERTONIC_VOICE_IDS: readonly SupertonicVoiceId[] = [
  'F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5',
];
export const SUPERTONIC_VOICES: readonly SupertonicVoiceOption[] = SUPERTONIC_VOICE_IDS.map((id) => ({
  id,
  label: `${id[0] === 'F' ? 'Female' : 'Male'} ${id.slice(1)} (${id})`,
}));
const SUPERTONIC_VOICE_SET = new Set<string>(SUPERTONIC_VOICE_IDS);

export const DEFAULT_TTS_VOICE: SupertonicVoiceId = 'F1';
export const DEFAULT_TTS_SPEED = 1.0;
export const MIN_TTS_SPEED = 0.5;
export const MAX_TTS_SPEED = 2.0;

export const TTS_SPEED_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0.75, label: '0.75×' }, { value: 0.9, label: '0.9×' }, { value: 1.0, label: '1.0× (Normal)' },
  { value: 1.15, label: '1.15×' }, { value: 1.25, label: '1.25×' }, { value: 1.5, label: '1.5×' },
];

export const isSupertonicLanguage = (v: unknown): v is SupertonicLanguageCode =>
  typeof v === 'string' && SUPERTONIC_LANGUAGE_SET.has(v);
export const isChromeTtsFallbackLanguage = (v: unknown): v is ChromeTtsFallbackLanguageCode =>
  v === 'zh' || v === 'zh-Hant' || v === 'th';
export const isSupertonicVoice = (v: unknown): v is SupertonicVoiceId =>
  typeof v === 'string' && SUPERTONIC_VOICE_SET.has(v);
export const sanitizeSupertonicVoice = (v: unknown): SupertonicVoiceId =>
  isSupertonicVoice(v) ? v : DEFAULT_TTS_VOICE;
export const isInstalledAudioLanguage = (
  language: LanguageCode | null | undefined,
  modelInstalled: boolean,
): language is TtsLanguageCode =>
  Boolean(language) && (isChromeTtsFallbackLanguage(language) || (modelInstalled && isSupertonicLanguage(language)));

const SCRIPT_RULES: ReadonlyArray<[RegExp, LanguageCode]> = [
  [/[\u3040-\u30ff]/, 'ja'], [/[\uac00-\ud7af\u1100-\u11ff]/, 'ko'],
  [/[\u4e00-\u9fff]/, 'zh'], [/[\u0e00-\u0e7f]/, 'th'], [/[\u0400-\u04ff]/, 'ru'],
  [/[ß]/i, 'de'], [/[ãõ]/i, 'pt'], [/[ñ¿¡]/i, 'es'], [/[œæ]/i, 'fr'],
];

const LEXICAL_RULES: ReadonlyArray<[SupertonicLanguageCode, RegExp, RegExp | null, number]> = [
  ['de', /\b(der|die|das|und|ist|nicht|ein|eine|ich|sie|wir|mit|auf|für|auch|aber)\b/gi, /[äöüß]/i, 1],
  ['pt', /\b(não|para|com|uma|que|por|como|mais|está|são|dos|das|isso|você)\b/gi, /[ãõçáéíóúâêô]/i, 0.5],
  ['es', /\b(el|los|las|una|que|para|con|por|como|pero|más|está|son|del|todo)\b/gi, /[áéíóúñ¿¡]/i, 0.5],
  ['fr', /\b(le|la|les|des|une|est|dans|pour|avec|vous|nous|c'est|très|être|mais|pas)\b/gi, /[àâæçéèêëîïôœùûüÿ]/i, 0.5],
  ['it', /\b(che|non|per|una|sono|della|delle|degli|questo|questa|anche|come|tutto|molto)\b/gi, null, 0],
];

export function detectSpeechLanguageHeuristic(text: string): LanguageCode {
  const sample = text.slice(0, 500);
  for (const [re, lang] of SCRIPT_RULES) if (re.test(sample)) return lang;

  let bestLang: SupertonicLanguageCode = 'en';
  let bestScore = 0;
  for (const [lang, words, accent, bonus] of LEXICAL_RULES) {
    const score = (sample.match(words)?.length ?? 0) + (accent?.test(sample) ? bonus : 0);
    if (score > bestScore) { bestScore = score; bestLang = lang; }
  }
  if (bestScore >= 2) return bestLang;
  if (/[çàèùêîôû]/i.test(sample)) return 'fr';
  return /[äöü]/i.test(sample) ? 'de' : 'en';
}
