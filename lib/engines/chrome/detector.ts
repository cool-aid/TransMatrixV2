import { SUPPORTED_LANGUAGE_CODES } from '../../constants';
import type { DetectResult, Detector, DownloadProgress, LanguageCode } from '../../types';
import { isAbortError, throwIfAborted } from '../shared';
import { createDownloadMonitor, isUsableAvailability, isUserActivationError } from './shared';
import type { ChromeLanguageDetector } from './types';

const SUPPORTED_CODE_SET = new Set<string>(SUPPORTED_LANGUAGE_CODES);

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo']);

export function normalizeToSupportedLanguage(tag: string): LanguageCode | null {
  if (typeof tag !== 'string') return null;
  const parts = tag.trim().toLowerCase().replace(/_/g, '-').split('-');
  const base = parts[0];
  if (base === 'zh' && parts.slice(1).some((part) => TRADITIONAL_CHINESE_SUBTAGS.has(part))) {
    return 'zh-Hant';
  }
  return base && SUPPORTED_CODE_SET.has(base) ? (base as LanguageCode) : null;
}

export class ChromeDetector implements Detector {
  readonly engine = 'chrome' as const;

  async isAvailable(): Promise<boolean> {
    const api = globalThis.LanguageDetector;
    if (!api || typeof api.availability !== 'function') return false;
    try { return isUsableAvailability(await api.availability()); } catch { return false; }
  }

  async detect(
    text: string,
    options?: { signal?: AbortSignal; onProgress?: (progress: DownloadProgress) => void },
  ): Promise<DetectResult | null> {
    throwIfAborted(options?.signal);
    const api = globalThis.LanguageDetector;
    if (typeof text !== 'string' || !text.trim() || !api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
      return null;
    }

    let detector: ChromeLanguageDetector | undefined;
    try {
      const status = await api.availability();
      if (!isUsableAvailability(status)) return null;
      throwIfAborted(options?.signal);

      const monitor = status === 'available' ? undefined : createDownloadMonitor('language-detector', options?.onProgress);
      detector = await api.create({ ...(options?.signal ? { signal: options.signal } : {}), ...(monitor ? { monitor } : {}) });
      throwIfAborted(options?.signal);

      const raw = await detector.detect(text, options?.signal ? { signal: options.signal } : undefined);
      if (!Array.isArray(raw) || raw.length === 0) return null;
      for (const c of [...raw].sort((a, b) => b.confidence - a.confidence)) {
        const language = normalizeToSupportedLanguage(c.detectedLanguage);
        if (language) return { language, confidence: c.confidence };
      }
      return null;
    } catch (error) {
      if (isAbortError(error) || isUserActivationError(error) || options?.signal?.aborted) throw error;
      return null;
    } finally {
      detector?.destroy?.();
    }
  }
}
