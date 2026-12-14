import {
  DEFAULT_LOCAL_SERVER_URL,
  DEFAULT_SETTINGS,
  MAX_TARGET_LANGUAGES,
  SUPPORTED_LANGUAGE_CODES,
} from '../constants';
import type { EngineMode, LanguageCode, Settings, SourceLanguage, ThinkingMode } from '../types';

const SUPPORTED_LANGUAGE_SET: ReadonlySet<string> = new Set(SUPPORTED_LANGUAGE_CODES);
const ENGINE_MODES: ReadonlySet<string> = new Set<EngineMode>(['chrome', 'local']);
const THINKING_MODES: ReadonlySet<string> = new Set<ThinkingMode>([
  'off',
  'grammar-only',
  'always',
]);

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

/**
 * Validates that a local server URL uses http/https, points strictly to localhost or 127.0.0.1,
 * contains no embedded credentials, and has no query string or fragment.
 */
export function isValidLocalServerUrl(url: string): boolean {
  if (typeof url !== 'string') {
    return false;
  }

  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }

  // Reject any '@' in the authority segment (including empty userinfo like http://@localhost).
  if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    return false;
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    return false;
  }

  return true;
}

/**
 * Validates and normalizes a local server URL by stripping any trailing slashes.
 * Throws if the URL violates the local-only policy.
 */
export function normalizeLocalServerUrl(url: string): string {
  if (!isValidLocalServerUrl(url)) {
    throw new Error(
      'Invalid local server URL: must use http:// or https:// with hostname localhost or 127.0.0.1 and no credentials.',
    );
  }

  const parsed = new URL(url.trim());
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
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

function sanitizeThinkingMode(value: unknown): ThinkingMode {
  if (typeof value === 'string' && THINKING_MODES.has(value)) {
    return value as ThinkingMode;
  }
  return DEFAULT_SETTINGS.thinkingMode;
}

function sanitizeLocalServerUrl(value: unknown): string {
  if (typeof value === 'string' && isValidLocalServerUrl(value)) {
    return normalizeLocalServerUrl(value);
  }
  return DEFAULT_LOCAL_SERVER_URL;
}

/**
 * Validates and normalizes raw stored settings into a complete v2 Settings object.
 */
export function sanitizeSettings(raw: unknown, uiLanguage?: string): Settings {
  const input = isPlainRecord(raw) ? raw : {};

  return {
    sourceLanguage: sanitizeSourceLanguage(input.sourceLanguage),
    targetLanguages: sanitizeTargetLanguages(input.targetLanguages),
    engineMode: sanitizeEngineMode(input.engineMode),
    localServerUrl: sanitizeLocalServerUrl(input.localServerUrl),
    localModel:
      typeof input.localModel === 'string' ? input.localModel.trim() : DEFAULT_SETTINGS.localModel,
    thinkingMode: sanitizeThinkingMode(input.thinkingMode),
    grammarEnabled:
      typeof input.grammarEnabled === 'boolean'
        ? input.grammarEnabled
        : DEFAULT_SETTINGS.grammarEnabled,
    grammarLanguage: isSupportedLanguage(input.grammarLanguage)
      ? input.grammarLanguage
      : resolveDefaultGrammarLanguage(uiLanguage),
  };
}

/**
 * Migrates v1 chrome.storage.sync keys (`sourceLanguage`, `targetLanguages`) and any existing
 * v2 keys into a complete, sanitized v2 Settings object without losing user choices.
 */
export function migrateV1Settings(raw: Record<string, unknown>, uiLanguage?: string): Settings {
  return sanitizeSettings(raw, uiLanguage);
}
