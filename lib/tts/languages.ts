import type { LanguageCode } from '../types';

/**
 * TransMatrix languages natively supported by Supertonic 3 (`Supertone/supertonic-3`).
 * Supertonic 3 supports 31 languages in total, covering 9 of TransMatrix's 10 languages.
 * Mandarin Chinese (`zh`) is not supported by the official Supertonic 3 checkpoint and
 * fails over to the Chrome Extension `chrome.tts` API.
 */
export type SupertonicLanguageCode =
  | 'en'
  | 'fr'
  | 'de'
  | 'it'
  | 'ja'
  | 'ko'
  | 'pt'
  | 'ru'
  | 'es';

/** Languages that fail over to the Chrome Extension `chrome.tts` API. */
export type ChromeTtsFallbackLanguageCode = 'zh';

/** All languages that can be spoken by `TtsClient`. */
export type TtsLanguageCode = SupertonicLanguageCode | ChromeTtsFallbackLanguageCode;

export type SupertonicVoiceId =
  | 'F1'
  | 'F2'
  | 'F3'
  | 'F4'
  | 'F5'
  | 'M1'
  | 'M2'
  | 'M3'
  | 'M4'
  | 'M5';

export interface SupertonicLanguageInfo {
  readonly code: SupertonicLanguageCode;
  readonly name: string;
}

export interface SupertonicVoiceOption {
  readonly id: SupertonicVoiceId;
  readonly label: string;
}

export const SUPERTONIC_HF_BASE_URL =
  'https://huggingface.co/Supertone/supertonic-3/resolve/main';

export const SUPERTONIC_MODEL_ID = 'supertonic-3' as const;

/** Approximate combined download size in megabytes for ONNX weights, configs, and voice styles. */
export const SUPERTONIC_APPROX_SIZE_MB = 401;

export const SUPERTONIC_SAMPLE_RATE = 44100;

export const DEFAULT_SUPERTONIC_STEPS = 5;

export const SUPERTONIC_LANGUAGES: readonly SupertonicLanguageInfo[] = [
  { code: 'en', name: 'English' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'es', name: 'Spanish' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ru', name: 'Russian' },
] as const;

export const SUPERTONIC_LANGUAGE_CODES: readonly SupertonicLanguageCode[] =
  SUPERTONIC_LANGUAGES.map((l) => l.code);

const SUPERTONIC_LANGUAGE_SET = new Set<string>(SUPERTONIC_LANGUAGE_CODES);

export const SUPERTONIC_VOICES: readonly SupertonicVoiceOption[] = [
  { id: 'F1', label: 'Female 1 (F1)' },
  { id: 'F2', label: 'Female 2 (F2)' },
  { id: 'F3', label: 'Female 3 (F3)' },
  { id: 'F4', label: 'Female 4 (F4)' },
  { id: 'F5', label: 'Female 5 (F5)' },
  { id: 'M1', label: 'Male 1 (M1)' },
  { id: 'M2', label: 'Male 2 (M2)' },
  { id: 'M3', label: 'Male 3 (M3)' },
  { id: 'M4', label: 'Male 4 (M4)' },
  { id: 'M5', label: 'Male 5 (M5)' },
] as const;

export const SUPERTONIC_VOICE_IDS: readonly SupertonicVoiceId[] = SUPERTONIC_VOICES.map(
  (v) => v.id,
);

const SUPERTONIC_VOICE_SET = new Set<string>(SUPERTONIC_VOICE_IDS);

export const DEFAULT_TTS_VOICE: SupertonicVoiceId = 'F1';
export const DEFAULT_TTS_SPEED = 1.0;
export const MIN_TTS_SPEED = 0.5;
export const MAX_TTS_SPEED = 2.0;

export const TTS_SPEED_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0.75, label: '0.75×' },
  { value: 0.9, label: '0.9×' },
  { value: 1.0, label: '1.0× (Normal)' },
  { value: 1.15, label: '1.15×' },
  { value: 1.25, label: '1.25×' },
  { value: 1.5, label: '1.5×' },
] as const;

export function isSupertonicLanguage(value: unknown): value is SupertonicLanguageCode {
  return typeof value === 'string' && SUPERTONIC_LANGUAGE_SET.has(value);
}

export function isChromeTtsFallbackLanguage(
  value: unknown,
): value is ChromeTtsFallbackLanguageCode {
  return value === 'zh';
}

