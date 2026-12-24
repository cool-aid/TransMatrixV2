import type { JaFuriganaResponse, RuntimeMessage } from '../messaging/protocol';
import { type FuriganaSegment, containsKanji } from './types';

export { type FuriganaSegment, containsKanji };

const MAX_CACHE_ENTRIES = 128;
const furiganaCache = new Map<string, FuriganaSegment[]>();

export function clearFuriganaClientCache(): void {
  furiganaCache.clear();
}

export async function requestJapaneseFurigana(text: string): Promise<FuriganaSegment[] | null> {
  if (!text || !containsKanji(text)) return null;
  const cached = furiganaCache.get(text);
  if (cached) return cached;
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') return null;

  try {
    const message: RuntimeMessage = { type: 'JA_FURIGANA', text };
    const response = (await chrome.runtime.sendMessage(message)) as JaFuriganaResponse | undefined;
    if (response?.ok && Array.isArray(response.segments) && response.segments.some((s) => Boolean(s.reading))) {
      if (furiganaCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = furiganaCache.keys().next().value;
        if (oldest !== undefined) furiganaCache.delete(oldest);
      }
      furiganaCache.set(text, response.segments);
      return response.segments;
    }
  } catch { /* degrade to plain Japanese text */ }

  return null;
}
