import type { IpadicFeatures } from 'kuromoji';
import { getKuromojiTokenizer } from './tokenizer';
import { type FuriganaSegment, containsKanji } from './types';

const KANJI_CHAR_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3005]/;

/**
 * Converts Katakana characters (ァ–ヴ) to Hiragana (ぁ–ゔ).
 */
export function katakanaToHiragana(text: string): string {
  return text.replace(/[\u30A1-\u30F4]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface SurfaceRun {
  text: string;
  isKanji: boolean;
}

function splitSurfaceRuns(surface: string): SurfaceRun[] {
  const runs: SurfaceRun[] = [];
  for (const ch of surface) {
    const isKanji = KANJI_CHAR_RE.test(ch);
    const prev = runs[runs.length - 1];
    if (prev && prev.isKanji === isKanji) {
      prev.text += ch;
    } else {
      runs.push({ text: ch, isKanji });
    }
  }
  return runs;
}

/**
 * Splits a single token containing both Kanji and okurigana/kana (e.g. `食べる` / `たべる`
 * or `お気に入り` / `おきにいり`) so only Kanji runs receive hiragana readings.
 */
function alignTokenFurigana(surface: string, hiraganaReading: string): FuriganaSegment[] {
  if (!containsKanji(surface)) {
    return [{ text: surface }];
  }

  if (!hiraganaReading || hiraganaReading === '*') {
    return [{ text: surface }];
  }

  const runs = splitSurfaceRuns(surface);

  // All-kanji token (e.g. 日本語 -> にほんご, 今週 -> こんしゅう)
  if (runs.length === 1 && runs[0]!.isKanji) {
    return hiraganaReading === surface
      ? [{ text: surface }]
      : [{ text: surface, reading: hiraganaReading }];
  }

  // Mixed kanji + kana token: align kana runs against hiraganaReading to isolate kanji readings.
  const patternParts: string[] = [];
  for (const run of runs) {
    if (run.isKanji) {
      patternParts.push('(.+?)');
    } else {
      patternParts.push(escapeRegExp(katakanaToHiragana(run.text)));
    }
  }

  const match = new RegExp(`^${patternParts.join('')}$`).exec(hiraganaReading);
  if (match) {
    const segments: FuriganaSegment[] = [];
    let groupIndex = 1;
    for (const run of runs) {
      if (run.isKanji) {
        const captured = match[groupIndex++] ?? '';
        if (captured && captured !== run.text) {
          segments.push({ text: run.text, reading: captured });
        } else {
          segments.push({ text: run.text });
        }
      } else {
        segments.push({ text: run.text });
      }
    }
    return segments;
  }

  // Irregular reading where okurigana doesn't match literally: attach reading to whole token.
  return [{ text: surface, reading: hiraganaReading }];
}

function mergePlainSegments(segments: FuriganaSegment[]): FuriganaSegment[] {
  const merged: FuriganaSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && !prev.reading && !seg.reading) {
      prev.text += seg.text;
    } else {
      merged.push(seg.reading ? { text: seg.text, reading: seg.reading } : { text: seg.text });
    }
  }
  return merged;
}

/**
 * Converts Kuromoji IPADIC tokens into FuriganaSegments with okurigana stripped
 * so hiragana readings appear only over Kanji.
 */
export function buildFuriganaFromTokens(
  tokens: readonly Pick<IpadicFeatures, 'surface_form' | 'reading'>[],
  originalText?: string,
): FuriganaSegment[] {
  const rawSegments: FuriganaSegment[] = [];

  for (const tok of tokens) {
    const surface = tok.surface_form;
    if (!surface) continue;

    if (!containsKanji(surface)) {
      rawSegments.push({ text: surface });
      continue;
    }

    const rawReading = tok.reading && tok.reading !== '*' ? tok.reading : '';
    const hiraganaReading = rawReading ? katakanaToHiragana(rawReading) : '';
    rawSegments.push(...alignTokenFurigana(surface, hiraganaReading));
  }

  const merged = mergePlainSegments(rawSegments);

  if (originalText !== undefined) {
    const reconstructed = merged.map((seg) => seg.text).join('');
    if (reconstructed !== originalText) {
      return originalText ? [{ text: originalText }] : [];
    }
  }

  return merged;
}

/**
 * Tokenizes Japanese text with Kuromoji and produces FuriganaSegments.
 * Falls back to a single plain segment if text has no Kanji or Kuromoji is unavailable.
 */
export async function annotateJapaneseFurigana(text: string): Promise<FuriganaSegment[]> {
  if (!text) {
    return [];
  }
  if (!containsKanji(text)) {
    return [{ text }];
  }

  const tokenizer = await getKuromojiTokenizer();
  if (!tokenizer) {
    return [{ text }];
  }

  const tokens = tokenizer.tokenize(text);
  return buildFuriganaFromTokens(tokens, text);
}
