import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';
import { pinyin } from 'pinyin-pro';
import type { MeloLanguageCode } from './languages';
import type { MeloModelMetadata } from './packageStore';

export interface LexiconEntry {
  phones: string[];
  tones: number[];
}

export interface MeloG2pResources {
  language: MeloLanguageCode;
  metadata: MeloModelMetadata;
  tokens: Map<string, number>;
  lexicon: Map<string, LexiconEntry>;
}

export interface MeloPhonemeSequence {
  tokenIds: number[];
  tones: number[];
}

const PUNCTUATION_SYMBOLS = new Set(['!', '?', '…', ',', '.', "'", '-', '¿', '¡', 'SP']);

const PUNCTUATION_NORMALIZE: Record<string, string> = {
  '，': ',',
  '、': ',',
  '；': ',',
  ';': ',',
  '：': ',',
  ':': ',',
  '。': '.',
  '！': '!',
  '？': '?',
  '……': '…',
  '—': '-',
  '–': '-',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
  '「': '',
  '」': '',
  '『': '',
  '』': '',
  '（': ',',
  '）': ',',
  '(': ',',
  ')': ',',
};

/**
 * Parses MeloTTS `tokens.txt` (`<symbol> <id>` per line).
 */
export function parseTokensText(tokensText: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const rawLine of tokensText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const lastSpace = line.lastIndexOf(' ');
    if (lastSpace <= 0) continue;
    const symbol = line.slice(0, lastSpace);
    const id = Number.parseInt(line.slice(lastSpace + 1), 10);
    if (Number.isFinite(id)) {
      map.set(symbol, id);
    }
  }
  return map;
}

/**
 * Parses MeloTTS `lexicon.txt` (`<word> <p1> ... <pN> <t1> ... <tN>` per line).
 */
export function parseLexiconText(lexiconText: string): Map<string, LexiconEntry> {
  const map = new Map<string, LexiconEntry>();
  for (const rawLine of lexiconText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3 || (parts.length - 1) % 2 !== 0) continue;
    const word = parts[0]!;
    const count = (parts.length - 1) / 2;
    const phones = parts.slice(1, 1 + count);
    const tones: number[] = [];
    let valid = true;
    for (let i = 1 + count; i < parts.length; i += 1) {
      const t = Number.parseInt(parts[i]!, 10);
      if (!Number.isFinite(t)) {
        valid = false;
        break;
      }
      tones.push(t);
    }
    if (valid && !map.has(word)) {
      map.set(word, { phones, tones });
    }
  }
  return map;
}

/**
 * Splits text into speakable sentence chunks so synthesis starts playing quickly
 * and stays well within VITS sequence length limits.
 */
export function splitTextIntoSentences(text: string, maxChars = 160): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return [];
  }

  const rawSentences = cleaned
    .split(/(?<=[.!?。！？\n;；])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const sentence of rawSentences) {
    if (sentence.length <= maxChars) {
      chunks.push(sentence);
      continue;
    }

    // Split long sentences on commas/clauses first
    const clauses = sentence
      .split(/(?<=[,，、：:])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    let current = '';
    for (const clause of clauses) {
      if (!current) {
        current = clause;
      } else if (current.length + clause.length + 1 <= maxChars) {
        current = `${current} ${clause}`;
      } else {
        chunks.push(current);
        current = clause;
      }
      while (current.length > maxChars) {
        let cut = current.lastIndexOf(' ', maxChars);
        if (cut < Math.floor(maxChars * 0.5)) {
          cut = maxChars;
        }
        chunks.push(current.slice(0, cut).trim());
        current = current.slice(cut).trim();
      }
    }
    if (current) {
      chunks.push(current);
    }
  }

  return chunks;
}

