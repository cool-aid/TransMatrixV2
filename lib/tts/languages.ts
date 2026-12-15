import type { LanguageCode } from '../types';

/**
 * Languages supported by MeloTTS ONNX packages.
 */
export type MeloLanguageCode = 'en' | 'zh' | 'ja' | 'ko' | 'fr' | 'es';

export interface MeloLanguagePackageInfo {
  readonly code: MeloLanguageCode;
  readonly name: string;
  /** Subdirectory name under `MiaoMint/MeloTTS-ONNX/onnx_exports/`. */
  readonly remoteFolder: string;
  /** Approximate download size in megabytes for UI display. */
  readonly approxSizeMb: number;
  readonly sampleRate: number;
}

export const MELO_HF_BASE_URL =
  'https://huggingface.co/MiaoMint/MeloTTS-ONNX/resolve/main/onnx_exports';

export const MELO_LANGUAGES: readonly MeloLanguagePackageInfo[] = [
  { code: 'en', name: 'English', remoteFolder: 'en_newest', approxSizeMb: 167, sampleRate: 44100 },
  { code: 'zh', name: 'Chinese', remoteFolder: 'zh', approxSizeMb: 169, sampleRate: 44100 },
  { code: 'ja', name: 'Japanese', remoteFolder: 'ja', approxSizeMb: 163, sampleRate: 44100 },
  { code: 'ko', name: 'Korean', remoteFolder: 'ko', approxSizeMb: 163, sampleRate: 44100 },
  { code: 'fr', name: 'French', remoteFolder: 'fr', approxSizeMb: 163, sampleRate: 44100 },
  { code: 'es', name: 'Spanish', remoteFolder: 'es', approxSizeMb: 163, sampleRate: 44100 },
] as const;

export const MELO_LANGUAGE_CODES: readonly MeloLanguageCode[] = MELO_LANGUAGES.map((l) => l.code);

const MELO_LANGUAGE_MAP = new Map<string, MeloLanguagePackageInfo>(
  MELO_LANGUAGES.map((info) => [info.code, info]),
);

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

export function isMeloLanguage(value: unknown): value is MeloLanguageCode {
  return typeof value === 'string' && MELO_LANGUAGE_MAP.has(value);
}

export function getMeloLanguageInfo(code: MeloLanguageCode): MeloLanguagePackageInfo {
  const info = MELO_LANGUAGE_MAP.get(code);
  if (!info) {
    throw new Error(`Unsupported MeloTTS language: ${String(code)}`);
  }
  return info;
}

export function sanitizeInstalledMeloLanguages(raw: unknown): MeloLanguageCode[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<MeloLanguageCode>();
  const result: MeloLanguageCode[] = [];
  for (const item of raw) {
    if (isMeloLanguage(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

/**
 * Returns true ONLY when the language has a MeloTTS package currently installed.
 */
export function isInstalledAudioLanguage(
  language: LanguageCode | null | undefined,
  installedLanguages: readonly MeloLanguageCode[],
): language is MeloLanguageCode {
  if (!language || !isMeloLanguage(language)) {
    return false;
  }
  return installedLanguages.includes(language);
}

const FRENCH_HINT_RE = /\b(le|la|les|des|une|est|dans|pour|avec|vous|nous|c'est|très|être|mais|pas)\b/i;
const FRENCH_ACCENT_RE = /[àâæçéèêëîïôœùûüÿ]/i;
const SPANISH_HINT_RE = /\b(el|los|las|una|que|para|con|por|como|pero|más|está|son|del|todo)\b/i;
const SPANISH_ACCENT_RE = /[áéíóúñ¿¡]/i;

/**
 * Lightweight script & lexical heuristic for selecting a MeloTTS language when
 * reading arbitrary host-page text directly from the floating pill.
 */
export function detectSpeechLanguageHeuristic(text: string): MeloLanguageCode {
  const sample = text.slice(0, 500);
  if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(sample)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(sample)) return 'zh';

  const hasSpanishMarks = SPANISH_ACCENT_RE.test(sample);
  const hasFrenchMarks = FRENCH_ACCENT_RE.test(sample);
  if (/[ñ¿¡]/i.test(sample)) return 'es';
  if (/[çœæàèùêîôû]/i.test(sample)) return 'fr';

  const frenchHits = (sample.match(new RegExp(FRENCH_HINT_RE.source, 'gi')) ?? []).length;
  const spanishHits = (sample.match(new RegExp(SPANISH_HINT_RE.source, 'gi')) ?? []).length;

  if (spanishHits >= 2 || (hasSpanishMarks && spanishHits >= 1 && spanishHits >= frenchHits)) {
    return 'es';
  }
  if (frenchHits >= 2 || (hasFrenchMarks && frenchHits >= 1)) {
    return 'fr';
  }
  return 'en';
}
