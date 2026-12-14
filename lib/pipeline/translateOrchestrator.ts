import {
  SessionCache,
  buildSessionCacheKey,
  truncateSelection,
} from '@/lib/cache';
import { MAX_SELECTION_LENGTH } from '@/lib/constants';
import { EngineRegistry } from '@/lib/engines';
import type {
  AlignTargetInput,
  DownloadProgress,
  EngineMode,
  EngineResolution,
  LanguageCode,
  Settings,
  ThinkingMode,
  TranslationRowState,
  TranslationSessionState,
} from '@/lib/types';

export interface TranslationOrchestratorOptions {
  cache?: SessionCache;
  registry?: EngineRegistry;
}

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tm-session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function createAbortError(message = 'Operation aborted.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: unknown }).name === 'AbortError';
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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

function buildEngineCacheKey(
  activeEngine: EngineMode,
  modelName: string | undefined,
  thinkingMode: ThinkingMode,
): string {
  return `${activeEngine}:${modelName ?? ''}:${thinkingMode}`;
}

function cloneRowState(row: TranslationRowState): TranslationRowState {
  return {
    ...row,
    ...(row.downloadProgress ? { downloadProgress: { ...row.downloadProgress } } : {}),
    grammar: { ...row.grammar },
  };
}

function cloneSessionState(state: TranslationSessionState): TranslationSessionState {
  return {
    ...state,
    ...(state.downloadProgress ? { downloadProgress: { ...state.downloadProgress } } : {}),
    notices: [...state.notices],
    rows: state.rows.map(cloneRowState),
  };
}

function dedupeLanguages(languages: readonly LanguageCode[]): LanguageCode[] {
  return Array.from(new Set(languages));
}

/**
 * Coordinates selection truncation, language detection, session caching, parallel target
 * translations, background phrase alignment, and on-demand grammar explanations.
 */
export class TranslationOrchestrator {
  private readonly cache: SessionCache;
  private readonly registry: EngineRegistry;

  private activeController: AbortController | null = null;
  private activeSessionId: string | null = null;
  private activeCacheKey: string | null = null;
  private activeResolution: EngineResolution | null = null;
  private currentState: TranslationSessionState | null = null;

  constructor(options: TranslationOrchestratorOptions = {}) {
    this.cache = options.cache ?? new SessionCache();
    this.registry = options.registry ?? new EngineRegistry();
  }

  getState(): TranslationSessionState | null {
    return this.currentState ? cloneSessionState(this.currentState) : null;
  }

  cancel(): void {
    this.activeSessionId = null;
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
  }

  async translate(
    rawText: string,
    settings: Settings,
    onStateChange: (state: TranslationSessionState) => void,
  ): Promise<TranslationSessionState> {
    this.cancel();

    const sessionId = createSessionId();
    const controller = new AbortController();
    const { signal } = controller;

    this.activeController = controller;
    this.activeSessionId = sessionId;
    this.activeCacheKey = null;
    this.activeResolution = null;

    const isCurrentSession = (): boolean =>
      this.activeSessionId === sessionId && !signal.aborted;

    const emit = (state: TranslationSessionState): void => {
      if (!isCurrentSession()) return;
      this.currentState = state;
      onStateChange(cloneSessionState(state));
    };

    const truncated = truncateSelection(rawText);
    const targetLanguages = dedupeLanguages(settings.targetLanguages);
    const notices: string[] = [];

    if (truncated.wasTruncated) {
      notices.push(
        `Selection exceeded ${MAX_SELECTION_LENGTH} characters (${truncated.originalLength} chars) and was truncated.`,
      );
    }

    const state: TranslationSessionState = {
      sessionId,
      sourceText: truncated.text,
      wasTruncated: truncated.wasTruncated,
      originalLength: truncated.originalLength,
      detectedSourceLanguage: settings.sourceLanguage === 'auto' ? null : settings.sourceLanguage,
      activeEngine: null,
      notices,
      rows: targetLanguages.map((targetLanguage) => ({
        targetLanguage,
        status: truncated.text.length > 0 ? 'loading' : 'idle',
        text: '',
        grammar: { status: 'idle' },
      })),
      alignmentStatus: truncated.text.length > 0 ? 'idle' : 'unavailable',
      alignment: null,
      reasonerAvailable: false,
      fromCache: false,
    };

    if (truncated.text.length === 0) {
      emit(state);
      return cloneSessionState(state);
    }

    emit(state);

    let resolution: EngineResolution;
    try {
      resolution = await raceWithAbort(this.registry.resolve(settings), signal);
    } catch (err) {
      if (!isCurrentSession() || isAbortError(err)) {
        return cloneSessionState(this.currentState ?? state);
      }
      throw err;
    }
    if (!isCurrentSession()) {
      return cloneSessionState(this.currentState ?? state);
    }

    state.activeEngine = resolution.activeEngine;
    state.modelName = resolution.modelName;
    state.reasonerAvailable = resolution.reasoner !== null;
    if (resolution.fallbackNotice) {
      state.notices.push(resolution.fallbackNotice);
    }
    if (!resolution.reasoner) {
      state.alignmentStatus = 'unavailable';
    }

    const engineKey = buildEngineCacheKey(
      resolution.activeEngine,
      resolution.modelName,
      settings.thinkingMode,
    );
    const cacheKey = buildSessionCacheKey({
      text: truncated.text,
      sourceLanguage: settings.sourceLanguage,
      targetLanguages,
      engineKey,
    });

    this.activeCacheKey = cacheKey;
    this.activeResolution = resolution;

    // Check session cache after engine resolution so activeEngine/modelName/thinkingMode isolate entries.
    const cached = this.cache.get(cacheKey);
    const hasAllTranslations =
      cached !== undefined &&
      targetLanguages.every((lang) => typeof cached.translations[lang] === 'string') &&
      (settings.sourceLanguage !== 'auto' || cached.detectedSourceLanguage !== null);

    if (cached && hasAllTranslations) {
      state.detectedSourceLanguage =
        settings.sourceLanguage === 'auto'
          ? cached.detectedSourceLanguage
          : settings.sourceLanguage;
      state.fromCache = true;
      state.alignment = cached.alignmentResult;
      state.alignmentStatus = cached.alignmentResult ? 'done' : 'unavailable';
      state.rows = targetLanguages.map((targetLanguage) => {
        const cachedGrammar = this.cache.getGrammarExplanation(
          cacheKey,
          targetLanguage,
          settings.grammarLanguage,
        );
        return {
          targetLanguage,
          status: 'done',
          text: cached.translations[targetLanguage] ?? '',
          grammar: cachedGrammar
            ? { status: 'done', data: cachedGrammar }
            : { status: 'idle' },
        };
      });

      emit(state);
      return cloneSessionState(state);
    }

    emit(state);

    // Resolve source language: explicit source skips LanguageDetector; 'auto' runs detection.
    let sourceLanguage: LanguageCode;
    if (settings.sourceLanguage !== 'auto') {
      sourceLanguage = settings.sourceLanguage;
      state.detectedSourceLanguage = sourceLanguage;
    } else {
      try {
        const detected = await resolution.detector.detect(truncated.text, {
          signal,
          onProgress: (progress: DownloadProgress) => {
            if (!isCurrentSession()) return;
            state.downloadProgress = progress;
            emit(state);
          },
        });

        if (!isCurrentSession()) {
          return cloneSessionState(this.currentState ?? state);
        }

        state.downloadProgress = undefined;

        if (!detected?.language) {
          const message = 'Could not detect source language automatically.';
          state.notices.push(message);
          state.alignmentStatus = 'unavailable';
          for (const row of state.rows) {
            row.status = 'error';
            row.error = message;
          }
          emit(state);
          return cloneSessionState(state);
        }

        sourceLanguage = detected.language;
        state.detectedSourceLanguage = sourceLanguage;
        this.cache.setDetectedSourceLanguage(cacheKey, sourceLanguage);
        emit(state);
      } catch (err) {
        if (!isCurrentSession() || isAbortError(err)) {
          return cloneSessionState(this.currentState ?? state);
        }
        const message = getErrorMessage(err);
        state.downloadProgress = undefined;
        state.notices.push(message);
        state.alignmentStatus = 'unavailable';
        for (const row of state.rows) {
          row.status = 'error';
          row.error = message;
        }
        emit(state);
        return cloneSessionState(state);
      }
    }

    // Execute all 1..3 target translations in parallel with per-row error isolation.
    try {
      await raceWithAbort(
        Promise.allSettled(
          targetLanguages.map(async (targetLanguage) => {
            const findRow = (): TranslationRowState | undefined =>
              state.rows.find((r) => r.targetLanguage === targetLanguage);

            try {
              const translated = await resolution.translator.translate({
                text: truncated.text,
                sourceLanguage,
                targetLanguage,
                signal,
                onThinking: (isThinking) => {
                  if (!isCurrentSession()) return;
                  const row = findRow();
                  if (!row || row.status === 'done' || row.status === 'error') return;
                  row.status = isThinking
                    ? 'thinking'
                    : row.text.length > 0
                      ? 'streaming'
                      : 'loading';
                  emit(state);
                },
                onChunk: (accumulatedText) => {
                  if (!isCurrentSession()) return;
                  const row = findRow();
                  if (!row || row.status === 'done' || row.status === 'error') return;
                  row.status = 'streaming';
                  row.text = accumulatedText;
                  emit(state);
                },
                onProgress: (progress) => {
                  if (!isCurrentSession()) return;
                  const row = findRow();
                  if (!row) return;
                  row.downloadProgress = progress;
                  state.downloadProgress = progress;
                  emit(state);
                },
              });

              if (!isCurrentSession()) return;

              const row = findRow();
              if (row) {
                row.status = 'done';
                row.text = translated;
                row.error = undefined;
                row.downloadProgress = undefined;
              }
              this.cache.setTranslation(cacheKey, targetLanguage, translated);
              emit(state);
            } catch (err) {
              if (!isCurrentSession() || isAbortError(err)) {
                return;
              }
              const row = findRow();
              if (row) {
                row.status = 'error';
                row.error = getErrorMessage(err);
                row.downloadProgress = undefined;
              }
              emit(state);
            }
          }),
        ),
        signal,
      );
    } catch (err) {
      if (!isCurrentSession() || isAbortError(err)) {
        return cloneSessionState(this.currentState ?? state);
      }
      throw err;
    }

    if (!isCurrentSession()) {
      return cloneSessionState(this.currentState ?? state);
    }

    state.downloadProgress = undefined;

    // Run background phrase alignment after translations finish for rows that succeeded.
    const succeededTargets: AlignTargetInput[] = state.rows
      .filter((row) => row.status === 'done' && row.text.trim().length > 0)
      .map((row) => ({ language: row.targetLanguage, text: row.text }));

    if (!resolution.reasoner || succeededTargets.length === 0) {
      state.alignmentStatus = 'unavailable';
      state.alignment = null;
      emit(state);
      return cloneSessionState(state);
    }

    state.alignmentStatus = 'loading';
    emit(state);

    let alignmentResult = null;
    try {
      alignmentResult = await raceWithAbort(
        resolution.reasoner.align({
          sourceLanguage,
          sourceText: truncated.text,
          targets: succeededTargets,
          signal,
          onProgress: (progress) => {
            if (!isCurrentSession()) return;
            state.downloadProgress = progress;
            emit(state);
          },
        }),
        signal,
      );
    } catch {
      alignmentResult = null;
    }

    if (!isCurrentSession()) {
      return cloneSessionState(this.currentState ?? state);
    }

    state.downloadProgress = undefined;

    if (alignmentResult) {
      state.alignment = alignmentResult;
      state.alignmentStatus = 'done';
      this.cache.setAlignmentResult(cacheKey, alignmentResult);
    } else {
      state.alignment = null;
      state.alignmentStatus = 'unavailable';
    }

    emit(state);
    return cloneSessionState(state);
  }

  async explainGrammar(
    targetLanguage: LanguageCode,
    settings: Settings,
    onStateChange: (state: TranslationSessionState) => void,
  ): Promise<void> {
    const state = this.currentState;
    const resolution = this.activeResolution;
    const cacheKey = this.activeCacheKey;
    const sessionId = this.activeSessionId;
    const signal = this.activeController?.signal;

    if (!state || !resolution || !cacheKey || !sessionId || signal?.aborted) {
      return;
    }

    const row = state.rows.find((r) => r.targetLanguage === targetLanguage);
    if (!row || row.status !== 'done') {
      return;
    }

    const isCurrentSession = (): boolean =>
      this.activeSessionId === sessionId && !signal?.aborted;

    const emit = (): void => {
      if (!isCurrentSession()) return;
      onStateChange(cloneSessionState(state));
    };

    const cachedGrammar = this.cache.getGrammarExplanation(
      cacheKey,
      targetLanguage,
      settings.grammarLanguage,
    );
    if (cachedGrammar) {
      row.grammar = { status: 'done', data: cachedGrammar };
      emit();
      return;
    }

    const reasoner = resolution.reasoner;
    if (!reasoner) {
      row.grammar = {
        status: 'error',
        error: 'Grammar explanation is unavailable without a reasoning model.',
      };
      emit();
      return;
    }

    const sourceLanguage = state.detectedSourceLanguage;
    if (!sourceLanguage) {
      return;
    }

    row.grammar = { status: 'loading' };
    emit();

    try {
      const explanation = await reasoner.explainGrammar({
        sourceLanguage,
        sourceText: state.sourceText,
        targetLanguage,
        targetText: row.text,
        explanationLanguage: settings.grammarLanguage,
        signal,
        onThinking: (isThinking) => {
          if (!isCurrentSession()) return;
          if (row.grammar.status === 'done' || row.grammar.status === 'error') return;
          row.grammar = { status: isThinking ? 'thinking' : 'loading' };
          emit();
        },
        onProgress: (progress) => {
          if (!isCurrentSession()) return;
          state.downloadProgress = progress;
          emit();
        },
      });

      if (!isCurrentSession()) return;

      state.downloadProgress = undefined;

      if (explanation) {
        row.grammar = { status: 'done', data: explanation };
        this.cache.setGrammarExplanation(cacheKey, explanation);
      } else {
        row.grammar = {
          status: 'error',
          error: 'Failed to generate grammar explanation.',
        };
      }
      emit();
    } catch (err) {
      if (!isCurrentSession() || isAbortError(err)) return;
      state.downloadProgress = undefined;
      row.grammar = {
        status: 'error',
        error: getErrorMessage(err),
      };
      emit();
    }
  }
}

export function createTranslationOrchestrator(
  options?: TranslationOrchestratorOptions,
): TranslationOrchestrator {
  return new TranslationOrchestrator(options);
}
