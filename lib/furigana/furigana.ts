import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';
import { type FuriganaSegment, KANJI_RE, containsKanji } from './types';

let kuromojiPromise: Promise<Tokenizer<IpadicFeatures>> | null = null;

async function getKuromojiTokenizer(): Promise<Tokenizer<IpadicFeatures> | null> {
  if (!kuromojiPromise) {
    const dicPath =
      typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
        ? chrome.runtime.getURL('kuromoji-dict/')
        : 'node_modules/kuromoji/dict/';
    kuromojiPromise = new Promise<Tokenizer<IpadicFeatures>>((resolve, reject) => {
      kuromoji.builder({ dicPath }).build((err, tokenizer) => {
        if (err || !tokenizer) {
          kuromojiPromise = null;
          reject(err ?? new Error('Failed to initialize kuromoji tokenizer.'));
          return;
        }
        resolve(tokenizer);
      });
    });
  }
  try {
    return await kuromojiPromise;
  } catch {
    return null;
  }
}

export const katakanaToHiragana = (text: string): string =>
  text.replace(/[\u30A1-\u30F4]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function alignTokenFurigana(surface: string, hiraganaReading: string): FuriganaSegment[] {
  if (!containsKanji(surface) || !hiraganaReading || hiraganaReading === '*') {
    return [{ text: surface }];
  }

  const runs: Array<{ text: string; isKanji: boolean }> = [];
  for (const ch of surface) {
    const isKanji = KANJI_RE.test(ch);
    const prev = runs[runs.length - 1];
    if (prev && prev.isKanji === isKanji) prev.text += ch;
    else runs.push({ text: ch, isKanji });
  }

  if (runs.length === 1 && runs[0]!.isKanji) {
    return hiraganaReading === surface ? [{ text: surface }] : [{ text: surface, reading: hiraganaReading }];
  }

  const pattern = runs
    .map((r) => (r.isKanji ? '(.+?)' : escapeRegExp(katakanaToHiragana(r.text))))
    .join('');
  const match = new RegExp(`^${pattern}$`).exec(hiraganaReading);
  if (match) {
    let groupIndex = 1;
    return runs.map((run) => {
      if (!run.isKanji) return { text: run.text };
      const captured = match[groupIndex++] ?? '';
      return captured && captured !== run.text ? { text: run.text, reading: captured } : { text: run.text };
    });
  }

  return [{ text: surface, reading: hiraganaReading }];
}

export function buildFuriganaFromTokens(
  tokens: readonly Pick<IpadicFeatures, 'surface_form' | 'reading'>[],
  originalText?: string,
): FuriganaSegment[] {
  const raw: FuriganaSegment[] = [];
  for (const tok of tokens) {
    const surface = tok.surface_form;
    if (!surface) continue;
    if (!containsKanji(surface)) {
      raw.push({ text: surface });
      continue;
    }
    const reading = tok.reading && tok.reading !== '*' ? katakanaToHiragana(tok.reading) : '';
    raw.push(...alignTokenFurigana(surface, reading));
  }

  const merged: FuriganaSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && !prev.reading && !seg.reading) prev.text += seg.text;
    else merged.push(seg.reading ? { text: seg.text, reading: seg.reading } : { text: seg.text });
  }

  if (originalText !== undefined && merged.map((s) => s.text).join('') !== originalText) {
    return originalText ? [{ text: originalText }] : [];
  }
  return merged;
}

export async function annotateJapaneseFurigana(text: string): Promise<FuriganaSegment[]> {
  if (!text) return [];
  if (!containsKanji(text)) return [{ text }];
  const tokenizer = await getKuromojiTokenizer();
  return tokenizer ? buildFuriganaFromTokens(tokenizer.tokenize(text), text) : [{ text }];
}
