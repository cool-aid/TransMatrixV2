import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Catalog,
  LOCALE_ENDONYMS,
  SUPPORTED_LOCALES,
  UI_LANGUAGES,
  getLanguageDisplayName,
  getUiLanguageOptionLabel,
  localeToLangTag,
  mapLanguageTagToLocale,
  resolveLocale,
  setActiveUiLanguage,
  subscribeActiveLocale,
  t,
  translate,
} from './index';
import { SUPPORTED_LANGUAGE_CODES } from '../constants';
import { sanitizeSettings } from '../settings';

const LOCALES_DIR = path.resolve(process.cwd(), 'public/_locales');

function loadRawCatalog(locale: string): Catalog {
  const filePath = path.join(LOCALES_DIR, locale, 'messages.json');
  return JSON.parse(readFileSync(filePath, 'utf8')) as Catalog;
}

describe('public/_locales catalogs', () => {
  const enCatalog = loadRawCatalog('en');
  const enKeys = Object.keys(enCatalog).sort();

  it('includes all required locale directories as valid JSON', () => {
    expect(SUPPORTED_LOCALES).toEqual([
      'en',
      'zh_CN',
      'zh_TW',
      'ja',
      'ko',
      'es',
      'fr',
      'de',
      'it',
      'pt_BR',
      'ru',
      'th',
    ]);
    expect(enKeys.length).toBeGreaterThan(80);
  });

  for (const locale of SUPPORTED_LOCALES) {
    it(`${locale} has 100% key parity, non-empty messages, and matching placeholders`, () => {
      const catalog = loadRawCatalog(locale);
      const keys = Object.keys(catalog).sort();
      expect(keys).toEqual(enKeys);

      for (const key of enKeys) {
        const enEntry = enCatalog[key]!;
        const entry = catalog[key]!;

        expect(typeof entry.message, `${locale}.${key} message type`).toBe('string');
        expect(entry.message.trim().length, `${locale}.${key} non-empty`).toBeGreaterThan(0);

        const enPlaceholders = Object.keys(enEntry.placeholders ?? {}).sort();
        const locPlaceholders = Object.keys(entry.placeholders ?? {}).sort();
        expect(locPlaceholders, `${locale}.${key} placeholder keys`).toEqual(enPlaceholders);

        for (const phName of enPlaceholders) {
          expect(
            entry.placeholders![phName]!.content,
            `${locale}.${key}.placeholders.${phName}`,
          ).toBe(enEntry.placeholders![phName]!.content);

          const token = `$${phName.toUpperCase()}$`;
          expect(
            entry.message.toUpperCase().includes(token),
            `${locale}.${key} message contains ${token}`,
          ).toBe(true);
        }
      }
    });
  }
});

