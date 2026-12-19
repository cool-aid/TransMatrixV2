import {
  SessionCache,
  type SessionCacheEntry,
  type SessionCacheEntryInput,
  buildSessionCacheKey,
  truncateSelection,
} from '@/lib/cache';
import {
  LOCAL_MAX_CONCURRENT_TRANSLATIONS,
  MAX_SELECTION_LENGTH,
  SUPPORTED_LANGUAGES,
} from '@/lib/constants';
import { EngineRegistry, getBuiltInAiBrand, isUserActivationError } from '@/lib/engines';
import type {
  RuntimeMessage,
  SessionCacheGetResponse,
} from '@/lib/messaging/protocol';
import type {
  AlignmentResult,
  DownloadProgress,
  EngineMode,
  EngineResolution,
  LanguageCode,
  MatchPhraseRowInput,
  SelectedPhraseInput,
  Settings,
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

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const effectiveLimit = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;

  const runners = Array.from({ length: effectiveLimit }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const item = items[idx];
      if (item !== undefined) {
        await worker(item);
      }
    }
  });

  await Promise.allSettled(runners);
}

function createAbortError(message = 'Operation aborted.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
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
): string {
  return `${activeEngine}:${modelName ?? ''}`;
}

function cloneRowState(row: TranslationRowState): TranslationRowState {
  return {
    ...row,
    ...(row.downloadProgress ? { downloadProgress: { ...row.downloadProgress } } : {}),
  };
}

function cloneSessionState(state: TranslationSessionState): TranslationSessionState {
  return {
    ...state,
    ...(state.downloadProgress ? { downloadProgress: { ...state.downloadProgress } } : {}),
    notices: [...state.notices],
    sourceGrammar: { ...state.sourceGrammar },
    rows: state.rows.map(cloneRowState),
  };
}

function dedupeLanguages(languages: readonly LanguageCode[]): LanguageCode[] {
  return Array.from(new Set(languages));
}

function filterTargetLanguages(
  languages: readonly LanguageCode[],
  sourceLanguage: LanguageCode | null,
): LanguageCode[] {
  if (!sourceLanguage) return [...languages];
  return languages.filter((lang) => lang !== sourceLanguage);
}

function getLanguageDisplayName(code: LanguageCode): string {
  return SUPPORTED_LANGUAGES.find((lang) => lang.code === code)?.name ?? code;
}

async function readBackgroundSessionCache(key: string): Promise<SessionCacheEntry | null> {
  try {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
      return null;
    }
    const msg: RuntimeMessage = { type: 'SESSION_CACHE_GET', key };
    const response = (await chrome.runtime.sendMessage(msg)) as
      | SessionCacheGetResponse
      | undefined;
    if (response?.ok && response.entry) {
      return response.entry;
    }
  } catch {
    // Ignore background cache errors so translation proceeds uninterrupted.
  }
  return null;
}

function writeBackgroundSessionCache(key: string, entry: SessionCacheEntryInput): void {
  try {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
      return;
    }
    const msg: RuntimeMessage = { type: 'SESSION_CACHE_SET', key, entry };
    void Promise.resolve(chrome.runtime.sendMessage(msg)).catch(() => undefined);
  } catch {
    // Ignore background cache write errors.
  }
}

/**
 * Coordinates selection truncation, language detection, session caching, parallel target
 * translations, background phrase alignment, and on-demand grammar explanations.
 */
export class TranslationOrchestrator {
  private readonly cache: SessionCache;
  private readonly registry: EngineRegistry;

  private activeController: AbortController | null = null;
  private matchController: AbortController | null = null;
  private activeSessionId: string | null = null;
  private activeCacheKey: string | null = null;
  private activeResolution: EngineResolution | null = null;
  private currentState: TranslationSessionState | null = null;
  private phraseMatchCache = new Map<string, AlignmentResult | null>();

  constructor(options: TranslationOrchestratorOptions = {}) {
    this.cache = options.cache ?? new SessionCache();
    this.registry = options.registry ?? new EngineRegistry();
  }

  getState(): TranslationSessionState | null {
    return this.currentState ? cloneSessionState(this.currentState) : null;
  }

  cancel(): void {
    this.activeSessionId = null;
    if (this.matchController) {
      this.matchController.abort();
      this.matchController = null;
    }
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
  }