function normalizePunctuation(text: string): string {
  let out = text;
  for (const [src, dst] of Object.entries(PUNCTUATION_NORMALIZE)) {
    if (out.includes(src)) {
      out = out.split(src).join(dst);
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Intersperses `item` between every element (including leading & trailing):
 * `[a, b]` -> `[0, a, 0, b, 0]`.
 */
export function intersperse(values: readonly number[], item = 0): number[] {
  const result = new Array<number>(values.length * 2 + 1).fill(item);
  for (let i = 0; i < values.length; i += 1) {
    result[i * 2 + 1] = values[i]!;
  }
  return result;
}

// --- English fallback rules (when a word is not in CMU lexicon.txt) ---

const EN_LETTER_FALLBACK: Record<string, string[]> = {
  a: ['ae'],
  b: ['b'],
  c: ['k'],
  d: ['d'],
  e: ['eh'],
  f: ['f'],
  g: ['g'],
  h: ['hh'],
  i: ['ih'],
  j: ['jh'],
  k: ['k'],
  l: ['l'],
  m: ['m'],
  n: ['n'],
  o: ['aa'],
  p: ['p'],
  q: ['k', 'w'],
  r: ['r'],
  s: ['s'],
  t: ['t'],
  u: ['ah'],
  v: ['v'],
  w: ['w'],
  x: ['k', 's'],
  y: ['y'],
  z: ['z'],
};

function lookupEnglishWord(
  word: string,
  lexicon: Map<string, LexiconEntry>,
  toneStart: number,
): LexiconEntry {
  const lower = word.toLowerCase();
  const exact = lexicon.get(lower);
  if (exact) return exact;

  // Try stripping common inflectional suffixes
  if (lower.endsWith("'s") && lower.length > 3) {
    const base = lexicon.get(lower.slice(0, -2));
    if (base) {
      return { phones: [...base.phones, 'z'], tones: [...base.tones, toneStart] };
    }
  }
  if (lower.endsWith('s') && lower.length > 3) {
    const base = lexicon.get(lower.slice(0, -1));
    if (base) {
      return { phones: [...base.phones, 'z'], tones: [...base.tones, toneStart] };
    }
  }
  if (lower.endsWith('ed') && lower.length > 4) {
    const base = lexicon.get(lower.slice(0, -2)) ?? lexicon.get(lower.slice(0, -1));
    if (base) {
      return { phones: [...base.phones, 'd'], tones: [...base.tones, toneStart] };
    }
  }
  if (lower.endsWith('ing') && lower.length > 5) {
    const base = lexicon.get(lower.slice(0, -3)) ?? lexicon.get(`${lower.slice(0, -3)}e`);
    if (base) {
      return {
        phones: [...base.phones, 'ih', 'ng'],
        tones: [...base.tones, toneStart, toneStart],
      };
    }
  }

  // Letter-by-letter ARPAbet fallback
  const phones: string[] = [];
  for (const ch of lower) {
    const mapped = EN_LETTER_FALLBACK[ch];
    if (mapped) {
      phones.push(...mapped);
    }
  }
  return {
    phones,
    tones: phones.map(() => toneStart),
  };
}

// --- Chinese (ZH) G2P ---

const ZH_INITIALS = [
  'zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l',
  'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w',
];

function pinyinSyllableToMelo(syllableWithTone: string): LexiconEntry | null {
  const match = syllableWithTone.toLowerCase().match(/^([a-züv]+)([1-5])?$/);
  if (!match) return null;
  const raw = match[1]!.replace(/ü/g, 'v');
  const tone = Number.parseInt(match[2] ?? '5', 10);

  let initial = '';
  for (const ini of ZH_INITIALS) {
    if (raw.startsWith(ini)) {
      initial = ini;
      break;
    }
  }
  let final = raw.slice(initial.length);

  if (initial && final === 'uei') final = 'ui';
  if (initial && final === 'iou') final = 'iu';
  if (initial && final === 'uen') final = 'un';

  if (!initial) {
    if (final === 'i') return { phones: ['y', 'i'], tones: [tone, tone] };
    if (final === 'in') return { phones: ['y', 'in'], tones: [tone, tone] };
    if (final === 'ing') return { phones: ['y', 'ing'], tones: [tone, tone] };
    if (final === 'u') return { phones: ['w', 'u'], tones: [tone, tone] };
    if (final.startsWith('v')) return { phones: ['y', final], tones: [tone, tone] };
    return { phones: [final], tones: [tone] };
  }

  if (!final) {
    return { phones: [initial], tones: [tone] };
  }

  // Handle j/q/x/y + u -> v in MeloTTS symbol set
  if ((initial === 'j' || initial === 'q' || initial === 'x' || initial === 'y') && final.startsWith('u')) {
    final = `v${final.slice(1)}`;
  }

  // Handle z/c/s/zh/ch/sh/r + i -> i0 / ir
  if (final === 'i') {
    if (initial === 'z' || initial === 'c' || initial === 's') {
      final = 'i0';
    } else if (initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r') {
      final = 'ir';
    }
  }

  return { phones: [initial, final], tones: [tone, tone] };
}

function g2pChinese(
  text: string,
  lexicon: Map<string, LexiconEntry>,
  tokens: Map<string, number>,
): { phones: string[]; tones: number[] } {
  const phones: string[] = [];
  const tones: number[] = [];
  const normalized = normalizePunctuation(text);

  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (PUNCTUATION_SYMBOLS.has(ch)) {
      phones.push(ch);
      tones.push(0);
      i += 1;
      continue;
    }

    // Latin word (mixed English in ZH model)
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      while (j < normalized.length && /[a-zA-Z']/.test(normalized[j]!)) {
        j += 1;
      }
      const word = normalized.slice(i, j);
      const entry = lookupEnglishWord(word, lexicon, 7);
      phones.push(...entry.phones);
      tones.push(...entry.tones);
      i = j;
      continue;
    }

    // Greedy longest-match phrase in ZH lexicon (up to 4 chars)
    let matched = false;
    const maxLen = Math.min(4, normalized.length - i);
    for (let len = maxLen; len >= 1; len -= 1) {
      const sub = normalized.slice(i, i + len);
      const entry = lexicon.get(sub);
      if (entry) {
        phones.push(...entry.phones);
        tones.push(...entry.tones);
        i += len;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Fallback to pinyin-pro for unmatched Hanzi
    if (/[\u4e00-\u9fff]/.test(ch)) {
      const pyArr = pinyin(ch, { toneType: 'num', type: 'array' });
      const py = pyArr[0];
      if (py) {
        const mapped = pinyinSyllableToMelo(py);
        if (mapped && mapped.phones.every((p) => tokens.has(p))) {
          phones.push(...mapped.phones);
          tones.push(...mapped.tones);
        }
      }
    }
    i += 1;
  }

  return { phones, tones };
}

// --- Japanese (JA) G2P using Kuromoji + MeloTTS kata2phoneme ---

let kuromojiPromise: Promise<Tokenizer<IpadicFeatures>> | null = null;

function resolveKuromojiDicPath(): string {
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    return chrome.runtime.getURL('kuromoji-dict/');
  }
  return 'node_modules/kuromoji/dict/';
}

async function getKuromojiTokenizer(): Promise<Tokenizer<IpadicFeatures> | null> {
  if (!kuromojiPromise) {
    kuromojiPromise = new Promise<Tokenizer<IpadicFeatures>>((resolve, reject) => {
      kuromoji.builder({ dicPath: resolveKuromojiDicPath() }).build((err, tokenizer) => {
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

function hiraganaToKatakana(text: string): string {
  return text.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}

const KATA_DIGRAPH_TO_MELO: Record<string, string[]> = {
  キャ: ['ky', 'a'], キュ: ['ky', 'u'], キョ: ['ky', 'o'],
  シャ: ['sh', 'a'], シュ: ['sh', 'u'], ショ: ['sh', 'o'], シェ: ['sh', 'e'],
  チャ: ['ch', 'a'], チュ: ['ch', 'u'], チョ: ['ch', 'o'], チェ: ['ch', 'e'],
  ニャ: ['ny', 'a'], ニュ: ['ny', 'u'], ニョ: ['ny', 'o'],
  ヒャ: ['hy', 'a'], ヒュ: ['hy', 'u'], ヒョ: ['hy', 'o'],
  ミャ: ['my', 'a'], ミュ: ['my', 'u'], ミョ: ['my', 'o'],
  リャ: ['ry', 'a'], リュ: ['ry', 'u'], リョ: ['ry', 'o'],
  ギャ: ['gy', 'a'], ギュ: ['gy', 'u'], ギョ: ['gy', 'o'],
  ジャ: ['j', 'a'], ジュ: ['j', 'u'], ジョ: ['j', 'o'], ジェ: ['j', 'e'],
  ビャ: ['by', 'a'], ビュ: ['by', 'u'], ビョ: ['by', 'o'],
  ピャ: ['py', 'a'], ピュ: ['py', 'u'], ピョ: ['py', 'o'],
  ファ: ['f', 'a'], フィ: ['f', 'i'], フェ: ['f', 'e'], フォ: ['f', 'o'],
  ティ: ['t', 'i'], ディ: ['d', 'i'], デュ: ['dy', 'u'],
  ウィ: ['w', 'i'], ウェ: ['w', 'e'], ウォ: ['w', 'o'],
  ツァ: ['ts', 'a'], ツィ: ['ts', 'i'], ツェ: ['ts', 'e'], ツォ: ['ts', 'o'],
};

const KATA_SINGLE_TO_MELO: Record<string, string[]> = {
  ア: ['a'], イ: ['i'], ウ: ['u'], エ: ['e'], オ: ['o'],
  ァ: ['a'], ィ: ['i'], ゥ: ['u'], ェ: ['e'], ォ: ['o'],
  カ: ['k', 'a'], キ: ['k', 'i'], ク: ['k', 'u'], ケ: ['k', 'e'], コ: ['k', 'o'],
  サ: ['s', 'a'], シ: ['sh', 'i'], ス: ['s', 'u'], セ: ['s', 'e'], ソ: ['s', 'o'],
  タ: ['t', 'a'], チ: ['ch', 'i'], ツ: ['ts', 'u'], テ: ['t', 'e'], ト: ['t', 'o'],
  ナ: ['n', 'a'], ニ: ['n', 'i'], ヌ: ['n', 'u'], ネ: ['n', 'e'], ノ: ['n', 'o'],
  ハ: ['h', 'a'], ヒ: ['h', 'i'], フ: ['f', 'u'], ヘ: ['h', 'e'], ホ: ['h', 'o'],
  マ: ['m', 'a'], ミ: ['m', 'i'], ム: ['m', 'u'], メ: ['m', 'e'], モ: ['m', 'o'],
  ヤ: ['y', 'a'], ユ: ['y', 'u'], ヨ: ['y', 'o'],
  ャ: ['y', 'a'], ュ: ['y', 'u'], ョ: ['y', 'o'],
  ラ: ['r', 'a'], リ: ['r', 'i'], ル: ['r', 'u'], レ: ['r', 'e'], ロ: ['r', 'o'],
  ワ: ['w', 'a'], ヲ: ['o'],
  ガ: ['g', 'a'], ギ: ['g', 'i'], グ: ['g', 'u'], ゲ: ['g', 'e'], ゴ: ['g', 'o'],
  ザ: ['z', 'a'], ジ: ['j', 'i'], ズ: ['z', 'u'], ゼ: ['z', 'e'], ゾ: ['z', 'o'],
  ダ: ['d', 'a'], ヂ: ['j', 'i'], ヅ: ['z', 'u'], デ: ['d', 'e'], ド: ['d', 'o'],
  バ: ['b', 'a'], ビ: ['b', 'i'], ブ: ['b', 'u'], ベ: ['b', 'e'], ボ: ['b', 'o'],
  パ: ['p', 'a'], ピ: ['p', 'i'], プ: ['p', 'u'], ペ: ['p', 'e'], ポ: ['p', 'o'],
  ヴ: ['v', 'u'],
  ン: ['N'],
  ッ: ['Q'],
};

const JA_LONG_VOWEL_MAP: Record<string, string> = {
  a: 'a:',
  i: 'i:',
  u: 'u:',
  e: 'e:',
  o: 'o:',
};

export function katakanaToMeloPhones(katakana: string): string[] {
  const phones: string[] = [];
  let i = 0;
  while (i < katakana.length) {
    const ch = katakana[i]!;
    if (ch === 'ー') {
      const last = phones[phones.length - 1];
      if (last && JA_LONG_VOWEL_MAP[last]) {
        phones[phones.length - 1] = JA_LONG_VOWEL_MAP[last]!;
      }
      i += 1;
      continue;
    }

    if (i + 1 < katakana.length) {
      const pair = katakana.slice(i, i + 2);
      const digraph = KATA_DIGRAPH_TO_MELO[pair];
      if (digraph) {
        phones.push(...digraph);
        i += 2;
        continue;
      }
    }

    const single = KATA_SINGLE_TO_MELO[ch];
    if (single) {
      phones.push(...single);
    } else if (PUNCTUATION_SYMBOLS.has(ch)) {
      phones.push(ch);
    }
    i += 1;
  }
  return phones;
}

async function g2pJapanese(
  text: string,
  lexicon: Map<string, LexiconEntry>,
  toneStart: number,
): Promise<{ phones: string[]; tones: number[] }> {
  const normalized = normalizePunctuation(text);
  const phones: string[] = [];
  const tones: number[] = [];

  const tokenizer = await getKuromojiTokenizer();
  if (tokenizer) {
    const kuromojiTokens = tokenizer.tokenize(normalized);
    for (const tok of kuromojiTokens) {
      const surface = tok.surface_form;
      if (!surface || /^\s+$/.test(surface)) continue;
      if (PUNCTUATION_SYMBOLS.has(surface)) {
        phones.push(surface);
        tones.push(0);
        continue;
      }

      let reading: string;
      if (tok.pos === '助詞' && surface === 'は') {
        reading = 'ワ';
      } else if (tok.pos === '助詞' && surface === 'へ') {
        reading = 'エ';
      } else if (tok.pos === '助詞' && surface === 'を') {
        reading = 'オ';
      } else if (tok.pronunciation && tok.pronunciation !== '*') {
        reading = tok.pronunciation;
      } else if (tok.reading && tok.reading !== '*') {
        reading = tok.reading;
      } else {
        reading = hiraganaToKatakana(surface);
      }

      const tokPhones = katakanaToMeloPhones(reading);
      for (const p of tokPhones) {
        phones.push(p);
        tones.push(PUNCTUATION_SYMBOLS.has(p) ? 0 : toneStart);
      }
    }
    return { phones, tones };
  }

  // Fallback without kuromoji: lexicon greedy match + direct kana conversion
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (PUNCTUATION_SYMBOLS.has(ch)) {
      phones.push(ch);
      tones.push(0);
      i += 1;
      continue;
    }
    let matched = false;
    const maxLen = Math.min(6, normalized.length - i);
    for (let len = maxLen; len >= 1; len -= 1) {
      const sub = normalized.slice(i, i + len);
      const entry = lexicon.get(sub);
      if (entry) {
        for (let k = 0; k < entry.phones.length; k += 1) {
          phones.push(entry.phones[k]!);
          tones.push(entry.tones[k]! + toneStart);
        }
        i += len;
        matched = true;
        break;
      }
    }
    if (!matched) {
      const kana = hiraganaToKatakana(ch);
      const kp = katakanaToMeloPhones(kana);
      for (const p of kp) {
        phones.push(p);
        tones.push(toneStart);
      }
      i += 1;
    }
  }
  return { phones, tones };
}

// --- Korean (KO) G2P using Unicode NFD Hangul Jamo decomposition ---

// Map all 27 Unicode Jongseong (U+11A8..U+11C2) to the 7 MeloTTS coda tokens (ᆨ, ᆫ, ᆮ, ᆯ, ᆷ, ᆸ, ᆼ)
const JONGSEONG_NORMALIZE: Record<string, string> = {
  '\u11a8': '\u11a8', // ᆨ -> ᆨ
  '\u11a9': '\u11a8', // ᆩ -> ᆨ
  '\u11aa': '\u11a8', // ᆪ -> ᆨ
  '\u11ab': '\u11ab', // ᆫ -> ᆫ
  '\u11ac': '\u11ab', // ᆬ -> ᆫ
  '\u11ad': '\u11ab', // ᆭ -> ᆫ
  '\u11ae': '\u11ae', // ᆮ -> ᆮ
  '\u11af': '\u11af', // ᆯ -> ᆯ
  '\u11b0': '\u11af', // ᆰ -> ᆯ
  '\u11b1': '\u11b7', // ᆱ -> ᆷ
  '\u11b2': '\u11af', // ᆲ -> ᆯ
  '\u11b3': '\u11af', // ᆳ -> ᆯ
  '\u11b4': '\u11af', // ᆴ -> ᆯ
  '\u11b5': '\u11af', // ᆵ -> ᆯ
  '\u11b6': '\u11af', // ᆶ -> ᆯ
  '\u11b7': '\u11b7', // ᆷ -> ᆷ
  '\u11b8': '\u11b8', // ᆸ -> ᆸ
  '\u11b9': '\u11b8', // ᆹ -> ᆸ
  '\u11ba': '\u11ae', // ᆺ -> ᆮ
  '\u11bb': '\u11ae', // ᆻ -> ᆮ
  '\u11bc': '\u11bc', // ᆼ -> ᆼ
  '\u11bd': '\u11ae', // ᆽ -> ᆮ
  '\u11be': '\u11ae', // ᆾ -> ᆮ
  '\u11bf': '\u11a8', // ᆿ -> ᆨ
  '\u11c0': '\u11ae', // ᇀ -> ᆮ
  '\u11c1': '\u11b8', // ᇁ -> ᆸ
  '\u11c2': '\u11ae', // ᇂ -> ᆮ
};

function g2pKorean(
  text: string,
  lexicon: Map<string, LexiconEntry>,
  tokens: Map<string, number>,
  toneStart: number,
): { phones: string[]; tones: number[] } {
  const normalized = normalizePunctuation(text);
  const phones: string[] = [];
  const tones: number[] = [];

  const parts = normalized.match(/[\uac00-\ud7af]+|[a-zA-Z']+|[!?…,.¿¡-]/g) ?? [];
  for (const part of parts) {
    if (PUNCTUATION_SYMBOLS.has(part)) {
      phones.push(part);
      tones.push(0);
      continue;
    }

    const entry = lexicon.get(part) ?? lexicon.get(part.toLowerCase());
    if (entry) {
      for (let k = 0; k < entry.phones.length; k += 1) {
        const p = entry.phones[k]!;
        const mapped = JONGSEONG_NORMALIZE[p] ?? p;
        if (tokens.has(mapped)) {
          phones.push(mapped);
          tones.push(entry.tones[k]! + toneStart);
        }
      }
      continue;
    }

    // Universal Hangul NFD decomposition for every Hangul syllable
    const nfd = part.normalize('NFD');
    for (const jamo of nfd) {
      const mapped = JONGSEONG_NORMALIZE[jamo] ?? jamo;
      if (tokens.has(mapped)) {
        phones.push(mapped);
        tones.push(toneStart);
      }
    }
  }

  return { phones, tones };
}

// --- French (FR) & Spanish (ES) G2P ---

const LATIN_SIMPLE_G2P: Record<string, string> = {
  a: 'a', á: 'a', à: 'a', â: 'a',
  b: 'b', c: 'k', ç: 's', d: 'd',
  e: 'e', é: 'e', è: 'ɛ', ê: 'ɛ',
  f: 'f', g: 'ɡ', h: '',
  i: 'i', í: 'i', î: 'i', ï: 'i',
  j: 'ʒ', k: 'k', l: 'l', m: 'm',
  n: 'n', ñ: 'ɲ',
  o: 'o', ó: 'o', ô: 'o',
  p: 'p', q: 'k', r: 'r', s: 's',
  t: 't', u: 'u', ú: 'u', ù: 'u', û: 'u', ü: 'u',
  v: 'v', w: 'w', x: 's', y: 'i', z: 'z',
};

function g2pLatinLanguage(
  text: string,
  language: 'en' | 'fr' | 'es',
  lexicon: Map<string, LexiconEntry>,
  tokens: Map<string, number>,
  toneStart: number,
): { phones: string[]; tones: number[] } {
  const normalized = normalizePunctuation(text);
  const phones: string[] = [];
  const tones: number[] = [];

  const parts =
    normalized.match(/[a-zA-ZÀ-ÿñÑœŒæÆ]+(?:'[a-zA-ZÀ-ÿ]+)?|[!?…,.¿¡-]/g) ?? [];

  for (const part of parts) {
    if (PUNCTUATION_SYMBOLS.has(part)) {
      phones.push(part);
      tones.push(0);
      continue;
    }

    if (language === 'en') {
      const entry = lookupEnglishWord(part, lexicon, toneStart);
      phones.push(...entry.phones);
      tones.push(...entry.tones);
      continue;
    }

    const lower = part.toLowerCase();
    const entry = lexicon.get(lower);
    if (entry) {
      for (let k = 0; k < entry.phones.length; k += 1) {
        const p = entry.phones[k]!;
        if (tokens.has(p)) {
          phones.push(p);
          const rawTone = entry.tones[k]!;
          tones.push(rawTone === 0 ? toneStart : rawTone);
        }
      }
      continue;
    }

    // Simple grapheme fallback for OOV French/Spanish words
    for (const ch of lower) {
      const mapped = LATIN_SIMPLE_G2P[ch];
      if (mapped && tokens.has(mapped)) {
        phones.push(mapped);
        tones.push(toneStart);
      }
    }
  }

  return { phones, tones };
}

/**
 * Converts a sentence into MeloTTS ONNX input `tokenIds` and `tones` arrays
 * (with `add_blank` interspersing applied when enabled in metadata).
 */
export async function textToMeloSequence(
  text: string,
  resources: MeloG2pResources,
): Promise<MeloPhonemeSequence> {
  const { language, metadata, tokens, lexicon } = resources;
  const toneStart = metadata.tone_start ?? 0;

  let raw: { phones: string[]; tones: number[] };
  switch (language) {
    case 'zh':
      raw = g2pChinese(text, lexicon, tokens);
      break;
    case 'ja':
      raw = await g2pJapanese(text, lexicon, toneStart);
      break;
    case 'ko':
      raw = g2pKorean(text, lexicon, tokens, toneStart);
      break;
    case 'en':
    case 'fr':
    case 'es':
      raw = g2pLatinLanguage(text, language, lexicon, tokens, toneStart);
      break;
  }

  const tokenIds: number[] = [];
  const filteredTones: number[] = [];

  for (let i = 0; i < raw.phones.length; i += 1) {
    const symbol = raw.phones[i]!;
    const id = tokens.get(symbol);
    if (id !== undefined) {
      tokenIds.push(id);
      filteredTones.push(raw.tones[i] ?? 0);
    }
  }

  if (tokenIds.length === 0) {
    return { tokenIds: [], tones: [] };
  }

  if (metadata.add_blank === 1) {
    return {
      tokenIds: intersperse(tokenIds, 0),
      tones: intersperse(filteredTones, 0),
    };
  }

  return { tokenIds, tones: filteredTones };
}
