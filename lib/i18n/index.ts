import type { LanguageCode } from '../types';
import de from '../../public/_locales/de/messages.json';
import en from '../../public/_locales/en/messages.json';
import es from '../../public/_locales/es/messages.json';
import fr from '../../public/_locales/fr/messages.json';
import it from '../../public/_locales/it/messages.json';
import ja from '../../public/_locales/ja/messages.json';
import ko from '../../public/_locales/ko/messages.json';
import ptBR from '../../public/_locales/pt_BR/messages.json';
import ru from '../../public/_locales/ru/messages.json';
import zhCN from '../../public/_locales/zh_CN/messages.json';

/**
 * Chrome `_locales` directory names supported by the TransMatrix UI.
 */
export type Locale = 'en' | 'zh_CN' | 'ja' | 'ko' | 'es' | 'fr' | 'de' | 'it' | 'pt_BR' | 'ru';

/**
 * Persisted UI language preference. `'auto'` follows the browser UI language.
 */
export type UiLanguage = 'auto' | Locale;

export interface CatalogPlaceholder {
  content: string;
  example?: string;
}

export interface CatalogEntry {
  message: string;
  description?: string;
  placeholders?: Record<string, CatalogPlaceholder>;
}

export type Catalog = Record<string, CatalogEntry>;

/** Every message key defined in the English source catalog. */
export type MessageKey = keyof typeof en;

export type Substitution = string | number;

export const DEFAULT_LOCALE: Locale = 'en';

export const SUPPORTED_LOCALES: readonly Locale[] = [
  'en',
  'zh_CN',
  'ja',
  'ko',
  'es',
  'fr',
  'de',
  'it',
  'pt_BR',
  'ru',
] as const;

export const UI_LANGUAGES: readonly UiLanguage[] = ['auto', ...SUPPORTED_LOCALES] as const;

/** Native endonyms shown in the UI language switcher (never translated). */
export const LOCALE_ENDONYMS: Readonly<Record<Locale, string>> = {
  en: 'English',
  zh_CN: '简体中文',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
  pt_BR: 'Português (Brasil)',
  ru: 'Русский',
};

export const CATALOGS: Readonly<Record<Locale, Catalog>> = {
  en,
  zh_CN: zhCN,
  ja,
  ko,
  es,
  fr,
  de,
  it,
  pt_BR: ptBR,
  ru,
};

const LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && LOCALE_SET.has(value);
}

export function isUiLanguage(value: unknown): value is UiLanguage {
  return value === 'auto' || isLocale(value);
}

/**
 * Reads the browser UI language from `chrome.i18n.getUILanguage()` with a
 * `navigator.language` fallback.
 */
export function getBrowserLanguageTag(): string | undefined {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function') {
      const lang = chrome.i18n.getUILanguage();
      if (typeof lang === 'string' && lang) {
        return lang;
      }
    }
  } catch {
    // Ignore environments where chrome.i18n is stubbed or throws.
  }

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      return navigator.language || undefined;
    }
  } catch {
    // Ignore missing navigator.
  }

  return undefined;
}

/**
 * Maps a BCP-47 / Chrome language tag (e.g. `zh-Hans-CN`, `pt`, `de-AT`) to a supported Locale,
 * falling back to English.
 */
export function mapLanguageTagToLocale(tag: string | null | undefined): Locale {
  if (typeof tag !== 'string') return DEFAULT_LOCALE;
  const normalized = tag.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return DEFAULT_LOCALE;

  const base = normalized.split('-')[0];
  switch (base) {
    case 'zh':
      return 'zh_CN';
    case 'pt':
      return 'pt_BR';
    case 'ja':
    case 'ko':
    case 'es':
    case 'fr':
    case 'de':
    case 'it':
    case 'ru':
    case 'en':
      return base;
    default:
      return DEFAULT_LOCALE;
  }
}

/**
 * Resolves a UI language preference to a concrete Locale. `'auto'` (or any invalid value)
 * follows `browserTag`, or the detected browser UI language when omitted.
 */
export function resolveLocale(uiLanguage: unknown, browserTag?: string): Locale {
  if (isLocale(uiLanguage)) {
    return uiLanguage;
  }
  return mapLanguageTagToLocale(browserTag ?? getBrowserLanguageTag());
}

