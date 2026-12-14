import { describe, expect, it } from 'vitest';
import { MAX_SELECTION_LENGTH } from '../constants';
import type { AlignmentResult, GrammarExplanation } from '../types';
import {
  buildSessionCacheKey,
  DEFAULT_MAX_CACHE_ENTRIES,
  normalizeSelectionText,
  SessionCache,
  truncateSelection,
} from './index';

describe('lib/cache selection & keys', () => {
  it('normalizes and truncates selections at MAX_SELECTION_LENGTH', () => {
    expect(normalizeSelectionText('  hello\r\nworld\r!  ')).toBe('hello\nworld\n!');

    const short = truncateSelection('  hello world  ');
    expect(short).toEqual({
      text: 'hello world',
      wasTruncated: false,
      originalLength: 11,
    });

    const exact = truncateSelection('a'.repeat(MAX_SELECTION_LENGTH));
    expect(exact).toEqual({
      text: 'a'.repeat(MAX_SELECTION_LENGTH),
      wasTruncated: false,
      originalLength: MAX_SELECTION_LENGTH,
    });

    const over = truncateSelection(`  ${'x'.repeat(MAX_SELECTION_LENGTH + 50)}  `);
    expect(over.wasTruncated).toBe(true);
    expect(over.originalLength).toBe(MAX_SELECTION_LENGTH + 50);
    expect(over.text.length).toBe(MAX_SELECTION_LENGTH);
  });

  it('avoids splitting a trailing UTF-16 surrogate pair when truncating', () => {
    const emoji = '😀'; // 2 UTF-16 code units
    const input = 'a'.repeat(MAX_SELECTION_LENGTH - 1) + emoji + 'z';
    const result = truncateSelection(input);

    expect(result.wasTruncated).toBe(true);
    expect(result.text.length).toBe(MAX_SELECTION_LENGTH - 1);
    expect(result.text).toBe('a'.repeat(MAX_SELECTION_LENGTH - 1));
  });

  it('builds deterministic, order-sensitive, collision-free session cache keys', () => {
    const k1 = buildSessionCacheKey({
      text: '  hello\r\nworld  ',
      sourceLanguage: 'auto',
      targetLanguages: ['zh', 'ja'],
      engineKey: 'chrome',
    });
    const k2 = buildSessionCacheKey({
      text: 'hello\nworld',
      sourceLanguage: 'auto',
      targetLanguages: ['zh', 'ja'],
      engineKey: 'chrome',
    });
    const kReordered = buildSessionCacheKey({
      text: 'hello\nworld',
      sourceLanguage: 'auto',
      targetLanguages: ['ja', 'zh'],
      engineKey: 'chrome',
    });
    const kSubset = buildSessionCacheKey({
      text: 'hello\nworld',
      sourceLanguage: 'auto',
      targetLanguages: ['zh'],
      engineKey: 'chrome',
    });
    const kEngine = buildSessionCacheKey({
      text: 'hello\nworld',
      sourceLanguage: 'auto',
      targetLanguages: ['zh', 'ja'],
      engineKey: 'local:qwen3.5-4b',
    });
    const kSource = buildSessionCacheKey({
      text: 'hello\nworld',
      sourceLanguage: 'en',
      targetLanguages: ['zh', 'ja'],
      engineKey: 'chrome',
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(kReordered);
    expect(k1).not.toBe(kSubset);
    expect(k1).not.toBe(kEngine);
    expect(k1).not.toBe(kSource);

    // Delimiter collision check
    const delimA = buildSessionCacheKey({
      text: 'a:b',
      sourceLanguage: 'en',
      targetLanguages: ['zh'],
      engineKey: 'local:model',
    });
    const delimB = buildSessionCacheKey({
      text: 'b',
      sourceLanguage: 'en',
      targetLanguages: ['zh'],
      engineKey: 'local:model:a',
    });
    expect(delimA).not.toBe(delimB);
  });
});

describe('lib/cache SessionCache', () => {
  it('stores and retrieves translations, detected language, alignment, and grammar explanations', () => {
    const cache = new SessionCache();
    expect(cache.maxEntries).toBe(DEFAULT_MAX_CACHE_ENTRIES);

    const key = buildSessionCacheKey({
      text: 'Good morning',
      sourceLanguage: 'auto',
      targetLanguages: ['zh', 'ja'],
      engineKey: 'chrome',
    });

    const alignment: AlignmentResult = {
      groups: [{ groupId: 1, phrases: { source: 'Good morning', zh: '早上好' } }],
      rows: {
        source: { rowKey: 'source', spans: [{ groupId: 1, start: 0, end: 12, text: 'Good morning' }] },
        zh: { rowKey: 'zh', spans: [{ groupId: 1, start: 0, end: 3, text: '早上好' }] },
        ja: null,
      },
    };

    const grammarEn: GrammarExplanation = {
      targetLanguage: 'zh',
      explanationLanguage: 'en',
      points: [{ title: 'Greeting', explanation: 'Standard morning greeting', examples: [] }],
    };
    const grammarJa: GrammarExplanation = {
      targetLanguage: 'zh',
      explanationLanguage: 'ja',
      points: [{ title: '挨拶', explanation: '朝の挨拶表現', examples: [] }],
    };

    cache.setDetectedSourceLanguage(key, 'en');
    cache.setTranslation(key, 'zh', '早上好');
    cache.setTranslation(key, 'ja', 'おはようございます');
    cache.setAlignmentResult(key, alignment);
    cache.setGrammarExplanation(key, grammarEn);
    cache.setGrammarExplanation(key, grammarJa);

    expect(cache.size).toBe(1);
    expect(cache.getTranslation(key, 'zh')).toBe('早上好');
    expect(cache.getTranslation(key, 'ja')).toBe('おはようございます');
    expect(cache.getTranslation(key, 'ko')).toBeUndefined();
    expect(cache.getAlignmentResult(key)).toEqual(alignment);
    expect(cache.getGrammarExplanation(key, 'zh', 'en')).toEqual(grammarEn);
    expect(cache.getGrammarExplanation(key, 'zh', 'ja')).toEqual(grammarJa);
    expect(cache.getGrammarExplanation(key, 'ja', 'en')).toBeUndefined();

    const entry = cache.get(key);
    expect(entry?.detectedSourceLanguage).toBe('en');
    expect(entry?.translations).toEqual({ zh: '早上好', ja: 'おはようございます' });

    // Defensive copy check
    if (entry) {
      entry.translations.zh = 'MUTATED';
    }
    expect(cache.getTranslation(key, 'zh')).toBe('早上好');
  });

  it('evicts least recently used entries when maxEntries is reached', () => {
    const cache = new SessionCache({ maxEntries: 2 });

    cache.setTranslation('k1', 'zh', '一');
    cache.setTranslation('k2', 'zh', '二');
    // Touch k1 so k2 becomes least recently used
    expect(cache.getTranslation('k1', 'zh')).toBe('一');

    cache.setTranslation('k3', 'zh', '三');

    expect(cache.size).toBe(2);
    expect(cache.has('k1')).toBe(true);
    expect(cache.has('k2')).toBe(false);
    expect(cache.has('k3')).toBe(true);
  });

  it('supports set(), delete(), clear(), and maxEntries validation', () => {
    expect(() => new SessionCache({ maxEntries: -1 })).toThrow(RangeError);
    expect(() => new SessionCache({ maxEntries: 1.5 })).toThrow(RangeError);

    const zeroCache = new SessionCache({ maxEntries: 0 });
    zeroCache.setTranslation('k1', 'zh', '一');
    expect(zeroCache.size).toBe(0);

    const cache = new SessionCache({ maxEntries: 5 });
    cache.set('k1', { detectedSourceLanguage: 'en', translations: { fr: 'Bonjour' } });
    expect(cache.has('k1')).toBe(true);
    expect(cache.delete('k1')).toBe(true);
    expect(cache.has('k1')).toBe(false);

    cache.set('k2', { translations: { es: 'Hola' } });
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