export function isSupertonicVoice(value: unknown): value is SupertonicVoiceId {
  return typeof value === 'string' && SUPERTONIC_VOICE_SET.has(value);
}

export function sanitizeSupertonicVoice(value: unknown): SupertonicVoiceId {
  return isSupertonicVoice(value) ? value : DEFAULT_TTS_VOICE;
}

/**
 * Returns true when audio playback is available for `language`:
 * - Chinese (`zh`) is always available via the Chrome Extension `chrome.tts` API failover.
 * - Supertonic 3 languages require the on-device Supertonic 3 model to be installed.
 */
export function isInstalledAudioLanguage(
  language: LanguageCode | null | undefined,
  modelInstalled: boolean,
): language is TtsLanguageCode {
  if (!language) {
    return false;
  }
  if (isChromeTtsFallbackLanguage(language)) {
    return true;
  }
  if (!modelInstalled) {
    return false;
  }
  return isSupertonicLanguage(language);
}

const FRENCH_HINT_RE =
  /\b(le|la|les|des|une|est|dans|pour|avec|vous|nous|c'est|très|être|mais|pas)\b/i;
const FRENCH_ACCENT_RE = /[àâæçéèêëîïôœùûüÿ]/i;
const SPANISH_HINT_RE =
  /\b(el|los|las|una|que|para|con|por|como|pero|más|está|son|del|todo)\b/i;
const SPANISH_ACCENT_RE = /[áéíóúñ¿¡]/i;
const GERMAN_HINT_RE =
  /\b(der|die|das|und|ist|nicht|ein|eine|ich|sie|wir|mit|auf|für|auch|aber)\b/i;
const GERMAN_ACCENT_RE = /[äöüß]/i;
const PORTUGUESE_HINT_RE =
  /\b(não|para|com|uma|que|por|como|mais|está|são|dos|das|isso|você)\b/i;
const PORTUGUESE_ACCENT_RE = /[ãõçáéíóúâêô]/i;
const ITALIAN_HINT_RE =
  /\b(che|non|per|una|sono|della|delle|degli|questo|questa|anche|come|tutto|molto)\b/i;

/**
 * Lightweight script & lexical heuristic for selecting a speech language when
 * reading arbitrary host-page text directly from the floating pill.
 */
export function detectSpeechLanguageHeuristic(text: string): LanguageCode {
  const sample = text.slice(0, 500);
  if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(sample)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(sample)) return 'zh';
  if (/[\u0400-\u04ff]/.test(sample)) return 'ru';

  if (/[ß]/i.test(sample)) return 'de';
  if (/[ãõ]/i.test(sample)) return 'pt';
  if (/[ñ¿¡]/i.test(sample)) return 'es';
  if (/[œæ]/i.test(sample)) return 'fr';

  const frenchHits = (sample.match(new RegExp(FRENCH_HINT_RE.source, 'gi')) ?? []).length;
  const spanishHits = (sample.match(new RegExp(SPANISH_HINT_RE.source, 'gi')) ?? []).length;
  const germanHits = (sample.match(new RegExp(GERMAN_HINT_RE.source, 'gi')) ?? []).length;
  const portugueseHits = (sample.match(new RegExp(PORTUGUESE_HINT_RE.source, 'gi')) ?? []).length;
  const italianHits = (sample.match(new RegExp(ITALIAN_HINT_RE.source, 'gi')) ?? []).length;

  const scores: Array<{ lang: SupertonicLanguageCode; score: number }> = [
    { lang: 'de', score: germanHits + (GERMAN_ACCENT_RE.test(sample) ? 1 : 0) },
    { lang: 'pt', score: portugueseHits + (PORTUGUESE_ACCENT_RE.test(sample) ? 0.5 : 0) },
    { lang: 'es', score: spanishHits + (SPANISH_ACCENT_RE.test(sample) ? 0.5 : 0) },
    { lang: 'fr', score: frenchHits + (FRENCH_ACCENT_RE.test(sample) ? 0.5 : 0) },
    { lang: 'it', score: italianHits },
  ];

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  if (top && top.score >= 2) {
    return top.lang;
  }

  if (/[çàèùêîôû]/i.test(sample)) return 'fr';
  if (/[äöü]/i.test(sample)) return 'de';

  return 'en';
}
