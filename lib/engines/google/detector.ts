import { normalizeToSupportedLanguage } from '../chrome/detector';
import { isAbortError, throwIfAborted } from '../chrome/shared';
import {
  getChromeLanguageDetectorApi,
  type ChromeLanguageDetector,
} from '../chrome/types';
import type { DetectResult, Detector, DownloadProgress } from '@/lib/types';
import { detectViaGoogleBackground } from './proxyClient';

async function detectWithReadyChromeDetector(
  text: string,
  signal?: AbortSignal,
): Promise<DetectResult | null> {
  const api = getChromeLanguageDetectorApi();
  if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
    return null;
  }

  let detector: ChromeLanguageDetector | undefined;
  try {
    const status = await api.availability();
    // Strictly ready-only: never trigger downloads or user-activation errors in Google mode.
    if (status !== 'available') {
      return null;
    }
    throwIfAborted(signal);

    detector = await api.create(signal ? { signal } : undefined);
    throwIfAborted(signal);

    const rawResults = await detector.detect(text, signal ? { signal } : undefined);
    if (!Array.isArray(rawResults) || rawResults.length === 0) {
      return null;
    }

    const sorted = [...rawResults].sort((a, b) => b.confidence - a.confidence);
    for (const candidate of sorted) {
      const language = normalizeToSupportedLanguage(candidate.detectedLanguage);
      if (language) {
        return {
          language,
          confidence: candidate.confidence,
        };
      }
    }

    return null;
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    return null;
  } finally {
    detector?.destroy?.();
  }
}

/**
 * Composed detector for Google Translate mode: uses Chrome's built-in LanguageDetector
 * only when it is already `'available'` (never triggers downloads), and otherwise
 * delegates to Google language detection via the background service worker.
 */
export class GoogleDetector implements Detector {
  readonly engine = 'google' as const;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async detect(
    text: string,
    options?: {
      signal?: AbortSignal;
      onProgress?: (progress: DownloadProgress) => void;
    },
  ): Promise<DetectResult | null> {
    throwIfAborted(options?.signal);

    if (typeof text !== 'string' || text.trim().length === 0) {
      return null;
    }

    const chromeResult = await detectWithReadyChromeDetector(text, options?.signal);
    if (chromeResult) {
      return chromeResult;
    }

    throwIfAborted(options?.signal);
    return detectViaGoogleBackground({
      text,
      signal: options?.signal,
    });
  }
}
