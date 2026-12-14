import type { DownloadProgress, LanguageCode, TranslateRequest, Translator } from '../../types';
import { createDownloadMonitor, isUsableAvailability, throwIfAborted } from './shared';
import { getChromeTranslatorApi, type ChromeTranslatorInstance } from './types';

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
  private readonly resolvedCache = new Map<string, ChromeTranslatorInstance>();
  private generation = 0;

  private getPairKey(source: LanguageCode, target: LanguageCode): string {
    return `${source}->${target}`;
  }

  private async getOrCreateTranslator(
    sourceLanguage: LanguageCode,
    targetLanguage: LanguageCode,
    signal?: AbortSignal,
    onProgress?: (progress: DownloadProgress) => void,
  ): Promise<ChromeTranslatorInstance> {
    const key = this.getPairKey(sourceLanguage, targetLanguage);
    const resolved = this.resolvedCache.get(key);
    if (resolved) {
      return resolved;
    }

    const pending = this.pendingCache.get(key);
    if (pending) {
      return pending;
    }

    const api = getChromeTranslatorApi();
    if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
      throw new Error('Chrome Translator API is not available.');
    }

    const expectedGeneration = this.generation;
    const creationPromise = (async () => {
      const status = await api.availability({ sourceLanguage, targetLanguage });
      if (!isUsableAvailability(status)) {
        throw new Error(
          `Chrome Translator unavailable for ${sourceLanguage} -> ${targetLanguage} (${status}).`,
        );
      }
      throwIfAborted(signal);

      const monitor = createDownloadMonitor('translator', onProgress, {
        source: sourceLanguage,
        target: targetLanguage,
      });

      const instance = await api.create({
        sourceLanguage,
        targetLanguage,
        ...(signal ? { signal } : {}),
        ...(monitor ? { monitor } : {}),
      });

      if (this.generation !== expectedGeneration) {
        instance.destroy?.();
        throw new Error('ChromeTranslator was disposed during initialization.');
      }

      this.resolvedCache.set(key, instance);
      return instance;
    })();

    this.pendingCache.set(key, creationPromise);

    try {
      return await creationPromise;
    } finally {
      if (this.pendingCache.get(key) === creationPromise) {
        this.pendingCache.delete(key);
      }
    }
  }

  async translate(request: TranslateRequest): Promise<string> {
    throwIfAborted(request.signal);

    if (request.sourceLanguage === request.targetLanguage) {
      return request.text;
    }

    const translator = await this.getOrCreateTranslator(
      request.sourceLanguage,
      request.targetLanguage,
      request.signal,
      request.onProgress,
    );
    throwIfAborted(request.signal);

    if (typeof translator.translateStreaming === 'function') {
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

  dispose(): void {
    this.generation += 1;
    const resolved = Array.from(this.resolvedCache.values());
    this.resolvedCache.clear();
    const pending = Array.from(this.pendingCache.values());
    this.pendingCache.clear();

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
