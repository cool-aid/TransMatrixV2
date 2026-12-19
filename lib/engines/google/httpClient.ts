import { SUPPORTED_LANGUAGE_CODES } from '@/lib/constants';
import type {
  GoogleConnectionTestResult,
  GoogleTranslateVariant,
  LanguageCode,
  SourceLanguage,
} from '@/lib/types';

export const GOOGLE_FREE_TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/single';
export const GOOGLE_CLOUD_V2_TRANSLATE_URL = 'https://translation.googleapis.com/language/translate/v2';
export const GOOGLE_CLOUD_V2_DETECT_URL =
  'https://translation.googleapis.com/language/translate/v2/detect';

const REQUEST_TIMEOUT_MS = 15_000;
const SUPPORTED_CODE_SET = new Set<string>(SUPPORTED_LANGUAGE_CODES);

export class GoogleTranslateError extends Error {
  readonly variant: GoogleTranslateVariant;
  readonly status?: number;
  readonly reachable: boolean;

  constructor(
    message: string,
    variant: GoogleTranslateVariant,
    options?: { status?: number; reachable?: boolean },
  ) {
    super(message);
    this.name = 'GoogleTranslateError';
    this.variant = variant;
    this.status = options?.status;
    this.reachable = options?.reachable ?? true;
  }
}

/**
 * Maps a TransMatrix language code to Google Translate's expected language code.
 */
export function toGoogleLanguageCode(lang: SourceLanguage): string {
  if (lang === 'auto') {
    return 'auto';
  }
  if (lang === 'zh') {
    return 'zh-CN';
  }
  return lang;
}

/**
 * Normalizes a Google Translate language code (e.g. "zh-CN", "zh-Hans", "zh-TW", "en-US")
 * back to a supported TransMatrix LanguageCode, or returns null if unsupported.
 */
export function normalizeGoogleLanguageCode(raw?: string | null): LanguageCode | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (!base || !SUPPORTED_CODE_SET.has(base)) {
    return null;
  }
  return base as LanguageCode;
}

interface GoogleCloudErrorPayload {
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{
      reason?: string;
      message?: string;
    }>;
  };
}

function normalizeHttpError(
  status: number,
  bodyText: string,
  variant: GoogleTranslateVariant,
): GoogleTranslateError {
  let apiMessage = '';
  let reason = '';

  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as GoogleCloudErrorPayload;
      apiMessage = parsed.error?.message?.trim() ?? '';
      reason = parsed.error?.errors?.[0]?.reason?.trim() ?? '';
    } catch {
      apiMessage = '';
    }
  }

  const combined = `${reason} ${apiMessage}`.toLowerCase();

  if (status === 429 || /ratelimit|dailylimit|quota|userlimitexceeded/.test(combined)) {
    const label = variant === 'cloud-v2' ? 'Google Cloud Translate' : 'Google Translate';
    return new GoogleTranslateError(
      `${label} quota or rate limit exceeded (HTTP ${status}). Try again later${variant === 'free' ? ' or add a Cloud API v2 key' : ''}.`,
      variant,
      { status, reachable: true },
    );
  }

  if (status === 400 || status === 403) {
    if (variant === 'cloud-v2') {
      if (/keyinvalid|api key not valid|invalid.*key|api_key_invalid/.test(combined)) {
        return new GoogleTranslateError(
          `Invalid Google Cloud API key (HTTP ${status}). Check your key in Google Translate settings.`,
          variant,
          { status, reachable: true },
        );
      }
      if (/accessnotconfigured|has not been used|disabled|forbidden|permission/.test(combined)) {
        return new GoogleTranslateError(
          `Google Cloud Translation API is not enabled or access was denied (HTTP ${status}). Enable the Cloud Translation API for this key.`,
          variant,
          { status, reachable: true },
        );
      }
    }
    const detail = apiMessage ? `: ${apiMessage}` : '';
    return new GoogleTranslateError(
      `Google Translate request failed (HTTP ${status})${detail}`,
      variant,
      { status, reachable: true },
    );
  }

  const detail = apiMessage ? `: ${apiMessage}` : '';
  return new GoogleTranslateError(
    `Google Translate returned HTTP ${status}${detail}`,
    variant,
    { status, reachable: true },
  );
}

