import type { AlignmentResult, GrammarExplanation, LanguageCode } from '../types';

export const DEFAULT_MAX_CACHE_ENTRIES = 100;

export interface SessionCacheOptions {
  maxEntries?: number;
}

export interface SessionCacheEntry {
  detectedSourceLanguage: LanguageCode | null;
  translations: Partial<Record<LanguageCode, string>>;
  alignmentResult: AlignmentResult | null;
  grammarExplanations: Record<string, GrammarExplanation>;
}

export interface SessionCacheEntryInput {
  detectedSourceLanguage?: LanguageCode | null;
  translations?: Partial<Record<LanguageCode, string>>;
  alignmentResult?: AlignmentResult | null;
  grammarExplanations?: Record<string, GrammarExplanation>;
}

function buildGrammarKey(
  targetLanguage: LanguageCode,
  explanationLanguage: LanguageCode,
): string {
  return `${targetLanguage}:${explanationLanguage}`;
}

function createEmptyEntry(): SessionCacheEntry {
  return {
    detectedSourceLanguage: null,
    translations: {},
    alignmentResult: null,
    grammarExplanations: {},
  };
}

function cloneEntry(entry: SessionCacheEntry): SessionCacheEntry {
  return {
    detectedSourceLanguage: entry.detectedSourceLanguage,
    translations: { ...entry.translations },
    alignmentResult: entry.alignmentResult,
    grammarExplanations: { ...entry.grammarExplanations },
  };
}

/**
 * In-memory per-session translation cache with LRU eviction keyed by session cache key.
 * Stores per-target translations, detected source language, alignment results, and
 * per-(targetLanguage, explanationLanguage) grammar explanations.
 */
export class SessionCache {
  private readonly entries = new Map<string, SessionCacheEntry>();
  private readonly _maxEntries: number;

  constructor(options: SessionCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    if (!Number.isInteger(maxEntries) || maxEntries < 0) {
      throw new RangeError('SessionCache maxEntries must be a non-negative integer.');
    }
    this._maxEntries = maxEntries;
  }

  get size(): number {
    return this.entries.size;
  }

  get maxEntries(): number {
    return this._maxEntries;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): SessionCacheEntry | undefined {
    const existing = this.entries.get(key);
    if (!existing) {
      return undefined;
    }

    this.touch(key, existing);
    return cloneEntry(existing);
  }

  set(key: string, input: SessionCacheEntryInput): SessionCacheEntry {
    if (this._maxEntries === 0) {
      return {
        detectedSourceLanguage: input.detectedSourceLanguage ?? null,
        translations: { ...input.translations },
        alignmentResult: input.alignmentResult ?? null,
        grammarExplanations: { ...input.grammarExplanations },
      };
    }

    const entry = this.getOrCreateMutable(key);
    if (input.detectedSourceLanguage !== undefined) {
      entry.detectedSourceLanguage = input.detectedSourceLanguage;
    }
    if (input.translations !== undefined) {
      entry.translations = { ...entry.translations, ...input.translations };
    }
    if (input.alignmentResult !== undefined) {
      entry.alignmentResult = input.alignmentResult;
    }
    if (input.grammarExplanations !== undefined) {
      entry.grammarExplanations = {
        ...entry.grammarExplanations,
        ...input.grammarExplanations,
      };
    }

    return cloneEntry(entry);
  }

  setDetectedSourceLanguage(key: string, language: LanguageCode | null): void {
    if (this._maxEntries === 0) {
      return;
    }
    const entry = this.getOrCreateMutable(key);
    entry.detectedSourceLanguage = language;
  }

  setTranslation(key: string, targetLanguage: LanguageCode, translation: string): void {
    if (this._maxEntries === 0) {
      return;
    }
    const entry = this.getOrCreateMutable(key);
    entry.translations[targetLanguage] = translation;
  }

  getTranslation(key: string, targetLanguage: LanguageCode): string | undefined {
    const existing = this.entries.get(key);
    if (!existing) {
      return undefined;
    }
    this.touch(key, existing);
    return existing.translations[targetLanguage];
  }

  setAlignmentResult(key: string, alignmentResult: AlignmentResult | null): void {
    if (this._maxEntries === 0) {
      return;
    }
    const entry = this.getOrCreateMutable(key);
    entry.alignmentResult = alignmentResult;
  }

  getAlignmentResult(key: string): AlignmentResult | null | undefined {
    const existing = this.entries.get(key);
    if (!existing) {
      return undefined;
    }
    this.touch(key, existing);
    return existing.alignmentResult;
  }

  setGrammarExplanation(key: string, explanation: GrammarExplanation): void {
    if (this._maxEntries === 0) {
      return;
    }
    const entry = this.getOrCreateMutable(key);
    const grammarKey = buildGrammarKey(
      explanation.targetLanguage,
      explanation.explanationLanguage,
    );
    entry.grammarExplanations[grammarKey] = explanation;
  }

  getGrammarExplanation(
    key: string,
    targetLanguage: LanguageCode,
    explanationLanguage: LanguageCode,
  ): GrammarExplanation | undefined {
    const existing = this.entries.get(key);
    if (!existing) {
      return undefined;
    }
    this.touch(key, existing);
    return existing.grammarExplanations[buildGrammarKey(targetLanguage, explanationLanguage)];
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  entriesSnapshot(): Array<[string, SessionCacheEntry]> {
    return Array.from(this.entries.entries(), ([key, entry]) => [key, cloneEntry(entry)]);
  }

  loadSnapshot(snapshot: unknown): void {
    if (!Array.isArray(snapshot) || this._maxEntries === 0) {
      return;
    }

    for (const item of snapshot) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [key, rawEntry] = item;
      if (typeof key !== 'string' || !key || !rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      if (this.entries.has(key)) {
        continue;
      }
      const entry = rawEntry as Partial<SessionCacheEntry>;
      this.set(key, {
        detectedSourceLanguage: entry.detectedSourceLanguage ?? null,
        translations:
          entry.translations && typeof entry.translations === 'object'
            ? entry.translations
            : {},
        alignmentResult: entry.alignmentResult ?? null,
        grammarExplanations:
          entry.grammarExplanations && typeof entry.grammarExplanations === 'object'
            ? entry.grammarExplanations
            : {},
      });
    }
  }

  private touch(key: string, entry: SessionCacheEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private getOrCreateMutable(key: string): SessionCacheEntry {
    const existing = this.entries.get(key);
    if (existing) {
      this.touch(key, existing);
      return existing;
    }

    if (this.entries.size >= this._maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    const created = createEmptyEntry();
    this.entries.set(key, created);
    return created;
  }
}
