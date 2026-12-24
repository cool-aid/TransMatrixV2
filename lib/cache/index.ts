import { MAX_SELECTION_LENGTH } from '../constants';
import type { AlignmentResult, GrammarExplanation, LanguageCode, SourceLanguage } from '../types';

export const DEFAULT_MAX_CACHE_ENTRIES = 100;

export interface TruncatedSelection { text: string; wasTruncated: boolean; originalLength: number; }
export interface SessionCacheKeyParams { text: string; sourceLanguage: SourceLanguage; targetLanguages: readonly LanguageCode[]; engineKey: string; }
export interface SessionCacheOptions { maxEntries?: number; }
export interface SessionCacheEntry {
  detectedSourceLanguage: LanguageCode | null;
  translations: Partial<Record<LanguageCode, string>>;
  alignmentResult: AlignmentResult | null;
  grammarExplanations: Record<string, GrammarExplanation>;
}
export type SessionCacheEntryInput = Partial<SessionCacheEntry>;

export const normalizeSelectionText = (text: string): string => text.replace(/\r\n?/g, '\n').trim();

export function truncateSelection(text: string): TruncatedSelection {
  const normalized = normalizeSelectionText(text);
  const originalLength = normalized.length;
  if (originalLength <= MAX_SELECTION_LENGTH) return { text: normalized, wasTruncated: false, originalLength };
  let end = MAX_SELECTION_LENGTH;
  const last = normalized.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: normalized.slice(0, end), wasTruncated: true, originalLength };
}

export const buildSessionCacheKey = (p: SessionCacheKeyParams): string =>
  JSON.stringify([p.engineKey, p.sourceLanguage, [...p.targetLanguages], normalizeSelectionText(p.text)]);

const grammarKey = (src: LanguageCode, exp: LanguageCode): string => `${src}:${exp}`;
const cloneEntry = (e: SessionCacheEntry): SessionCacheEntry => ({
  detectedSourceLanguage: e.detectedSourceLanguage,
  translations: { ...e.translations },
  alignmentResult: e.alignmentResult,
  grammarExplanations: { ...e.grammarExplanations },
});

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

  get size(): number { return this.entries.size; }
  get maxEntries(): number { return this._maxEntries; }
  has(key: string): boolean { return this.entries.has(key); }
  delete(key: string): boolean { return this.entries.delete(key); }
  clear(): void { this.entries.clear(); }
  get(key: string): SessionCacheEntry | undefined { const e = this.peek(key); return e ? cloneEntry(e) : undefined; }
  getTranslation(key: string, target: LanguageCode): string | undefined { return this.peek(key)?.translations[target]; }
  getAlignmentResult(key: string): AlignmentResult | null | undefined { return this.peek(key)?.alignmentResult; }
  getGrammarExplanation(key: string, src: LanguageCode, exp: LanguageCode): GrammarExplanation | undefined {
    return this.peek(key)?.grammarExplanations[grammarKey(src, exp)];
  }
  setDetectedSourceLanguage(key: string, lang: LanguageCode | null): void { this.mutate(key, (e) => { e.detectedSourceLanguage = lang; }); }
  setTranslation(key: string, target: LanguageCode, text: string): void { this.mutate(key, (e) => { e.translations[target] = text; }); }
  setAlignmentResult(key: string, res: AlignmentResult | null): void { this.mutate(key, (e) => { e.alignmentResult = res; }); }
  setGrammarExplanation(key: string, exp: GrammarExplanation): void {
    this.mutate(key, (e) => { e.grammarExplanations[grammarKey(exp.sourceLanguage, exp.explanationLanguage)] = exp; });
  }
  entriesSnapshot(): Array<[string, SessionCacheEntry]> { return Array.from(this.entries.entries(), ([k, v]) => [k, cloneEntry(v)]); }

  set(key: string, input: SessionCacheEntryInput): SessionCacheEntry {
    if (this._maxEntries === 0) {
      return {
        detectedSourceLanguage: input.detectedSourceLanguage ?? null,
        translations: { ...input.translations },
        alignmentResult: input.alignmentResult ?? null,
        grammarExplanations: { ...input.grammarExplanations },
      };
    }
    let result!: SessionCacheEntry;
    this.mutate(key, (e) => {
      if (input.detectedSourceLanguage !== undefined) e.detectedSourceLanguage = input.detectedSourceLanguage;
      if (input.translations !== undefined) e.translations = { ...e.translations, ...input.translations };
      if (input.alignmentResult !== undefined) e.alignmentResult = input.alignmentResult;
      if (input.grammarExplanations !== undefined) e.grammarExplanations = { ...e.grammarExplanations, ...input.grammarExplanations };
      result = cloneEntry(e);
    });
    return result;
  }

  loadSnapshot(snapshot: unknown): void {
    if (!Array.isArray(snapshot) || this._maxEntries === 0) return;
    for (const item of snapshot) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [key, raw] = item;
      if (typeof key !== 'string' || !key || !raw || typeof raw !== 'object' || this.entries.has(key)) continue;
      const e = raw as Partial<SessionCacheEntry>;
      this.set(key, {
        detectedSourceLanguage: e.detectedSourceLanguage ?? null,
        translations: e.translations && typeof e.translations === 'object' ? e.translations : {},
        alignmentResult: e.alignmentResult ?? null,
        grammarExplanations: e.grammarExplanations && typeof e.grammarExplanations === 'object' ? e.grammarExplanations : {},
      });
    }
  }

  private peek(key: string): SessionCacheEntry | undefined {
    const existing = this.entries.get(key);
    if (!existing) return undefined;
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  private mutate(key: string, fn: (entry: SessionCacheEntry) => void): void {
    if (this._maxEntries === 0) return;
    let entry = this.peek(key);
    if (!entry) {
      if (this.entries.size >= this._maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
      entry = { detectedSourceLanguage: null, translations: {}, alignmentResult: null, grammarExplanations: {} };
      this.entries.set(key, entry);
    }
    fn(entry);
  }
}