function normalizeNetworkError(
  err: unknown,
  variant: GoogleTranslateVariant,
  timedOut: boolean,
): GoogleTranslateError {
  if (err instanceof GoogleTranslateError) {
    return err;
  }
  if (timedOut) {
    return new GoogleTranslateError(
      'Google Translate request timed out. Check your internet connection and try again.',
      variant,
      { reachable: false },
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(message)) {
    return new GoogleTranslateError(
      'Could not reach Google Translate. Check your internet connection and try again.',
      variant,
      { reachable: false },
    );
  }
  return new GoogleTranslateError(
    `Google Translate request failed: ${message}`,
    variant,
    { reachable: false },
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  variant: GoogleTranslateVariant,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  const onExternalAbort = (): void => {
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    throw normalizeNetworkError(err, variant, timedOut);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface TranslateWithGoogleParams {
  text: string;
  sourceLanguage: SourceLanguage;
  targetLanguage: LanguageCode;
  apiKey?: string;
  signal?: AbortSignal;
}

export interface TranslateWithGoogleResult {
  text: string;
  detectedSourceLanguage: LanguageCode | null;
  variant: GoogleTranslateVariant;
}

/**
 * Translates text using either Google Cloud Translation API v2 (when `apiKey` is provided)
 * or the free Google Translate web endpoint. Runs exclusively in the background service worker.
 */
export async function translateWithGoogle(
  params: TranslateWithGoogleParams,
): Promise<TranslateWithGoogleResult> {
  const trimmedKey = params.apiKey?.trim() ?? '';
  const variant: GoogleTranslateVariant = trimmedKey ? 'cloud-v2' : 'free';

  if (variant === 'cloud-v2') {
    const url = `${GOOGLE_CLOUD_V2_TRANSLATE_URL}?key=${encodeURIComponent(trimmedKey)}`;
    const body: Record<string, string> = {
      q: params.text,
      target: toGoogleLanguageCode(params.targetLanguage),
      format: 'text',
    };
    if (params.sourceLanguage !== 'auto') {
      body.source = toGoogleLanguageCode(params.sourceLanguage);
    }

    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      variant,
      params.signal,
    );

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw normalizeHttpError(response.status, errorBody, variant);
    }

    const data = (await response.json()) as {
      data?: {
        translations?: Array<{
          translatedText?: string;
          detectedSourceLanguage?: string;
        }>;
      };
    };

    const first = data?.data?.translations?.[0];
    if (typeof first?.translatedText !== 'string') {
      throw new GoogleTranslateError(
        'Google Cloud Translate returned an empty or unexpected response.',
        variant,
        { status: response.status, reachable: true },
      );
    }

    return {
      text: first.translatedText,
      detectedSourceLanguage: normalizeGoogleLanguageCode(first.detectedSourceLanguage),
      variant,
    };
  }

  const search = new URLSearchParams({
    client: 'gtx',
    dt: 't',
    sl: toGoogleLanguageCode(params.sourceLanguage),
    tl: toGoogleLanguageCode(params.targetLanguage),
    q: params.text,
  });

  const response = await fetchWithTimeout(
    `${GOOGLE_FREE_TRANSLATE_URL}?${search.toString()}`,
    { method: 'GET' },
    variant,
    params.signal,
  );

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    throw normalizeHttpError(response.status, errorBody, variant);
  }

  const data = (await response.json()) as unknown;
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new GoogleTranslateError(
      'Google Translate returned an unexpected response.',
      variant,
      { status: response.status, reachable: true },
    );
  }

  const segments = data[0] as unknown[];
  const translatedText = segments
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
    .join('');

  const rawDetected = typeof data[2] === 'string' ? data[2] : null;

  return {
    text: translatedText,
    detectedSourceLanguage: normalizeGoogleLanguageCode(rawDetected),
    variant,
  };
}

