import type { DownloadProgress } from '../../types';
import type { ChromeAIAvailability, ChromeCreateMonitor } from './types';

export interface BuiltInAiBrand {
  browserName: 'Chrome' | 'Edge';
  builtInLabel: 'Chrome Built-in' | 'Edge Built-in';
  languageModelName: 'Gemini Nano' | 'Phi-4-mini';
}

interface NavWithUAData {
  userAgent?: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand?: string }> };
}

export function isEdgeBrowser(
  nav: NavWithUAData | undefined = typeof navigator !== 'undefined' ? (navigator as NavWithUAData) : undefined,
): boolean {
  if (!nav) return false;
  const brands = nav.userAgentData?.brands;
  if (Array.isArray(brands) && brands.some((e) => typeof e?.brand === 'string' && /Microsoft Edge/i.test(e.brand))) {
    return true;
  }
  return typeof nav.userAgent === 'string' && /\bEdg(?:A|iOS)?\//.test(nav.userAgent);
}

export function getBuiltInAiBrand(nav?: NavWithUAData): BuiltInAiBrand {
  return isEdgeBrowser(nav)
    ? { browserName: 'Edge', builtInLabel: 'Edge Built-in', languageModelName: 'Phi-4-mini' }
    : { browserName: 'Chrome', builtInLabel: 'Chrome Built-in', languageModelName: 'Gemini Nano' };
}

export const isUsableAvailability = (s: ChromeAIAvailability | undefined): boolean =>
  s === 'available' || s === 'downloadable' || s === 'downloading';

export function isUserActivationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return typeof error === 'string' && /user activation|user gesture|NotAllowedError/i.test(error);
  }
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === 'NotAllowedError' || (typeof message === 'string' && /user activation|user gesture|requires a user gesture/i.test(message));
}

export function createDownloadMonitor(
  kind: DownloadProgress['kind'],
  onProgress?: (progress: DownloadProgress) => void,
  languagePair?: DownloadProgress['languagePair'],
): ((monitor: ChromeCreateMonitor) => void) | undefined {
  if (!onProgress) return undefined;
  return (monitor) => {
    monitor.addEventListener('downloadprogress', (event) => {
      const loaded = typeof event.loaded === 'number' && Number.isFinite(event.loaded) ? event.loaded : 0;
      const total = typeof event.total === 'number' && Number.isFinite(event.total) ? event.total : 0;
      const ratio = total > 0 ? Math.min(1, Math.max(0, loaded / total)) : 0;
      onProgress({ kind, ...(languagePair ? { languagePair } : {}), loaded, total, ratio });
    });
  };
}
