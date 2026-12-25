import type { DownloadProgress, LanguageCode, TranslateRequest, Translator } from '../../types';
import { isAbortError, raceWithSignal, throwIfAborted } from '../shared';
import { createDownloadMonitor, getBuiltInAiBrand, isUsableAvailability, isUserActivationError } from './shared';
import type { ChromeTranslatorInstance } from './types';

function isUnknownTranslatorError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return typeof error === 'string' && /other generic failures occurred/i.test(error);
  }
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === 'UnknownError' || (typeof message === 'string' && /other generic failures occurred/i.test(message));
}

async function* iterateStringStream(
  stream: AsyncIterable<string> | ReadableStream<string>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  if (typeof (stream as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') {
    for await (const chunk of stream as AsyncIterable<string>) {
      throwIfAborted(signal);
      if (typeof chunk === 'string') yield chunk;
    }
    return;
  }
  if (typeof (stream as { getReader?: unknown })?.getReader !== 'function') return;
  const reader = (stream as ReadableStream<string>).getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      throwIfAborted(signal);
      if (typeof next.value === 'string') yield next.value;
    }
  } finally {
    if (signal?.aborted) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class ChromeTranslator implements Translator {
  readonly engine = 'chrome' as const;
  private readonly pendingCache = new Map<string, Promise<ChromeTranslatorInstance>>();
  private readonly pendingProgressListeners = new Map<string, Set<(p: DownloadProgress) => void>>();
  private readonly resolvedCache = new Map<string, ChromeTranslatorInstance>();
  private generation = 0;

  private async getAvailability(sourceLanguage: LanguageCode, targetLanguage: LanguageCode): Promise<string | undefined> {
    const api = globalThis.Translator;
    if (!api || typeof api.availability !== 'function') return undefined;
    return api.availability({ sourceLanguage, targetLanguage });
  }

  private async getOrCreateTranslator(
    sourceLanguage: LanguageCode, targetLanguage: LanguageCode,
    signal?: AbortSignal, onProgress?: (progress: DownloadProgress) => void,
  ): Promise<ChromeTranslatorInstance> {
    throwIfAborted(signal);
    const key = `${sourceLanguage}->${targetLanguage}`;
    const resolved = this.resolvedCache.get(key);
    if (resolved) return resolved;

    let listeners = this.pendingProgressListeners.get(key);
    if (!listeners) this.pendingProgressListeners.set(key, (listeners = new Set()));
    if (onProgress) listeners.add(onProgress);

    let pending = this.pendingCache.get(key);
    if (!pending) {
      const api = globalThis.Translator;
      if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
        if (onProgress) listeners.delete(onProgress);
        throw new Error(`${getBuiltInAiBrand().browserName} Translator API is not available.`);
      }
      const expectedGen = this.generation;
      const creation = (async () => {
        const status = await api.availability({ sourceLanguage, targetLanguage });
        if (!isUsableAvailability(status)) {
          throw new Error(`${getBuiltInAiBrand().browserName} Translator unavailable for ${sourceLanguage} -> ${targetLanguage} (${status}).`);
        }
        const monitor = status === 'available'
          ? undefined
          : createDownloadMonitor('translator', (p) => { for (const l of [...listeners!]) l(p); }, { source: sourceLanguage, target: targetLanguage });
        const createOpts = { sourceLanguage, targetLanguage, ...(monitor ? { monitor } : {}) };

        let instance: ChromeTranslatorInstance;
        try { instance = await api.create(createOpts); }
        catch (error) {
          if (this.generation !== expectedGen || !isUnknownTranslatorError(error)) throw error;
          instance = await api.create(createOpts);
        }
        if (this.generation !== expectedGen) {
          instance.destroy?.();
          throw new Error('ChromeTranslator was disposed during initialization.');
        }
        this.resolvedCache.set(key, instance);
        return instance;
      })().finally(() => {
        if (this.pendingCache.get(key) === creation) {
          this.pendingCache.delete(key);
          this.pendingProgressListeners.delete(key);
        }
      });
      this.pendingCache.set(key, (pending = creation));
    }

    try { return await raceWithSignal(pending, signal); }
    finally { if (onProgress) listeners.delete(onProgress); }
  }

  private evictTranslator(key: string, instance: ChromeTranslatorInstance): void {
    if (this.resolvedCache.get(key) === instance) this.resolvedCache.delete(key);
    try { instance.destroy?.(); } catch { /* ignore */ }
  }

  private async executeTranslation(
    translator: ChromeTranslatorInstance, request: TranslateRequest, allowStreaming: boolean,
  ): Promise<string> {
    const opts = request.signal ? { signal: request.signal } : undefined;
    if (allowStreaming && typeof translator.translateStreaming === 'function') {
      let acc = '';
      for await (const chunk of iterateStringStream(translator.translateStreaming(request.text, opts), request.signal)) {
        if (!chunk) continue;
        const isCumulative = !acc || (chunk.length > acc.length && chunk.startsWith(acc));
        const delta = isCumulative ? chunk.slice(acc.length) : chunk;
        acc = isCumulative ? chunk : acc + chunk;
        if (delta) request.onChunk?.(acc, delta);
      }
      throwIfAborted(request.signal);
      return acc;
    }
    const translated = await translator.translate(request.text, opts);
    throwIfAborted(request.signal);
    if (translated) request.onChunk?.(translated, translated);
    return translated;
  }

  private async translateDirect(request: TranslateRequest): Promise<string> {
    const key = `${request.sourceLanguage}->${request.targetLanguage}`;
    const fromCache = this.resolvedCache.has(key);
    const translator = await this.getOrCreateTranslator(request.sourceLanguage, request.targetLanguage, request.signal, request.onProgress);
    throwIfAborted(request.signal);

    const usedStreaming = typeof translator.translateStreaming === 'function';
    try {
      return await this.executeTranslation(translator, request, true);
    } catch (error) {
      if (isAbortError(error) || isUserActivationError(error) || request.signal?.aborted) throw error;
      this.evictTranslator(key, translator);
      const fallbackNonStreaming = !fromCache && usedStreaming && typeof translator.translate === 'function';
      if (!fromCache && !fallbackNonStreaming && !isUnknownTranslatorError(error)) throw error;

      const fresh = await this.getOrCreateTranslator(request.sourceLanguage, request.targetLanguage, request.signal, request.onProgress);
      throwIfAborted(request.signal);
      try {
        return await this.executeTranslation(fresh, request, !fallbackNonStreaming);
      } catch (retryError) {
        if (!isAbortError(retryError) && !isUserActivationError(retryError) && !request.signal?.aborted) {
          this.evictTranslator(key, fresh);
        }
        throw retryError;
      }
    }
  }

  async translate(request: TranslateRequest): Promise<string> {
    throwIfAborted(request.signal);
    if (request.sourceLanguage === request.targetLanguage) return request.text;

    const key = `${request.sourceLanguage}->${request.targetLanguage}`;
    if (!this.resolvedCache.has(key) && request.sourceLanguage !== 'en' && request.targetLanguage !== 'en') {
      const api = globalThis.Translator;
      if (api && typeof api.availability === 'function' && typeof api.create === 'function') {
        const directStatus = await this.getAvailability(request.sourceLanguage, request.targetLanguage);
        if (!isUsableAvailability(directStatus as import('./types').ChromeAIAvailability | undefined)) {
          const [toEn, fromEn] = await Promise.all([
            this.getAvailability(request.sourceLanguage, 'en'),
            this.getAvailability('en', request.targetLanguage),
          ]);
          if (
            isUsableAvailability(toEn as import('./types').ChromeAIAvailability | undefined) &&
            isUsableAvailability(fromEn as import('./types').ChromeAIAvailability | undefined)
          ) {
            const pivotText = await this.translateDirect({
              text: request.text,
              sourceLanguage: request.sourceLanguage,
              targetLanguage: 'en',
              signal: request.signal,
              onProgress: request.onProgress,
            });
            return this.translateDirect({
              ...request,
              text: pivotText,
              sourceLanguage: 'en',
            });
          }
        }
      }
    }

    return this.translateDirect(request);
  }

  dispose(): void {
    this.generation += 1;
    const resolved = [...this.resolvedCache.values()];
    const pending = [...this.pendingCache.values()];
    this.resolvedCache.clear();
    this.pendingCache.clear();
    this.pendingProgressListeners.clear();
    for (const instance of resolved) instance.destroy?.();
    for (const promise of pending) void promise.then((i) => i.destroy?.()).catch(() => {});
  }
}
