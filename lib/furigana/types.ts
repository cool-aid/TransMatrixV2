/**
 * A contiguous piece of Japanese text with an optional hiragana reading (furigana).
 * Concatenating `text` across all segments always reproduces the exact original string.
 */
export interface FuriganaSegment {
  text: string;
  reading?: string;
}

const KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3005]/;

/**
 * Returns true if the given string contains at least one Kanji character
 * (including CJK Unified Ideographs, Extension A, Compatibility Ideographs, or `々`).
 */
export function containsKanji(text: string): boolean {
  return KANJI_RE.test(text);
}
