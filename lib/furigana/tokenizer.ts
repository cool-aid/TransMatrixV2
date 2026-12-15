import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';

let kuromojiPromise: Promise<Tokenizer<IpadicFeatures>> | null = null;

function resolveKuromojiDicPath(): string {
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    return chrome.runtime.getURL('kuromoji-dict/');
  }
  return 'node_modules/kuromoji/dict/';
}

/**
 * Lazily loads and caches the singleton Kuromoji IPADIC tokenizer.
 * Shared between Japanese TTS G2P and Japanese furigana annotation in the offscreen document.
 */
export async function getKuromojiTokenizer(): Promise<Tokenizer<IpadicFeatures> | null> {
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
