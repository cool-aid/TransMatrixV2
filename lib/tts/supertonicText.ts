import { type SupertonicLanguageCode, isSupertonicLanguage } from './languages';

const EMOJI_PATTERN =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;

const CHAR_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['\u2013', '-'],
  ['\u2011', '-'],
  ['\u2014', '-'],
  ['_', ' '],
  ['\u201C', '"'],
  ['\u201D', '"'],
  ['\u2018', "'"],
  ['\u2019', "'"],
  ['\u00B4', "'"],
  ['`', "'"],
  ['[', ' '],
  [']', ' '],
  ['|', ' '],
  ['/', ' '],
  ['#', ' '],
  ['\u2192', ' '],
  ['\u2190', ' '],
];

const EXPR_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['@', ' at '],
  ['e.g.,', 'for example, '],
  ['i.e.,', 'that is, '],
];

const TERMINAL_PUNCT_RE = /[.!?;:,'"')\]}…。」』】〉》›»]$/;

/**
 * Normalizes raw input text according to the official Supertonic 3 UnicodeProcessor
 * pipeline and wraps it in `<lang>...</lang>` tags.
 */
export function preprocessSupertonicText(rawText: string, lang: SupertonicLanguageCode): string {
  if (!isSupertonicLanguage(lang)) {
    throw new Error(`Unsupported Supertonic 3 language: ${String(lang)}`);
  }

  let text = rawText.normalize('NFKD');

  text = text.replace(EMOJI_PATTERN, '');

  for (const [from, to] of CHAR_REPLACEMENTS) {
    text = text.replaceAll(from, to);
  }

  text = text.replace(/[♥☆♡©\\]/g, '');

  for (const [from, to] of EXPR_REPLACEMENTS) {
    text = text.replaceAll(from, to);
  }

  // Fix spacing around punctuation (handling multiple spaces left by removed symbols/emojis)
  text = text.replace(/\s+,/g, ',');
  text = text.replace(/\s+\./g, '.');
  text = text.replace(/\s+!/g, '!');
  text = text.replace(/\s+\?/g, '?');
  text = text.replace(/\s+;/g, ';');
  text = text.replace(/\s+:/g, ':');
  text = text.replace(/\s+'/g, "'");

  // Collapse duplicate quotes
  while (text.includes('""')) {
    text = text.replace('""', '"');
  }
  while (text.includes("''")) {
    text = text.replace("''", "'");
  }
  while (text.includes('``')) {
    text = text.replace('``', '`');
  }

  text = text.replace(/\s+/g, ' ').trim();
  if (!text) {
    return '';
  }

  if (!TERMINAL_PUNCT_RE.test(text)) {
    text += '.';
  }

  return `<${lang}>${text}</${lang}>`;
}

export interface EncodedSupertonicText {
  textIds: BigInt64Array;
  textMask: Float32Array;
  length: number;
}

/**
 * Encodes a single text chunk into Supertonic 3 `text_ids` (`int64`, `[1, T]`)
 * and `text_mask` (`float32`, `[1, 1, T]`) using `unicode_indexer.json`.
 */
export function encodeSupertonicText(
  text: string,
  lang: SupertonicLanguageCode,
  indexer: readonly number[],
): EncodedSupertonicText {
  const processed = preprocessSupertonicText(text, lang);
  if (!processed) {
    return {
      textIds: new BigInt64Array(0),
      textMask: new Float32Array(0),
      length: 0,
    };
  }

  const len = processed.length;
  const textIds = new BigInt64Array(len);
  const textMask = new Float32Array(len);

  for (let i = 0; i < len; i += 1) {
    const codePoint = processed.codePointAt(i) ?? 0;
    const mapped = codePoint < indexer.length ? (indexer[codePoint] ?? -1) : -1;
    textIds[i] = BigInt(mapped);
    textMask[i] = 1.0;
  }

  return { textIds, textMask, length: len };
}

/**
 * Splits long text into chunks suitable for Supertonic 3 inference
 * (`maxLen = 120` for Japanese/Korean, `300` for other languages),
 * preserving sentence boundaries for both Latin and CJK punctuation.
 */
export function chunkSupertonicText(text: string, lang: SupertonicLanguageCode): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const maxLen = lang === 'ko' || lang === 'ja' ? 120 : 300;
  const paragraphs = trimmed
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];

  for (const paragraph of paragraphs) {
    const sentences = paragraph
      .split(
        /(?<!Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|Sr\.|Jr\.|Ph\.D\.|etc\.|e\.g\.|i\.e\.|vs\.|Inc\.|Ltd\.|Co\.|Corp\.|St\.|Ave\.|Blvd\.)(?<!\b[A-Z]\.)(?<=[.!?])\s+|(?<=[。！？])\s*/,
      )
      .map((s) => s.trim())
      .filter(Boolean);

    let current = '';

    for (const sentence of sentences) {
      if (sentence.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        // Hard-wrap overly long sentences cleanly at spaces or maxLen
        let remaining = sentence;
        while (remaining.length > maxLen) {
          let splitAt = remaining.lastIndexOf(' ', maxLen);
          if (splitAt < Math.floor(maxLen * 0.4)) {
            splitAt = maxLen;
          }
          chunks.push(remaining.slice(0, splitAt).trim());
          remaining = remaining.slice(splitAt).trim();
        }
        if (remaining) {
          current = remaining;
        }
        continue;
      }

      const separator = current ? (lang === 'ja' ? '' : ' ') : '';
      if (current.length + separator.length + sentence.length <= maxLen) {
        current = `${current}${separator}${sentence}`;
      } else {
        if (current) {
          chunks.push(current);
        }
        current = sentence;
      }
    }

    if (current) {
      chunks.push(current);
    }
  }

  return chunks;
}
