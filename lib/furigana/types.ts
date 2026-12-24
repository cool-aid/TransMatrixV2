export interface FuriganaSegment {
  text: string;
  reading?: string;
}

export const KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3005]/;

export const containsKanji = (text: string): boolean => KANJI_RE.test(text);
