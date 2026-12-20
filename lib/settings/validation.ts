import {
  DEFAULT_LOCAL_SERVER_URL,
  DEFAULT_SETTINGS,
  MAX_TARGET_LANGUAGES,
  SUPPORTED_LANGUAGE_CODES,
} from '../constants';
import { isUiLanguage, type UiLanguage } from '../i18n';
import {
  DEFAULT_TTS_SPEED,
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
  sanitizeSupertonicVoice,
} from '../tts/languages';
import type { EngineMode, LanguageCode, Settings, SourceLanguage } from '../types';

const SUPPORTED_LANGUAGE_SET: ReadonlySet<string> = new Set(SUPPORTED_LANGUAGE_CODES);
const ENGINE_MODES: ReadonlySet<string> = new Set<EngineMode>(['chrome', 'local']);

function getBrowserUiLanguage(): string | undefined {
  if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function') {
    try {
      const lang = chrome.i18n.getUILanguage();
      if (lang) {
        return lang;
      }
    } catch {
      // Ignore environments where chrome.i18n is stubbed or throws.
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return navigator.language;
  }

  return undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Type guard checking whether an arbitrary value is one of the 10 supported LanguageCodes.
 */
export function isSupportedLanguage(value: unknown): value is LanguageCode {
  return typeof value === 'string' && SUPPORTED_LANGUAGE_SET.has(value);
}

/**
 * Resolves a BCP-47 UI language tag (e.g. 'zh-CN', 'en-US') to a supported LanguageCode,
 * defaulting to 'en' when the language is missing or unsupported.
 */
export function resolveDefaultGrammarLanguage(uiLanguage?: string): LanguageCode {
  const raw = uiLanguage !== undefined ? uiLanguage : getBrowserUiLanguage();
  if (!raw) {
    return DEFAULT_SETTINGS.grammarLanguage;
  }

  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (base && isSupportedLanguage(base)) {
    return base;
  }

  return DEFAULT_SETTINGS.grammarLanguage;
}

const ALLOWED_LOCAL_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

/**
 * Validates that a local server URL uses http/https, targets localhost or 127.0.0.1,
 * has no embedded credentials in the authority or query/hash parts, and normalizes trailing slashes.
 * Throws an Error if any rule is violated.
 */
export function assertLocalServerUrl(url: string): string {
  if (typeof url !== 'string') {
    throw new Error('Local server URL must be a string.');
  }

  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error('Local server URL must not be empty.');
  }

  // Reject any '@' in the authority segment (including empty userinfo like http://@localhost)
  // without falsely rejecting '@' in URL paths.
  if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) {
    throw new Error('Local server URL must not contain embedded credentials.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid local server URL: "${url}"`);
  }

  if (!ALLOWED_LOCAL_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Local server URL must use http: or https: protocol (received "${parsed.protocol}").`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Local server URL must not contain embedded credentials.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_LOCAL_HOSTNAMES.has(hostname)) {
    throw new Error(
      `Local server URL must target localhost or 127.0.0.1 (received "${parsed.hostname}").`,
    );
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Local server URL must not include query parameters or fragments.');
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

/**
 * Returns true when a local server URL passes `assertLocalServerUrl`.
 */
export function isValidLocalServerUrl(url: string): boolean {
  try {
    assertLocalServerUrl(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes a local server URL by stripping any trailing slashes.
 * Throws if the URL violates the local-only policy.
 */
export function normalizeLocalServerUrl(url: string): string {
  return assertLocalServerUrl(url);
}

function sanitizeUiLanguage(value: unknown): UiLanguage {
  return isUiLanguage(value) ? value : DEFAULT_SETTINGS.uiLanguage;
}

function sanitizeSourceLanguage(value: unknown): SourceLanguage {
  if (value === 'auto' || isSupportedLanguage(value)) {
    return value;
  }
  return DEFAULT_SETTINGS.sourceLanguage;
}

function sanitizeTargetLanguages(value: unknown): LanguageCode[] {
  if (!Array.isArray(value)) {
    return [...DEFAULT_SETTINGS.targetLanguages];
  }

  const seen = new Set<LanguageCode>();
  const result: LanguageCode[] = [];

  for (const item of value) {
    if (isSupportedLanguage(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
      if (result.length >= MAX_TARGET_LANGUAGES) {
        break;
      }
    }
  }

  return result.length > 0 ? result : [...DEFAULT_SETTINGS.targetLanguages];
}

function sanitizeEngineMode(value: unknown): EngineMode {
  if (typeof value === 'string' && ENGINE_MODES.has(value)) {
    return value as EngineMode;
  }
  return DEFAULT_SETTINGS.engineMode;
}

function sanitizeLocalServerUrl(value: unknown): string {
  if (typeof value === 'string' && isValidLocalServerUrl(value)) {
    return normalizeLocalServerUrl(value);
  }
  return DEFAULT_LOCAL_SERVER_URL;
}

function sanitizeTtsSpeed(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const clamped = Math.min(MAX_TTS_SPEED, Math.max(MIN_TTS_SPEED, value));
    return Math.round(clamped * 100) / 100;
  }
  return DEFAULT_TTS_SPEED;
}

/**
 * Validates and normalizes raw stored settings into a complete v2 Settings object.
 */
export function sanitizeSettings(raw: unknown, uiLanguage?: string): Settings {
  const input = isPlainRecord(raw) ? raw : {};

  return {
    uiLanguage: sanitizeUiLanguage(input.uiLanguage),
    sourceLanguage: sanitizeSourceLanguage(input.sourceLanguage),
    targetLanguages: sanitizeTargetLanguages(input.targetLanguages),
    engineMode: sanitizeEngineMode(input.engineMode),
    localServerUrl: sanitizeLocalServerUrl(input.localServerUrl),
    localModel:
      typeof input.localModel === 'string' ? input.localModel.trim() : DEFAULT_SETTINGS.localModel,
    grammarEnabled:
      typeof input.grammarEnabled === 'boolean'
        ? input.grammarEnabled
        : DEFAULT_SETTINGS.grammarEnabled,
    grammarLanguage: isSupportedLanguage(input.grammarLanguage)
      ? input.grammarLanguage
      : resolveDefaultGrammarLanguage(uiLanguage),
    ttsSpeed: sanitizeTtsSpeed(input.ttsSpeed),
    ttsVoice: sanitizeSupertonicVoice(input.ttsVoice),
  };
}

/**
 * Migrates v1 chrome.storage.local keys (`sourceLanguage`, `targetLanguages`) and any existing
 * v2 keys into a complete, sanitized v2 Settings object without losing user choices.
 */
export function migrateV1Settings(raw: Record<string, unknown>, uiLanguage?: string): Settings {
  return sanitizeSettings(raw, uiLanguage);
}
