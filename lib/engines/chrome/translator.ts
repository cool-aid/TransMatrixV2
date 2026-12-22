import type { DownloadProgress, LanguageCode, TranslateRequest, Translator } from '../../types';
import {
  createAbortError,
  createDownloadMonitor,
  getBuiltInAiBrand,
  isAbortError,
  isUsableAvailability,
  isUserActivationError,
  throwIfAborted,
} from './shared';
import { getChromeTranslatorApi, type ChromeTranslatorInstance } from './types';

function isUnknownTranslatorError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return typeof error === 'string' && /other generic failures occurred/i.test(error);
  }
  const errorLike = error as { name?: unknown; message?: unknown };
  if (errorLike.name === 'UnknownError') {
    return true;
  }
  return (
    typeof errorLike.message === 'string' &&
    /other generic failures occurred/i.test(errorLike.message)
  );
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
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
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function isReadableStream(stream: unknown): stream is ReadableStream<string> {
  return (
    typeof stream === 'object' &&
    stream !== null &&
    typeof (stream as { getReader?: unknown }).getReader === 'function'
  );
}

async function* iterateStringStream(
  stream: AsyncIterable<string> | ReadableStream<string>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  if (typeof (stream as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') {
    for await (const chunk of stream as AsyncIterable<string>) {
      throwIfAborted(signal);
      if (typeof chunk === 'string') {
        yield chunk;
      }
    }
    return;
  }

  if (isReadableStream(stream)) {
    const reader = stream.getReader();
    try {
      while (true) {
        throwIfAborted(signal);
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (typeof value === 'string') {
          yield value;
        }
      }
    } finally {
      try {
        if (signal?.aborted) {
          await reader.cancel();
        }
      } catch {
        // Ignore cancel errors during cleanup.
      }
      reader.releaseLock();
    }
  }
}

export class ChromeTranslator implements Translator {
  readonly engine = 'chrome' as const;
  private readonly pendingCache = new Map<string, Promise<ChromeTranslatorInstance>>();
  private readonly pendingProgressListeners = new Map<
    string,
    Set<(progress: DownloadProgress) => void>
  >();
  private readonly resolvedCache = new Map<string, ChromeTranslatorInstance>();
  private generation = 0;

  private getPairKey(source: LanguageCode, target: LanguageCode): string {
    return `${source}->${target}`;
  }

  private getOrCreateProgressListeners(key: string): Set<(progress: DownloadProgress) => void> {
    let listeners = this.pendingProgressListeners.get(key);
    if (!listeners) {
      listeners = new Set();
      this.pendingProgressListeners.set(key, listeners);
    }
    return listeners;
  }

  private async getOrCreateTranslator(
    sourceLanguage: LanguageCode,
    targetLanguage: LanguageCode,
    signal?: AbortSignal,
    onProgress?: (progress: DownloadProgress) => void,
  ): Promise<ChromeTranslatorInstance> {
    throwIfAborted(signal);

    const key = this.getPairKey(sourceLanguage, targetLanguage);
    const resolved = this.resolvedCache.get(key);
    if (resolved) {
      return resolved;
    }

    const listeners = this.getOrCreateProgressListeners(key);
    if (onProgress) {
      listeners.add(onProgress);
    }

    let pending = this.pendingCache.get(key);
    if (!pending) {
      const api = getChromeTranslatorApi();
      if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
        if (onProgress) {
          listeners.delete(onProgress);
        }
        throw new Error(`${getBuiltInAiBrand().browserName} Translator API is not available.`);
      }

      const expectedGeneration = this.generation;

      // Do not bind shared translator creation to the first caller's AbortSignal:
      // cancelling one session must not reject or wedge subsequent callers for the same pair.
      const creationPromise = (async () => {
        const status = await api.availability({ sourceLanguage, targetLanguage });
        if (!isUsableAvailability(status)) {
          throw new Error(
            `${getBuiltInAiBrand().browserName} Translator unavailable for ${sourceLanguage} -> ${targetLanguage} (${status}).`,
          );
        }

        const monitor =
          status === 'available'
            ? undefined
            : createDownloadMonitor(
                'translator',
                (progress) => {
                  for (const listener of [...listeners]) {
                    listener(progress);
                  }
                },
                {
                  source: sourceLanguage,
                  target: targetLanguage,
                },
              );

        const createOptions = {
          sourceLanguage,
          targetLanguage,
          ...(monitor ? { monitor } : {}),
        };

        let instance: ChromeTranslatorInstance;
        try {
          instance = await api.create(createOptions);
        } catch (error) {
          if (this.generation !== expectedGeneration || !isUnknownTranslatorError(error)) {
            throw error;
          }
          // Retry once on transient UnknownError ("Other generic failures occurred.")
          // when the browser's background translation worker restarts mid-creation.
          instance = await api.create(createOptions);
        }

        if (this.generation !== expectedGeneration) {
          instance.destroy?.();
          throw new Error('ChromeTranslator was disposed during initialization.');
        }

        this.resolvedCache.set(key, instance);
        return instance;
      })();

      const managedPromise = creationPromise.finally(() => {
        if (this.pendingCache.get(key) === managedPromise) {
          this.pendingCache.delete(key);
          this.pendingProgressListeners.delete(key);
        }
      });

      this.pendingCache.set(key, managedPromise);
      pending = managedPromise;
    }

    try {
      return await raceWithSignal(pending, signal);
    } finally {
      if (onProgress) {
        listeners.delete(onProgress);
      }
    }
  }

  private evictTranslator(key: string, instance: ChromeTranslatorInstance): void {
    if (this.resolvedCache.get(key) === instance) {
      this.resolvedCache.delete(key);
    }
    try {
      instance.destroy?.();
    } catch {
      // Ignore cleanup errors on dead or already-destroyed translator handles.
    }
  }

  private async executeTranslation(
    translator: ChromeTranslatorInstance,
    request: TranslateRequest,
    allowStreaming: boolean,
  ): Promise<string> {
    if (allowStreaming && typeof translator.translateStreaming === 'function') {
      const stream = translator.translateStreaming(
        request.text,
        request.signal ? { signal: request.signal } : undefined,
      );

      let accumulated = '';
      for await (const chunk of iterateStringStream(stream, request.signal)) {
        if (chunk.length === 0) {
          continue;
        }

        let delta: string;
        if (accumulated.length === 0) {
          accumulated = chunk;
          delta = chunk;
        } else if (chunk.length > accumulated.length && chunk.startsWith(accumulated)) {
          // Cumulative streaming chunk: slice off the already-emitted prefix.
          delta = chunk.slice(accumulated.length);
          accumulated = chunk;
        } else {
          // Incremental delta chunk.
          delta = chunk;
          accumulated += chunk;
        }

        if (delta.length > 0) {
          request.onChunk?.(accumulated, delta);
        }
      }

      throwIfAborted(request.signal);
      return accumulated;
    }

    const translated = await translator.translate(
      request.text,
      request.signal ? { signal: request.signal } : undefined,
    );
    throwIfAborted(request.signal);

    if (translated.length > 0) {
      request.onChunk?.(translated, translated);
    }
    return translated;
  }

  async translate(request: TranslateRequest): Promise<string> {
    throwIfAborted(request.signal);

    if (request.sourceLanguage === request.targetLanguage) {
      return request.text;
    }

    const key = this.getPairKey(request.sourceLanguage, request.targetLanguage);
    const fromCache = this.resolvedCache.has(key);
    const translator = await this.getOrCreateTranslator(
      request.sourceLanguage,
      request.targetLanguage,
      request.signal,
      request.onProgress,
    );
    throwIfAborted(request.signal);

    const usedStreaming = typeof translator.translateStreaming === 'function';
    try {
      return await this.executeTranslation(translator, request, true);
    } catch (error) {
      if (isAbortError(error) || isUserActivationError(error) || request.signal?.aborted) {
        throw error;
      }

      // Evict poisoned instance so subsequent requests don't reuse a dead IPC handle.
      this.evictTranslator(key, translator);

      const canFallbackToNonStreaming =
        !fromCache && usedStreaming && typeof translator.translate === 'function';
      const shouldRetry =
        fromCache || canFallbackToNonStreaming || isUnknownTranslatorError(error);
      if (!shouldRetry) {
        throw error;
      }

      const freshTranslator = await this.getOrCreateTranslator(
        request.sourceLanguage,
        request.targetLanguage,
        request.signal,
        request.onProgress,
      );
      throwIfAborted(request.signal);

      try {
        return await this.executeTranslation(
          freshTranslator,
          request,
          !canFallbackToNonStreaming,
        );
      } catch (retryError) {
        if (
          !isAbortError(retryError) &&
          !isUserActivationError(retryError) &&
          !request.signal?.aborted
        ) {
          this.evictTranslator(key, freshTranslator);
        }
        throw retryError;
      }
    }
  }

  dispose(): void {
    this.generation += 1;
    const resolved = Array.from(this.resolvedCache.values());
    this.resolvedCache.clear();
    const pending = Array.from(this.pendingCache.values());
    this.pendingCache.clear();
    this.pendingProgressListeners.clear();

    for (const instance of resolved) {
      instance.destroy?.();
    }

    for (const promise of pending) {
      void promise
        .then((instance) => {
          instance.destroy?.();
        })
        .catch(() => {
          // Ignore failed creations during cleanup.
        });
    }
  }
}