describe('lib/i18n runtime helpers', () => {
  afterEach(() => {
    setActiveUiLanguage('auto');
    vi.unstubAllGlobals();
  });

  it('maps browser language tags to the supported locales with English fallback', () => {
    expect(mapLanguageTagToLocale('zh')).toBe('zh_CN');
    expect(mapLanguageTagToLocale('zh-CN')).toBe('zh_CN');
    expect(mapLanguageTagToLocale('zh-Hans-SG')).toBe('zh_CN');
    expect(mapLanguageTagToLocale('zh_TW')).toBe('zh_TW');
    expect(mapLanguageTagToLocale('zh-HK')).toBe('zh_TW');
    expect(mapLanguageTagToLocale('zh-Hant')).toBe('zh_TW');
    expect(mapLanguageTagToLocale('zh-Hant-MO')).toBe('zh_TW');
    expect(mapLanguageTagToLocale('pt')).toBe('pt_BR');
    expect(mapLanguageTagToLocale('pt-BR')).toBe('pt_BR');
    expect(mapLanguageTagToLocale('pt-PT')).toBe('pt_BR');
    expect(mapLanguageTagToLocale('ja-JP')).toBe('ja');
    expect(mapLanguageTagToLocale('ko-KR')).toBe('ko');
    expect(mapLanguageTagToLocale('es-MX')).toBe('es');
    expect(mapLanguageTagToLocale('fr-CA')).toBe('fr');
    expect(mapLanguageTagToLocale('de-AT')).toBe('de');
    expect(mapLanguageTagToLocale('it-CH')).toBe('it');
    expect(mapLanguageTagToLocale('ru-RU')).toBe('ru');
    expect(mapLanguageTagToLocale('th-TH')).toBe('th');
    expect(mapLanguageTagToLocale('en-GB')).toBe('en');
    expect(mapLanguageTagToLocale('nl-NL')).toBe('en');
    expect(mapLanguageTagToLocale('')).toBe('en');
    expect(mapLanguageTagToLocale(undefined)).toBe('en');
  });

  it('resolves explicit locales, auto via chrome.i18n, and falls back to navigator.language', () => {
    expect(resolveLocale('de', 'ja-JP')).toBe('de');
    expect(resolveLocale('auto', 'fr-FR')).toBe('fr');
    expect(resolveLocale('invalid', 'ko-KR')).toBe('ko');

    vi.stubGlobal('chrome', {
      i18n: { getUILanguage: () => 'es-ES' },
    });
    expect(resolveLocale('auto')).toBe('es');
    expect(localeToLangTag('zh_CN')).toBe('zh-CN');
    expect(localeToLangTag('zh_TW')).toBe('zh-TW');
    expect(localeToLangTag('pt_BR')).toBe('pt-BR');
  });

  it('performs named and positional placeholder substitution without double-expanding $', () => {
    expect(translate('en', 'targetCountActive', 2, 3)).toBe('2 / 3 active');
    expect(translate('zh_CN', 'targetCountActive', 2, 3)).toBe('2 / 3 已启用');
    expect(translate('zh_TW', 'targetCountActive', 2, 3)).toBe('2 / 3 已啟用');
    expect(translate('en', 'connectedReady', '$2 price')).toBe(
      'Connected — $2 price is loaded and ready.',
    );
    expect(translate('de', 'nonExistentKeyForFallback')).toBe('nonExistentKeyForFallback');
  });

  it('localizes all 10 language display names and preserves endonyms in switcher options', () => {
    expect(getLanguageDisplayName('ja', 'en')).toBe('Japanese');
    expect(getLanguageDisplayName('ja', 'zh_CN')).toBe('日语');
    expect(getLanguageDisplayName('zh', 'en')).toBe('Simplified Chinese');
    expect(getLanguageDisplayName('zh', 'zh_CN')).toBe('简体中文');
    expect(getLanguageDisplayName('zh', 'zh_TW')).toBe('簡體中文');
    expect(getLanguageDisplayName('zh-Hant', 'en')).toBe('Traditional Chinese');
    expect(getLanguageDisplayName('zh-Hant', 'zh_TW')).toBe('繁體中文');
    expect(getLanguageDisplayName('zh-Hant', 'zh_CN')).toBe('繁体中文');
    expect(getLanguageDisplayName('ja', 'de')).toBe('Japanisch');
    expect(getLanguageDisplayName('fr', 'ru')).toBe('Французский');
    expect(getLanguageDisplayName('th', 'th')).toBe('ไทย');

    for (const code of SUPPORTED_LANGUAGE_CODES) {
      expect(getLanguageDisplayName(code, 'en').length).toBeGreaterThan(0);
    }

    expect(UI_LANGUAGES).toEqual(['auto', ...SUPPORTED_LOCALES]);
    expect(getUiLanguageOptionLabel('auto', 'zh_CN')).toBe('自动（浏览器）');
    for (const locale of SUPPORTED_LOCALES) {
      expect(getUiLanguageOptionLabel(locale, 'ja')).toBe(LOCALE_ENDONYMS[locale]);
    }
  });

  it('notifies subscribers when active locale changes', () => {
    const listener = vi.fn();
    const unsub = subscribeActiveLocale(listener);
    setActiveUiLanguage('de');
    expect(t('copy')).toBe('Kopieren');
    expect(listener).toHaveBeenCalledWith('de');
    setActiveUiLanguage('de');
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
    setActiveUiLanguage('ja');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('sanitizes uiLanguage and defaults invalid values to auto', () => {
    expect(sanitizeSettings({ uiLanguage: 'zh_CN' }).uiLanguage).toBe('zh_CN');
    expect(sanitizeSettings({ uiLanguage: 'zh_TW' }).uiLanguage).toBe('zh_TW');
    expect(sanitizeSettings({ uiLanguage: 'pt_BR' }).uiLanguage).toBe('pt_BR');
    expect(sanitizeSettings({ uiLanguage: 'bogus' }).uiLanguage).toBe('auto');
    expect(sanitizeSettings({}).uiLanguage).toBe('auto');
  });
});
