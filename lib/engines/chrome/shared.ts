import type { DownloadProgress } from '../../types';
import type { ChromeAIAvailability, ChromeCreateMonitor } from './types';

export interface BuiltInAiBrand {
  browserName: 'Chrome' | 'Edge';
  builtInLabel: 'Chrome Built-in' | 'Edge Built-in';
  languageModelName: 'Gemini Nano' | 'Phi-4-mini';
}

interface NavigatorWithUserAgentData {
  userAgent?: string;
  userAgentData?: {
    brands?: ReadonlyArray<{ brand?: string }>;
  };
}

export function isEdgeBrowser(
  nav: NavigatorWithUserAgentData | undefined = typeof navigator !== 'undefined'
    ? (navigator as NavigatorWithUserAgentData)
    : undefined,
): boolean {
  if (!nav) {
    return false;
  }
  const brands = nav.userAgentData?.brands;
  if (
    Array.isArray(brands) &&
    brands.some((entry) => typeof entry?.brand === 'string' && /Microsoft Edge/i.test(entry.brand))
  ) {
    return true;
  }
  return typeof nav.userAgent === 'string' && /\bEdg(?:A|iOS)?\//.test(nav.userAgent);
}

export function getBuiltInAiBrand(nav?: NavigatorWithUserAgentData): BuiltInAiBrand {
  if (isEdgeBrowser(nav)) {
    return {
      browserName: 'Edge',
      builtInLabel: 'Edge Built-in',
      languageModelName: 'Phi-4-mini',
    };
  }
  return {
    browserName: 'Chrome',
    builtInLabel: 'Chrome Built-in',
    languageModelName: 'Gemini Nano',
  };
}

export function isUsableAvailability(status: ChromeAIAvailability | undefined): boolean {
  return status === 'available' || status === 'downloadable' || status === 'downloading';
}

export function createAbortError(message = 'The operation was aborted.'): DOMException {
  return new DOMException(message, 'AbortError');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export function isUserActivationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return (
      typeof error === 'string' && /user activation|user gesture|NotAllowedError/i.test(error)
    );
  }
  const errorLike = error as { name?: unknown; message?: unknown };
  if (errorLike.name === 'NotAllowedError') {
    return true;
  }
  if (
    typeof errorLike.message === 'string' &&
    /user activation|user gesture|requires a user gesture/i.test(errorLike.message)
  ) {
    return true;
  }
  return false;
}

export function createDownloadMonitor(
  kind: DownloadProgress['kind'],
  onProgress?: (progress: DownloadProgress) => void,
  languagePair?: DownloadProgress['languagePair'],
): ((monitor: ChromeCreateMonitor) => void) | undefined {
  if (!onProgress) {
    return undefined;
  }

  return (monitor: ChromeCreateMonitor) => {
    monitor.addEventListener('downloadprogress', (event) => {
      const loaded =
        typeof event.loaded === 'number' && Number.isFinite(event.loaded) ? event.loaded : 0;
      const total =
        typeof event.total === 'number' && Number.isFinite(event.total) ? event.total : 0;
      const ratio = total > 0 ? Math.min(1, Math.max(0, loaded / total)) : 0;

      onProgress({
        kind,
        ...(languagePair ? { languagePair } : {}),
        loaded,
        total,
        ratio,
      });
    });
  };
}
