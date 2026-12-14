import type { DownloadProgress } from '../../types';
import type { ChromeAIAvailability, ChromeCreateMonitor } from './types';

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