/** Converts a Chrome locale directory name into a BCP-47 tag for `lang` attributes. */
export function localeToLangTag(locale: Locale): string {
  return locale.replace('_', '-');
}

function applySubstitutions(entry: CatalogEntry, substitutions: readonly Substitution[]): string {
  const subs = substitutions.map((value) => String(value));
  const resolvePositional = (text: string): string =>
    text.replace(/\$(\d)/g, (_match, digit: string) => subs[Number(digit) - 1] ?? '');

  const placeholders = entry.placeholders ?? {};
  const lowerPlaceholders = new Map<string, CatalogPlaceholder>();
  for (const [name, value] of Object.entries(placeholders)) {
    lowerPlaceholders.set(name.toLowerCase(), value);
  }

  // Single pass so substituted user content (which may contain `$`) is never re-expanded.
  return entry.message.replace(
    /\$\$|\$([A-Za-z0-9_@]+)\$|\$(\d)/g,
    (match, named: string | undefined, digit: string | undefined) => {
      if (match === '$$') return '$';
      if (named !== undefined) {
        const placeholder = lowerPlaceholders.get(named.toLowerCase());
        return placeholder ? resolvePositional(placeholder.content) : match;
      }
      if (digit !== undefined) {
        return subs[Number(digit) - 1] ?? '';
      }
      return match;
    },
  );
}

/**
 * Formats `key` in `locale`, applying Chrome-style `$1`/`$NAME$` substitutions.
 * Falls back to English, then to the key itself.
 */
export function translate(
  locale: Locale,
  key: MessageKey | string,
  ...substitutions: Substitution[]
): string {
  const entry = CATALOGS[locale]?.[key] ?? CATALOGS[DEFAULT_LOCALE][key];
  if (!entry || typeof entry.message !== 'string' || entry.message.length === 0) {
    return String(key);
  }
  return applySubstitutions(entry, substitutions);
}

let activeUiLanguage: UiLanguage = 'auto';
const localeListeners = new Set<(locale: Locale) => void>();

/** Returns the locale currently used by `t()` (resolving `'auto'` live). */
export function getActiveLocale(): Locale {
  return resolveLocale(activeUiLanguage);
}

export function getActiveUiLanguage(): UiLanguage {
  return activeUiLanguage;
}

/**
 * Sets the UI language preference used by `t()` in this JS context and returns the resolved
 * locale. Notifies locale listeners only when the resolved locale changes.
 */
export function setActiveUiLanguage(uiLanguage: unknown): Locale {
  const previous = getActiveLocale();
  activeUiLanguage = isUiLanguage(uiLanguage) ? uiLanguage : 'auto';
  const next = getActiveLocale();
  if (next !== previous) {
    for (const listener of [...localeListeners]) {
      try {
        listener(next);
      } catch {
        // Ignore listener failures.
      }
    }
  }
  return next;
}

export function subscribeActiveLocale(listener: (locale: Locale) => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

/** Formats `key` in the active UI locale. */
export function t(key: MessageKey, ...substitutions: Substitution[]): string {
  return translate(getActiveLocale(), key, ...substitutions);
}

const LANGUAGE_NAME_KEYS: Readonly<Record<LanguageCode, MessageKey>> = {
  zh: 'langZh',
  en: 'langEn',
  fr: 'langFr',
  de: 'langDe',
  it: 'langIt',
  ja: 'langJa',
  ko: 'langKo',
  pt: 'langPt',
  ru: 'langRu',
  es: 'langEs',
};

/**
 * Returns the user-facing display name of a translation language in `locale` (defaults to the
 * active UI locale). Never use this for LLM prompts; those must stay in English.
 */
export function getLanguageDisplayName(code: LanguageCode, locale: Locale = getActiveLocale()): string {
  const key = LANGUAGE_NAME_KEYS[code];
  return key ? translate(locale, key) : String(code).toUpperCase();
}

/** Label for a UI language switcher option. */
export function getUiLanguageOptionLabel(uiLanguage: UiLanguage, locale: Locale = getActiveLocale()): string {
  return uiLanguage === 'auto' ? translate(locale, 'uiLanguageAuto') : LOCALE_ENDONYMS[uiLanguage];
}
