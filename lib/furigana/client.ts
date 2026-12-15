import type { JaFuriganaResponse, RuntimeMessage } from '../messaging/protocol';
import { type FuriganaSegment, containsKanji } from './types';

const MAX_CACHE_ENTRIES = 128;
const furiganaCache = new Map<string, FuriganaSegment[]>();

function cacheSegments(text: string, segments: FuriganaSegment[]): void {
  if (furiganaCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = furiganaCache.keys().next().value;
    if (oldestKey !== undefined) {
      furiganaCache.delete(oldestKey);
    }
  }
  furiganaCache.set(text, segments);
}

/**
 * Clears the in-memory content-script furigana cache (useful for tests).
 */
export function clearFuriganaClientCache(): void {
  furiganaCache.clear();
}

/**
 * Requests Japanese furigana segments for `text` via the background/offscreen Kuromoji worker.
 * Returns `null` if the text has no Kanji or if the extension runtime is unavailable.
 */
export async function requestJapaneseFurigana(text: string): Promise<FuriganaSegment[] | null> {
  if (!text || !containsKanji(text)) {
    return null;
  }

  const cached = furiganaCache.get(text);
  if (cached) {
    return cached;
  }

  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
    return null;
  }

  try {
    const message: RuntimeMessage = {
      type: 'JA_FURIGANA',
      text,
    };
    const response = (await chrome.runtime.sendMessage(message)) as JaFuriganaResponse | undefined;
    if (response?.ok && Array.isArray(response.segments) && response.segments.length > 0) {
      const hasAnyReading = response.segments.some((seg) => Boolean(seg.reading));
      if (!hasAnyReading) {
        return null;
      }
      cacheSegments(text, response.segments);
      return response.segments;
    }
  } catch {
    // Gracefully degrade to plain Japanese text if messaging or offscreen fails.
  }

  return null;
}
