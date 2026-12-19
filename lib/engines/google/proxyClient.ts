import type {
  GoogleDetectResponse,
  GoogleTestConnectionResponse,
  GoogleTranslateResponse,
  RuntimeMessage,
} from '@/lib/messaging/protocol';
import type {
  DetectResult,
  GoogleConnectionTestResult,
  LanguageCode,
  SourceLanguage,
} from '@/lib/types';

function createAbortError(message = 'The operation was aborted.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function sendRuntimeMessage<TResponse>(message: RuntimeMessage): Promise<TResponse> {
  return chrome.runtime.sendMessage(message) as Promise<TResponse>;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export interface TranslateViaGoogleBackgroundParams {
  text: string;
  sourceLanguage: SourceLanguage;
  targetLanguage: LanguageCode;
  signal?: AbortSignal;
}

/**
 * Sends a translation request to the background worker's Google Translate handler,
 * respecting `AbortSignal` so cancelled sessions ignore late responses.
 */
export async function translateViaGoogleBackground(
  params: TranslateViaGoogleBackgroundParams,
): Promise<{
  text: string;
  detectedSourceLanguage: LanguageCode | null;
  variant: 'free' | 'cloud-v2';
}> {
  const response = await raceWithAbort(
    sendRuntimeMessage<GoogleTranslateResponse>({
      type: 'GOOGLE_TRANSLATE',
      text: params.text,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
    }),
    params.signal,
  );

  if (!response) {
    throw new Error('No response from background service worker.');
  }
  if (!response.ok) {
    throw new Error(response.error ?? 'Google Translate request failed.');
  }

  return {
    text: response.text,
    detectedSourceLanguage: response.detectedSourceLanguage ?? null,
    variant: response.variant,
  };
}

export interface DetectViaGoogleBackgroundParams {
  text: string;
  signal?: AbortSignal;
}

/**
 * Sends a language detection request to the background worker's Google Translate handler,
 * respecting `AbortSignal` so cancelled sessions ignore late responses.
 */
export async function detectViaGoogleBackground(
  params: DetectViaGoogleBackgroundParams,
): Promise<DetectResult | null> {
  const response = await raceWithAbort(
    sendRuntimeMessage<GoogleDetectResponse>({
      type: 'GOOGLE_DETECT',
      text: params.text,
    }),
    params.signal,
  );

  if (!response) {
    throw new Error('No response from background service worker.');
  }
  if (!response.ok) {
    throw new Error(response.error ?? 'Google language detection failed.');
  }
  if (!response.language) {
    return null;
  }

  return {
    language: response.language,
    confidence: response.confidence,
  };
}

/**
 * Requests the background worker to test Google Translate connectivity.
 * When `apiKey` is `undefined`, the background worker reads the stored key from `chrome.storage.local`.
 * When `apiKey` is provided (including `''`), the background worker tests that value directly.
 */
export async function testGoogleConnectionViaBackground(
  apiKey?: string,
): Promise<GoogleConnectionTestResult> {
  try {
    const message: RuntimeMessage =
      apiKey === undefined
        ? { type: 'GOOGLE_TEST_CONNECTION' }
        : { type: 'GOOGLE_TEST_CONNECTION', apiKey: apiKey.trim() };

    const response = await sendRuntimeMessage<GoogleTestConnectionResponse>(message);
    if (!response) {
      return {
        ok: false,
        reachable: false,
        variant: apiKey?.trim() ? 'cloud-v2' : 'free',
        error: 'No response from background service worker.',
      };
    }
    return response;
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      variant: apiKey?.trim() ? 'cloud-v2' : 'free',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