  dispose(): void {
    this.cancel();
    this.registry.dispose();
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
    this.phraseMatchCache = new Map();

    const isCurrentSession = (): boolean =>
      this.activeSessionId === sessionId && !signal.aborted;

    const emit = (state: TranslationSessionState): void => {
      if (!isCurrentSession()) return;
      this.currentState = state;
      onStateChange(cloneSessionState(state));
    };

    const truncated = truncateSelection(rawText);
    const configuredTargetLanguages = dedupeLanguages(settings.targetLanguages);
    const explicitSourceLanguage =
      settings.sourceLanguage === 'auto' ? null : settings.sourceLanguage;
    const initialTargetLanguages = filterTargetLanguages(
      configuredTargetLanguages,
      explicitSourceLanguage,
    );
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
      detectedSourceLanguage: explicitSourceLanguage,
      activeEngine: null,
      notices,
      sourceGrammar: { status: 'idle' },
      rows: initialTargetLanguages.map((targetLanguage) => ({
        targetLanguage,
        status: truncated.text.length > 0 ? 'loading' : 'idle',
        text: '',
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
      if (!isCurrentSession()) {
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
    );
    const cacheKey = buildSessionCacheKey({
      text: truncated.text,
      sourceLanguage: settings.sourceLanguage,
      targetLanguages: configuredTargetLanguages,
      engineKey,
    });

    this.activeCacheKey = cacheKey;
    this.activeResolution = resolution;

    // Check L1 cache first, then background L2 browser-session cache so repeats across tabs/navigations are instant.
    const hasCompleteEntry = (
      entry: SessionCacheEntry | undefined | null,
    ): entry is SessionCacheEntry => {
      if (entry === undefined || entry === null) return false;
      const resolvedSource =
        settings.sourceLanguage === 'auto'
          ? entry.detectedSourceLanguage
          : settings.sourceLanguage;
      if (settings.sourceLanguage === 'auto' && resolvedSource === null) {
        return false;
      }
      const requiredTargets = filterTargetLanguages(configuredTargetLanguages, resolvedSource);
      return requiredTargets.every((lang) => typeof entry.translations[lang] === 'string');
    };

    let cached = this.cache.get(cacheKey);
    if (!hasCompleteEntry(cached)) {
      let l2Entry: SessionCacheEntry | null = null;
      try {
        l2Entry = await raceWithAbort(readBackgroundSessionCache(cacheKey), signal);
      } catch {
        if (!isCurrentSession()) {
          return cloneSessionState(this.currentState ?? state);
        }
        l2Entry = null;
      }
      if (!isCurrentSession()) {
        return cloneSessionState(this.currentState ?? state);
      }
      if (l2Entry) {
        cached = this.cache.set(cacheKey, l2Entry);
      }
    }

    if (hasCompleteEntry(cached)) {
      const resolvedSource =
        settings.sourceLanguage === 'auto'
          ? cached.detectedSourceLanguage
          : settings.sourceLanguage;
      const effectiveCachedTargets = filterTargetLanguages(
        configuredTargetLanguages,
        resolvedSource,
      );
      const cachedSourceGrammar = resolvedSource
        ? this.cache.getGrammarExplanation(cacheKey, resolvedSource, settings.grammarLanguage)
        : undefined;
      state.detectedSourceLanguage = resolvedSource;
      state.fromCache = true;
      state.alignment = null;
      state.alignmentStatus =
        effectiveCachedTargets.length > 0 && resolution.reasoner ? 'idle' : 'unavailable';
      state.sourceGrammar = cachedSourceGrammar
        ? { status: 'done', data: cachedSourceGrammar }
        : { status: 'idle' };
      state.rows = effectiveCachedTargets.map((targetLanguage) => ({
        targetLanguage,
        status: 'done',
        text: cached.translations[targetLanguage] ?? '',
      }));
      if (effectiveCachedTargets.length === 0 && resolvedSource) {
        state.notices.push(
          `Original text is already in ${getLanguageDisplayName(resolvedSource)}.`,
        );
      }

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
        const detectorAvailable = await raceWithAbort(resolution.detector.isAvailable(), signal);
        if (!isCurrentSession()) {
          return cloneSessionState(this.currentState ?? state);
        }

        if (!detectorAvailable) {
          const message =
            'Automatic language detection is unavailable on this browser. Select an explicit source language in TransMatrix settings.';
          state.notices.push(message);
          state.alignmentStatus = 'unavailable';
          for (const row of state.rows) {
            row.status = 'error';
            row.error = message;
          }
          emit(state);
          return cloneSessionState(state);
        }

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
          const message =
            'Could not detect source language automatically. Select an explicit source language in TransMatrix settings.';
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
        if (!isCurrentSession()) {
          return cloneSessionState(this.currentState ?? state);
        }
        const requiresActivation = isUserActivationError(err);
        const message = requiresActivation
          ? 'Language detector download requires a click. Click "Download & retry" to continue.'
          : getErrorMessage(err);
        state.downloadProgress = undefined;
        if (requiresActivation) {
          state.needsUserActivation = true;
        }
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

    // Omit any destination language that matches the resolved source language.
    const targetLanguages = filterTargetLanguages(configuredTargetLanguages, sourceLanguage);
    state.rows = state.rows.filter((row) => row.targetLanguage !== sourceLanguage);

    if (targetLanguages.length === 0) {
      state.alignmentStatus = 'unavailable';
      state.alignment = null;
      state.notices.push(
        `Original text is already in ${getLanguageDisplayName(sourceLanguage)}.`,
      );
      writeBackgroundSessionCache(cacheKey, {
        detectedSourceLanguage: sourceLanguage,
        translations: {},
      });
      emit(state);
      return cloneSessionState(state);
    }

    if (targetLanguages.length !== configuredTargetLanguages.length) {
      emit(state);
    }

    // Execute target translations with per-row error isolation (parallel for Chrome; bounded for Local).
    const translationConcurrency =
      resolution.activeEngine === 'local'
        ? LOCAL_MAX_CONCURRENT_TRANSLATIONS
        : targetLanguages.length;

    try {
      await raceWithAbort(
        runWithConcurrency(targetLanguages, translationConcurrency, async (targetLanguage) => {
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
            if (!isCurrentSession()) {
              return;
            }
            const requiresActivation = isUserActivationError(err);
            const row = findRow();
            if (row) {
              row.status = 'error';
              row.error = requiresActivation
                ? 'Model download requires a click. Click "Download & retry" to continue.'
                : getErrorMessage(err);
              row.downloadProgress = undefined;
            }
            if (requiresActivation && !state.needsUserActivation) {
              state.needsUserActivation = true;
              state.notices.push(
                `${getBuiltInAiBrand().browserName} AI model download requires a user click. Click "Download & retry" to start the download.`,
              );
            }
            emit(state);
          }
        }),
        signal,
      );
    } catch (err) {
      if (!isCurrentSession()) {
        return cloneSessionState(this.currentState ?? state);
      }
      throw err;
    }

    if (!isCurrentSession()) {
      return cloneSessionState(this.currentState ?? state);
    }

    state.downloadProgress = undefined;

    const succeededTranslations: Partial<Record<LanguageCode, string>> = {};
    for (const row of state.rows) {
      if (row.status === 'done') {
        succeededTranslations[row.targetLanguage] = row.text;
      }
    }
    if (Object.keys(succeededTranslations).length > 0) {
      writeBackgroundSessionCache(cacheKey, {
        detectedSourceLanguage: sourceLanguage,
        translations: succeededTranslations,
      });
    }

    // Phrase matching is now strictly on-demand when the user selects words in a row
    // (via `matchPhrase`), avoiding unnecessary background LLM calls after every translation.
    const hasMatchableTargets = state.rows.some(
      (row) => row.status === 'done' && row.text.trim().length > 0,
    );
    state.alignment = null;
    state.alignmentStatus =
      resolution.reasoner && hasMatchableTargets ? 'idle' : 'unavailable';

    emit(state);
    return cloneSessionState(state);
  }

  clearPhraseMatch(onStateChange: (state: TranslationSessionState) => void): void {
    if (this.matchController) {
      this.matchController.abort();
      this.matchController = null;
    }
    const state = this.currentState;
    if (!state) return;
    state.alignment = null;
    state.alignmentStatus = state.reasonerAvailable ? 'idle' : 'unavailable';
    onStateChange(cloneSessionState(state));
  }

  async matchPhrase(
    selection: SelectedPhraseInput,
    onStateChange: (state: TranslationSessionState) => void,
  ): Promise<void> {
    const state = this.currentState;
    const resolution = this.activeResolution;
    const sessionId = this.activeSessionId;
    const sessionSignal = this.activeController?.signal;

    if (!state || !resolution || !sessionId || sessionSignal?.aborted) {
      return;
    }

    const reasoner = resolution.reasoner;
    const sourceLanguage = state.detectedSourceLanguage;
    if (!reasoner || !sourceLanguage) {
      return;
    }

    const trimmedText = selection.text.trim();
    if (!trimmedText) {
      return;
    }

    const rows: MatchPhraseRowInput[] = [
      { rowKey: 'source', language: sourceLanguage, text: state.sourceText },
      ...state.rows
        .filter((row) => row.status === 'done' && row.text.trim().length > 0)
        .map((row) => ({
          rowKey: row.targetLanguage,
          language: row.targetLanguage,
          text: row.text,
        })),
    ];

    const selectedRow = rows.find((row) => row.rowKey === selection.rowKey);
    if (!selectedRow || rows.length < 2) {
      return;
    }

    if (this.matchController) {
      this.matchController.abort();
    }
    const matchController = new AbortController();
    this.matchController = matchController;

    const isCurrentMatch = (): boolean =>
      this.activeSessionId === sessionId &&
      this.matchController === matchController &&
      !sessionSignal?.aborted &&
      !matchController.signal.aborted;

    const emit = (): void => {
      if (!isCurrentMatch()) return;
      onStateChange(cloneSessionState(state));
    };

    const cacheKey = `${selection.rowKey}:${selection.start}:${selection.end}:${trimmedText}`;
    if (this.phraseMatchCache.has(cacheKey)) {
      const cached = this.phraseMatchCache.get(cacheKey) ?? null;
      state.alignment = cached;
      state.alignmentStatus = cached ? 'done' : 'idle';
      emit();
      return;
    }

    // Highlight the user's selected span immediately while matching other rows.
    const selectedSlice = selectedRow.text.slice(selection.start, selection.end) || trimmedText;
    state.alignment = {
      groups: [{ groupId: 1, phrases: { [selection.rowKey]: selectedSlice } }],
      rows: {
        [selection.rowKey]: {
          rowKey: selection.rowKey,
          spans: [
            {
              groupId: 1,
              start: selection.start,
              end: selection.end,
              text: selectedSlice,
            },
          ],
        },
      },
    };
    state.alignmentStatus = 'loading';
    emit();

    let result: AlignmentResult | null = null;
    try {
      result = await raceWithAbort(
        reasoner.matchPhrase({
          selectedRowKey: selection.rowKey,
          selectedLanguage: selectedRow.language,
          selectedText: selectedSlice,
          selectedStart: selection.start,
          selectedEnd: selection.end,
          rows,
          signal: matchController.signal,
          onThinking: (isThinking) => {
            if (!isCurrentMatch()) return;
            if (state.alignmentStatus === 'done' || state.alignmentStatus === 'unavailable') return;
            state.alignmentStatus = isThinking ? 'thinking' : 'loading';
            emit();
          },
          onProgress: (progress) => {
            if (!isCurrentMatch()) return;
            state.downloadProgress = progress;
            emit();
          },
        }),
        matchController.signal,
      );
    } catch {
      result = null;
    }

    if (!isCurrentMatch()) {
      return;
    }

    state.downloadProgress = undefined;
    this.phraseMatchCache.set(cacheKey, result);
    state.alignment = result;
    state.alignmentStatus = result ? 'done' : 'idle';
    emit();
  }

  async explainGrammar(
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

    const sourceLanguage = state.detectedSourceLanguage;
    if (!sourceLanguage || !state.sourceText.trim()) {
      return;
    }

    const isCurrentSession = (): boolean =>
      this.activeSessionId === sessionId && !signal?.aborted;

    const emit = (): void => {
      if (!isCurrentSession()) return;
      onStateChange(cloneSessionState(state));
    };

    let cachedGrammar = this.cache.getGrammarExplanation(
      cacheKey,
      sourceLanguage,
      settings.grammarLanguage,
    );
    if (!cachedGrammar) {
      const l2Entry = await readBackgroundSessionCache(cacheKey);
      if (!isCurrentSession()) {
        return;
      }
      if (l2Entry) {
        this.cache.set(cacheKey, l2Entry);
        cachedGrammar = this.cache.getGrammarExplanation(
          cacheKey,
          sourceLanguage,
          settings.grammarLanguage,
        );
      }
    }
    if (cachedGrammar) {
      state.sourceGrammar = { status: 'done', data: cachedGrammar };
      emit();
      return;
    }

    const reasoner = resolution.reasoner;
    if (!reasoner) {
      state.sourceGrammar = {
        status: 'error',
        error: 'Grammar explanation is unavailable without a reasoning model.',
      };
      emit();
      return;
    }

    state.sourceGrammar = { status: 'loading' };
    emit();

    try {
      const explanation = await reasoner.explainGrammar({
        sourceLanguage,
        sourceText: state.sourceText,
        explanationLanguage: settings.grammarLanguage,
        signal,
        onThinking: (isThinking) => {
          if (!isCurrentSession()) return;
          if (state.sourceGrammar.status === 'done' || state.sourceGrammar.status === 'error') {
            return;
          }
          state.sourceGrammar = { status: isThinking ? 'thinking' : 'loading' };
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
        state.sourceGrammar = { status: 'done', data: explanation };
        this.cache.setGrammarExplanation(cacheKey, explanation);
        writeBackgroundSessionCache(cacheKey, {
          grammarExplanations: {
            [`${explanation.sourceLanguage}:${explanation.explanationLanguage}`]: explanation,
          },
        });
      } else {
        state.sourceGrammar = {
          status: 'error',
          error: 'Failed to generate grammar explanation.',
        };
      }
      emit();
    } catch (err) {
      if (!isCurrentSession()) return;
      state.downloadProgress = undefined;
      state.sourceGrammar = {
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