export interface DetectWithGoogleParams {
  text: string;
  apiKey?: string;
  signal?: AbortSignal;
}

export interface DetectWithGoogleResult {
  language: LanguageCode | null;
  confidence: number;
  variant: GoogleTranslateVariant;
}

/**
 * Detects source language using Google Cloud Translation API v2 `/detect` (when `apiKey` is provided)
 * or the free Google Translate web endpoint. Runs exclusively in the background service worker.
 */
export async function detectWithGoogle(
  params: DetectWithGoogleParams,
): Promise<DetectWithGoogleResult> {
  const trimmedKey = params.apiKey?.trim() ?? '';
  const variant: GoogleTranslateVariant = trimmedKey ? 'cloud-v2' : 'free';

  if (variant === 'cloud-v2') {
    const url = `${GOOGLE_CLOUD_V2_DETECT_URL}?key=${encodeURIComponent(trimmedKey)}`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: params.text }),
      },
      variant,
      params.signal,
    );

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw normalizeHttpError(response.status, errorBody, variant);
    }

    const data = (await response.json()) as {
      data?: {
        detections?: Array<Array<{ language?: string; confidence?: number }>>;
      };
    };

    const candidates = data?.data?.detections?.[0];
    if (!Array.isArray(candidates) || candidates.length === 0) {
      return { language: null, confidence: 0, variant };
    }

    const sorted = [...candidates].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
    for (const candidate of sorted) {
      const language = normalizeGoogleLanguageCode(candidate.language);
      if (language) {
        return {
          language,
          confidence: typeof candidate.confidence === 'number' ? candidate.confidence : 1,
          variant,
        };
      }
    }

    return { language: null, confidence: 0, variant };
  }

  const search = new URLSearchParams({
    client: 'gtx',
    dt: 't',
    sl: 'auto',
    tl: 'en',
    q: params.text,
  });

  const response = await fetchWithTimeout(
    `${GOOGLE_FREE_TRANSLATE_URL}?${search.toString()}`,
    { method: 'GET' },
    variant,
    params.signal,
  );

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    throw normalizeHttpError(response.status, errorBody, variant);
  }

  const data = (await response.json()) as unknown;
  if (!Array.isArray(data)) {
    throw new GoogleTranslateError(
      'Google Translate returned an unexpected detection response.',
      variant,
      { status: response.status, reachable: true },
    );
  }

  const rawDetected = typeof data[2] === 'string' ? data[2] : null;
  const language = normalizeGoogleLanguageCode(rawDetected);
  const confidence = language
    ? typeof data[6] === 'number' && Number.isFinite(data[6])
      ? data[6]
      : 1
    : 0;

  return {
    language,
    confidence,
    variant,
  };
}

/**
 * Tests connectivity and credentials for Google Translate (Cloud API v2 when `apiKey` is
 * non-empty, otherwise the free web endpoint).
 */
export async function testGoogleConnection(apiKey?: string): Promise<GoogleConnectionTestResult> {
  const trimmedKey = apiKey?.trim() ?? '';
  const variant: GoogleTranslateVariant = trimmedKey ? 'cloud-v2' : 'free';

  try {
    await translateWithGoogle({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'es',
      apiKey: trimmedKey || undefined,
    });
    return {
      ok: true,
      reachable: true,
      variant,
    };
  } catch (err) {
    if (err instanceof GoogleTranslateError) {
      return {
        ok: false,
        reachable: err.reachable,
        variant: err.variant,
        error: err.message,
      };
    }
    return {
      ok: false,
      reachable: false,
      variant,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
