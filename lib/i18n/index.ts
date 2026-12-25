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
import th from '../../public/_locales/th/messages.json';
import zhCN from '../../public/_locales/zh_CN/messages.json';
import zhTW from '../../public/_locales/zh_TW/messages.json';

export type Locale = 'en' | 'zh_CN' | 'zh_TW' | 'ja' | 'ko' | 'es' | 'fr' | 'de' | 'it' | 'pt_BR' | 'ru' | 'th';
export type UiLanguage = 'auto' | Locale;
export type MessageKey = keyof typeof en;
export type Substitution = string | number;
export interface CatalogPlaceholder { content: string; example?: string; }
export interface CatalogEntry { message: string; description?: string; placeholders?: Record<string, CatalogPlaceholder>; }
export type Catalog = Record<string, CatalogEntry>;

export const DEFAULT_LOCALE: Locale = 'en';
export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'zh_CN', 'zh_TW', 'ja', 'ko', 'es', 'fr', 'de', 'it', 'pt_BR', 'ru', 'th'] as const;
export const UI_LANGUAGES: readonly UiLanguage[] = ['auto', ...SUPPORTED_LOCALES] as const;

export const LOCALE_ENDONYMS: Readonly<Record<Locale, string>> = {
  en: 'English', zh_CN: '简体中文', zh_TW: '繁體中文', ja: '日本語', ko: '한국어', es: 'Español',
  fr: 'Français', de: 'Deutsch', it: 'Italiano', pt_BR: 'Português (Brasil)', ru: 'Русский', th: 'ไทย',
};

export const CATALOGS: Readonly<Record<Locale, Catalog>> = {
  en, zh_CN: zhCN, zh_TW: zhTW, ja, ko, es, fr, de, it, pt_BR: ptBR, ru, th,
};

const LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);
export const isLocale = (value: unknown): value is Locale => typeof value === 'string' && LOCALE_SET.has(value);
export const isUiLanguage = (value: unknown): value is UiLanguage => value === 'auto' || isLocale(value);

export function getBrowserLanguageTag(): string | undefined {
  try {
    const lang = typeof chrome !== 'undefined' ? chrome.i18n?.getUILanguage?.() : undefined;
    if (typeof lang === 'string' && lang) return lang;
  } catch { /* ignore */ }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') return navigator.language || undefined;
  } catch { /* ignore */ }
  return undefined;
}

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo']);

export function mapLanguageTagToLocale(tag: string | null | undefined): Locale {
  if (typeof tag !== 'string') return DEFAULT_LOCALE;
  const parts = tag.trim().toLowerCase().replace(/_/g, '-').split('-');
  const base = parts[0];
  if (base === 'zh') {
    return parts.slice(1).some((part) => TRADITIONAL_CHINESE_SUBTAGS.has(part)) ? 'zh_TW' : 'zh_CN';
  }
  if (base === 'pt') return 'pt_BR';
  return base && isLocale(base) ? base : DEFAULT_LOCALE;
}

export const resolveLocale = (uiLanguage: unknown, browserTag?: string): Locale =>
  isLocale(uiLanguage) ? uiLanguage : mapLanguageTagToLocale(browserTag ?? getBrowserLanguageTag());

export const localeToLangTag = (locale: Locale): string => locale.replace('_', '-');

function applySubstitutions(entry: CatalogEntry, substitutions: readonly Substitution[]): string {
  const subs = substitutions.map(String);
  const lowerPh = new Map<string, CatalogPlaceholder>(
    Object.entries(entry.placeholders ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return entry.message.replace(
    /\$\$|\$([A-Za-z0-9_@]+)\$|\$(\d)/g,
    (match, named: string | undefined, digit: string | undefined) => {
      if (match === '$$') return '$';
      if (named !== undefined) {
        const ph = lowerPh.get(named.toLowerCase());
        return ph ? ph.content.replace(/\$(\d)/g, (_m, d: string) => subs[Number(d) - 1] ?? '') : match;
      }
      return digit !== undefined ? (subs[Number(digit) - 1] ?? '') : match;
    },
  );
}

export function translate(locale: Locale, key: MessageKey | string, ...substitutions: Substitution[]): string {
  const entry = CATALOGS[locale]?.[key] ?? CATALOGS[DEFAULT_LOCALE][key];
  return entry?.message ? applySubstitutions(entry, substitutions) : String(key);
}

let activeUiLanguage: UiLanguage = 'auto';
const localeListeners = new Set<(locale: Locale) => void>();

export const getActiveLocale = (): Locale => resolveLocale(activeUiLanguage);

export function setActiveUiLanguage(uiLanguage: unknown): Locale {
  const previous = getActiveLocale();
  activeUiLanguage = isUiLanguage(uiLanguage) ? uiLanguage : 'auto';
  const next = getActiveLocale();
  if (next !== previous) {
    for (const listener of [...localeListeners]) {
      try { listener(next); } catch { /* ignore */ }
    }
  }
  return next;
}

export function subscribeActiveLocale(listener: (locale: Locale) => void): () => void {
  localeListeners.add(listener);
  return () => { localeListeners.delete(listener); };
}

export const t = (key: MessageKey, ...substitutions: Substitution[]): string =>
  translate(getActiveLocale(), key, ...substitutions);

const LANGUAGE_NAME_KEYS: Readonly<Record<LanguageCode, MessageKey>> = {
  zh: 'langZh', 'zh-Hant': 'langZhHant', en: 'langEn', fr: 'langFr', de: 'langDe', it: 'langIt',
  ja: 'langJa', ko: 'langKo', pt: 'langPt', ru: 'langRu', es: 'langEs', th: 'langTh',
};

export function getLanguageDisplayName(code: LanguageCode, locale: Locale = getActiveLocale()): string {
  const key = LANGUAGE_NAME_KEYS[code];
  return key ? translate(locale, key) : String(code).toUpperCase();
}

export const getUiLanguageOptionLabel = (uiLanguage: UiLanguage, locale: Locale = getActiveLocale()): string =>
  uiLanguage === 'auto' ? translate(locale, 'uiLanguageAuto') : LOCALE_ENDONYMS[uiLanguage];
