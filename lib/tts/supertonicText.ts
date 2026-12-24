import { type SupertonicLanguageCode, isSupertonicLanguage } from './languages';

const EMOJI_RE =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F7FF}\u{1F800}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;
const CHAR_MAP: Record<string, string> = {
  '\u2011': '-', '\u2013': '-', '\u2014': '-', '\u201C': '"', '\u201D': '"',
  '\u2018': "'", '\u2019': "'", '\u00B4': "'", '`': "'",
  '_': ' ', '[': ' ', ']': ' ', '|': ' ', '/': ' ', '#': ' ', '\u2192': ' ', '\u2190': ' ',
};
const CHAR_RE = /[\u2011\u2013\u2014\u201C\u201D\u2018\u2019\u00B4`_[\]|/#\u2192\u2190]/g;
const TERMINAL_PUNCT_RE = /[.!?;:,'"')\]}…。」』】〉》›»]$/;
const SENTENCE_SPLIT_RE =
  /(?<!Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|Sr\.|Jr\.|Ph\.D\.|etc\.|e\.g\.|i\.e\.|vs\.|Inc\.|Ltd\.|Co\.|Corp\.|St\.|Ave\.|Blvd\.)(?<!\b[A-Z]\.)(?<=[.!?])\s+|(?<=[。！？])\s*/;

export function preprocessSupertonicText(rawText: string, lang: SupertonicLanguageCode): string {
  if (!isSupertonicLanguage(lang)) throw new Error(`Unsupported Supertonic 3 language: ${String(lang)}`);
  let text = rawText
    .normalize('NFKD')
    .replace(EMOJI_RE, '')
    .replace(CHAR_RE, (ch) => CHAR_MAP[ch] ?? ch)
    .replace(/[♥☆♡©\\]/g, '')
    .replaceAll('@', ' at ')
    .replaceAll('e.g.,', 'for example, ')
    .replaceAll('i.e.,', 'that is, ')
    .replace(/\s+([,.!?;:'])/g, '$1')
    .replace(/("{2,}|'{2,}|`{2,})/g, (m) => m[0]!)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (!TERMINAL_PUNCT_RE.test(text)) text += '.';
  return `<${lang}>${text}</${lang}>`;
}

export interface EncodedSupertonicText { textIds: BigInt64Array; textMask: Float32Array; length: number; }

export function encodeSupertonicText(text: string, lang: SupertonicLanguageCode, indexer: readonly number[]): EncodedSupertonicText {
  const processed = preprocessSupertonicText(text, lang);
  const len = processed.length;
  const textIds = new BigInt64Array(len);
  const textMask = new Float32Array(len).fill(1.0);
  for (let i = 0; i < len; i += 1) {
    const cp = processed.codePointAt(i) ?? 0;
    textIds[i] = BigInt(cp < indexer.length ? (indexer[cp] ?? -1) : -1);
  }
  return { textIds, textMask, length: len };
}

export function chunkSupertonicText(text: string, lang: SupertonicLanguageCode): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const maxLen = lang === 'ko' || lang === 'ja' ? 120 : 300;
  const chunks: string[] = [];

  for (const paragraph of trimmed.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean)) {
    let current = '';
    for (const sentence of paragraph.split(SENTENCE_SPLIT_RE).map((s) => s.trim()).filter(Boolean)) {
      if (sentence.length > maxLen) {
        if (current) { chunks.push(current); current = ''; }
        let rem = sentence;
        while (rem.length > maxLen) {
          let splitAt = rem.lastIndexOf(' ', maxLen);
          if (splitAt < Math.floor(maxLen * 0.4)) splitAt = maxLen;
          chunks.push(rem.slice(0, splitAt).trim());
          rem = rem.slice(splitAt).trim();
        }
        if (rem) current = rem;
        continue;
      }
      const sep = current ? (lang === 'ja' ? '' : ' ') : '';
      if (current.length + sep.length + sentence.length <= maxLen) current = `${current}${sep}${sentence}`;
      else { if (current) chunks.push(current); current = sentence; }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}
