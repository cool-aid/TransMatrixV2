import type { GoogleTranslateVariant, TranslateRequest, Translator } from '@/lib/types';
import { translateViaGoogleBackground } from './proxyClient';

export interface GoogleTranslatorOptions {
  variant: GoogleTranslateVariant;
}

/**
 * Content-side Translator that delegates all Google Translate HTTP calls
 * to the MV3 background service worker.
 */
export class GoogleTranslator implements Translator {
  readonly engine = 'google' as const;
  readonly modelName: GoogleTranslateVariant;

  constructor(options: GoogleTranslatorOptions) {
    this.modelName = options.variant;
  }

  async translate(request: TranslateRequest): Promise<string> {
    const result = await translateViaGoogleBackground({
      text: request.text,
      sourceLanguage: request.sourceLanguage,
      targetLanguage: request.targetLanguage,
      signal: request.signal,
    });
    return result.text;
  }
}
