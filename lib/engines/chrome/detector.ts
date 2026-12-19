import { SUPPORTED_LANGUAGE_CODES } from '../../constants';
import type { DetectResult, Detector, DownloadProgress, LanguageCode } from '../../types';
import {
  createDownloadMonitor,
  isAbortError,
  isUsableAvailability,
  isUserActivationError,
  throwIfAborted,
} from './shared';
import { getChromeLanguageDetectorApi, type ChromeLanguageDetector } from './types';

const SUPPORTED_CODE_SET = new Set<string>(SUPPORTED_LANGUAGE_CODES);

/**
 * Normalizes a BCP-47 language tag (e.g. "zh-Hans", "en-US") to a supported
 * TransMatrix LanguageCode, or returns null if unsupported.
 */
export function normalizeToSupportedLanguage(tag: string): LanguageCode | null {
  if (typeof tag !== 'string') {
    return null;
  }
  const base = tag.trim().split('-')[0]?.toLowerCase();
  if (!base || !SUPPORTED_CODE_SET.has(base)) {
    return null;
  }
  return base as LanguageCode;
}

export class ChromeDetector implements Detector {
  readonly engine = 'chrome' as const;

  async isAvailable(): Promise<boolean> {
    const api = getChromeLanguageDetectorApi();
    if (!api || typeof api.availability !== 'function') {
      return false;
    }
    try {
      const status = await api.availability();
      return isUsableAvailability(status);
    } catch {
      return false;
    }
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

    const api = getChromeLanguageDetectorApi();
    if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
      return null;
    }

    let detector: ChromeLanguageDetector | undefined;
    try {
      const status = await api.availability();
      if (!isUsableAvailability(status)) {
        return null;
      }
      throwIfAborted(options?.signal);

      const monitor =
        status === 'available'
          ? undefined
          : createDownloadMonitor('language-detector', options?.onProgress);
      detector = await api.create({
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(monitor ? { monitor } : {}),
      });
      throwIfAborted(options?.signal);

      const rawResults = await detector.detect(
        text,
        options?.signal ? { signal: options.signal } : undefined,
      );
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
      if (isAbortError(error) || isUserActivationError(error) || options?.signal?.aborted) {
        throw error;
      }
      return null;
    } finally {
      detector?.destroy?.();
    }
  }
}
