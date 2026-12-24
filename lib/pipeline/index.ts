import { SessionCache, type SessionCacheEntry, type SessionCacheEntryInput, buildSessionCacheKey, truncateSelection } from '@/lib/cache';
import { LOCAL_MAX_CONCURRENT_TRANSLATIONS, MAX_SELECTION_LENGTH } from '@/lib/constants';
import { EngineRegistry, getBuiltInAiBrand, isUserActivationError } from '@/lib/engines';
import { getLanguageDisplayName, resolveLocale, translate } from '@/lib/i18n';
import type { RuntimeMessage, SessionCacheGetResponse } from '@/lib/messaging/protocol';
import type {
  AlignmentResult, DownloadProgress, EngineResolution, LanguageCode, MatchPhraseRowInput,
  SelectedPhraseInput, Settings, TranslationRowState, TranslationSessionState,
} from '@/lib/types';

export interface TranslationOrchestratorOptions { cache?: SessionCache; registry?: EngineRegistry; }

let fallbackSessionCounter = 0;
const createSessionId = (): string => {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `tm-session-${Date.now()}-${hex}`;
    }
  }
  return `tm-session-${Date.now()}-${++fallbackSessionCounter}`;
};
const getErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const filterTargets = (langs: readonly LanguageCode[], src: LanguageCode | null): LanguageCode[] =>
  src ? langs.filter((l) => l !== src) : [...langs];

async function runWithConcurrency<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.allSettled(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        if (item !== undefined) await worker(item);
      }
    }),
  );
}

const createAbortError = (message = 'Operation aborted.'): Error =>
  typeof DOMException !== 'undefined' ? new DOMException(message, 'AbortError') : Object.assign(new Error(message), { name: 'AbortError' });

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

const cloneSessionState = (state: TranslationSessionState): TranslationSessionState => ({
  ...state,
  ...(state.downloadProgress ? { downloadProgress: { ...state.downloadProgress } } : {}),
  notices: [...state.notices],
  sourceGrammar: { ...state.sourceGrammar },
  rows: state.rows.map((r) => ({ ...r, ...(r.downloadProgress ? { downloadProgress: { ...r.downloadProgress } } : {}) })),
});

function sendRuntimeMsg<T = unknown>(msg: RuntimeMessage): Promise<T | undefined> {
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') return Promise.resolve(undefined);
  try { return Promise.resolve(chrome.runtime.sendMessage(msg) as Promise<T>).catch(() => undefined); } catch { return Promise.resolve(undefined); }
}

const readBackgroundSessionCache = async (key: string): Promise<SessionCacheEntry | null> => {
  const res = await sendRuntimeMsg<SessionCacheGetResponse>({ type: 'SESSION_CACHE_GET', key });
  return res?.ok && res.entry ? res.entry : null;
};

const writeBackgroundSessionCache = (key: string, entry: SessionCacheEntryInput): void => {
  void sendRuntimeMsg({ type: 'SESSION_CACHE_SET', key, entry });
};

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

  getState(): TranslationSessionState | null { return this.currentState ? cloneSessionState(this.currentState) : null; }
  dispose(): void { this.cancel(); this.registry.dispose(); }
  cancel(): void {
    this.activeSessionId = null;
    this.matchController?.abort();
    this.matchController = null;
    this.activeController?.abort();
    this.activeController = null;
  }

  private isSessionActive(sessionId: string, signal?: AbortSignal): boolean {
    return this.activeSessionId === sessionId && !signal?.aborted;
  }

  private async syncFromL2Cache(key: string, signal: AbortSignal, sessionId: string): Promise<SessionCacheEntry | undefined> {
    let l2: SessionCacheEntry | null = null;
    try { l2 = await raceWithAbort(readBackgroundSessionCache(key), signal); } catch { l2 = null; }
    return this.isSessionActive(sessionId, signal) && l2 ? this.cache.set(key, l2) : undefined;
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

    const isCurrent = (): boolean => this.isSessionActive(sessionId, signal);
    const emit = (s: TranslationSessionState): void => { if (isCurrent()) { this.currentState = s; onStateChange(cloneSessionState(s)); } };
    const latest = (fallback: TranslationSessionState): TranslationSessionState => cloneSessionState(this.currentState ?? fallback);

    const truncated = truncateSelection(rawText);
    const configuredTargets = Array.from(new Set(settings.targetLanguages));
    const explicitSource = settings.sourceLanguage === 'auto' ? null : settings.sourceLanguage;
    const locale = resolveLocale(settings.uiLanguage);

    const state: TranslationSessionState = {
      sessionId, sourceText: truncated.text, wasTruncated: truncated.wasTruncated,
      originalLength: truncated.originalLength, detectedSourceLanguage: explicitSource, activeEngine: null,
      notices: truncated.wasTruncated ? [translate(locale, 'noticeTruncated', MAX_SELECTION_LENGTH, truncated.originalLength)] : [],
      sourceGrammar: { status: 'idle' },
      rows: filterTargets(configuredTargets, explicitSource).map((targetLanguage) => ({
        targetLanguage, status: truncated.text.length > 0 ? 'loading' : 'idle', text: '',
      })),
      alignmentStatus: truncated.text.length > 0 ? 'idle' : 'unavailable',
      alignment: null, reasonerAvailable: false, fromCache: false,
    };

    emit(state);
    if (!truncated.text.length) return cloneSessionState(state);

    let resolution: EngineResolution;
    try { resolution = await raceWithAbort(this.registry.resolve(settings), signal); } catch (err) {
      if (!isCurrent()) return latest(state);
      throw err;
    }
    if (!isCurrent()) return latest(state);

    state.activeEngine = resolution.activeEngine;
    state.modelName = resolution.modelName;
    state.reasonerAvailable = resolution.reasoner !== null;
    if (resolution.fallbackNotice) state.notices.push(resolution.fallbackNotice);
    if (!resolution.reasoner) state.alignmentStatus = 'unavailable';

    const cacheKey = buildSessionCacheKey({
      text: truncated.text, sourceLanguage: settings.sourceLanguage,
      targetLanguages: configuredTargets, engineKey: `${resolution.activeEngine}:${resolution.modelName ?? ''}`,
    });
    this.activeCacheKey = cacheKey;
    this.activeResolution = resolution;

    const isComplete = (entry: SessionCacheEntry | undefined | null): entry is SessionCacheEntry => {
      if (!entry) return false;
      const src = settings.sourceLanguage === 'auto' ? entry.detectedSourceLanguage : settings.sourceLanguage;
      if (settings.sourceLanguage === 'auto' && src === null) return false;
      return filterTargets(configuredTargets, src).every((lang) => typeof entry.translations[lang] === 'string');
    };

    let cached = this.cache.get(cacheKey);
    if (!isComplete(cached)) {
      cached = await this.syncFromL2Cache(cacheKey, signal, sessionId);
      if (!isCurrent()) return latest(state);
    }

    if (isComplete(cached)) {
      const resolvedSource = settings.sourceLanguage === 'auto' ? cached.detectedSourceLanguage : settings.sourceLanguage;
      const cachedTargets = filterTargets(configuredTargets, resolvedSource);
      const cachedGrammar = resolvedSource ? this.cache.getGrammarExplanation(cacheKey, resolvedSource, settings.grammarLanguage) : undefined;
      state.detectedSourceLanguage = resolvedSource;
      state.fromCache = true;
      state.alignment = null;
      state.alignmentStatus = cachedTargets.length > 0 && resolution.reasoner ? 'idle' : 'unavailable';
      state.sourceGrammar = cachedGrammar ? { status: 'done', data: cachedGrammar } : { status: 'idle' };
      state.rows = cachedTargets.map((targetLanguage) => ({ targetLanguage, status: 'done', text: cached.translations[targetLanguage] ?? '' }));
      if (!cachedTargets.length && resolvedSource) {
        state.notices.push(translate(locale, 'noticeAlreadyIn', getLanguageDisplayName(resolvedSource, locale)));
      }
      emit(state);
      return cloneSessionState(state);
    }

    emit(state);

    const failAllRows = (message: string, requiresActivation = false): TranslationSessionState => {
      state.downloadProgress = undefined;
      if (requiresActivation) state.needsUserActivation = true;
      state.notices.push(message);
      state.alignmentStatus = 'unavailable';
      for (const row of state.rows) { row.status = 'error'; row.error = message; }
      emit(state);
      return cloneSessionState(state);
    };

    let sourceLanguage: LanguageCode;
    if (settings.sourceLanguage !== 'auto') {
      sourceLanguage = settings.sourceLanguage;
      state.detectedSourceLanguage = sourceLanguage;
    } else {
      try {
        const available = await raceWithAbort(resolution.detector.isAvailable(), signal);
        if (!isCurrent()) return latest(state);
        if (!available) return failAllRows(translate(locale, 'noticeDetectionUnavailable'));
        const detected = await resolution.detector.detect(truncated.text, {
          signal,
          onProgress: (p: DownloadProgress) => { if (isCurrent()) { state.downloadProgress = p; emit(state); } },
        });
        if (!isCurrent()) return latest(state);
        state.downloadProgress = undefined;
        if (!detected?.language) return failAllRows(translate(locale, 'noticeDetectionFailed'));
        sourceLanguage = detected.language;
        state.detectedSourceLanguage = sourceLanguage;
        this.cache.setDetectedSourceLanguage(cacheKey, sourceLanguage);
        emit(state);
      } catch (err) {
        if (!isCurrent()) return latest(state);
        const activation = isUserActivationError(err);
        return failAllRows(
          activation ? translate(locale, 'noticeDetectorActivation', translate(locale, 'downloadRetry')) : getErrorMessage(err),
          activation,
        );
      }
    }

    const targetLanguages = filterTargets(configuredTargets, sourceLanguage);
    state.rows = state.rows.filter((row) => row.targetLanguage !== sourceLanguage);
    if (!targetLanguages.length) {
      state.alignmentStatus = 'unavailable';
      state.alignment = null;
      state.notices.push(translate(locale, 'noticeAlreadyIn', getLanguageDisplayName(sourceLanguage, locale)));
      writeBackgroundSessionCache(cacheKey, { detectedSourceLanguage: sourceLanguage, translations: {} });
      emit(state);
      return cloneSessionState(state);
    }
    if (targetLanguages.length !== configuredTargets.length) emit(state);

    const concurrency = resolution.activeEngine === 'local' ? LOCAL_MAX_CONCURRENT_TRANSLATIONS : targetLanguages.length;
    try {
      await raceWithAbort(
        runWithConcurrency(targetLanguages, concurrency, async (targetLanguage) => {
          const findRow = (): TranslationRowState | undefined => state.rows.find((r) => r.targetLanguage === targetLanguage);
          try {
            const translated = await resolution.translator.translate({
              text: truncated.text, sourceLanguage, targetLanguage, signal,
              onThinking: (isThinking) => {
                const row = isCurrent() ? findRow() : undefined;
                if (!row || row.status === 'done' || row.status === 'error') return;
                row.status = isThinking ? 'thinking' : row.text.length > 0 ? 'streaming' : 'loading';
                emit(state);
              },
              onChunk: (text) => {
                const row = isCurrent() ? findRow() : undefined;
                if (!row || row.status === 'done' || row.status === 'error') return;
                row.status = 'streaming';
                row.text = text;
                emit(state);
              },
              onProgress: (p) => {
                const row = isCurrent() ? findRow() : undefined;
                if (!row) return;
                row.downloadProgress = p;
                state.downloadProgress = p;
                emit(state);
              },
            });
            if (!isCurrent()) return;
            const row = findRow();
            if (row) { row.status = 'done'; row.text = translated; row.error = undefined; row.downloadProgress = undefined; }
            this.cache.setTranslation(cacheKey, targetLanguage, translated);
            emit(state);
          } catch (err) {
            if (!isCurrent()) return;
            const activation = isUserActivationError(err);
            const row = findRow();
            if (row) {
              row.status = 'error';
              row.error = activation ? translate(locale, 'rowModelActivation', translate(locale, 'downloadRetry')) : getErrorMessage(err);
              row.downloadProgress = undefined;
            }
            if (activation && !state.needsUserActivation) {
              state.needsUserActivation = true;
              state.notices.push(translate(locale, 'noticeModelActivation', getBuiltInAiBrand().browserName, translate(locale, 'downloadRetry')));
            }
            emit(state);
          }
        }),
        signal,
      );
    } catch (err) {
      if (!isCurrent()) return latest(state);
      throw err;
    }

    if (!isCurrent()) return latest(state);
    state.downloadProgress = undefined;
    const succeeded: Partial<Record<LanguageCode, string>> = {};
    for (const row of state.rows) { if (row.status === 'done') succeeded[row.targetLanguage] = row.text; }
    if (Object.keys(succeeded).length > 0) {
      writeBackgroundSessionCache(cacheKey, { detectedSourceLanguage: sourceLanguage, translations: succeeded });
    }
    const hasMatchable = state.rows.some((r) => r.status === 'done' && r.text.trim().length > 0);
    state.alignment = null;
    state.alignmentStatus = resolution.reasoner && hasMatchable ? 'idle' : 'unavailable';
    emit(state);
    return cloneSessionState(state);
  }

  clearPhraseMatch(onStateChange: (state: TranslationSessionState) => void): void {
    this.matchController?.abort();
    this.matchController = null;
    if (!this.currentState) return;
    this.currentState.alignment = null;
    this.currentState.alignmentStatus = this.currentState.reasonerAvailable ? 'idle' : 'unavailable';
    onStateChange(cloneSessionState(this.currentState));
  }

  async matchPhrase(selection: SelectedPhraseInput, onStateChange: (state: TranslationSessionState) => void): Promise<void> {
    const state = this.currentState, resolution = this.activeResolution, sessionId = this.activeSessionId;
    const sessionSignal = this.activeController?.signal, reasoner = resolution?.reasoner, sourceLanguage = state?.detectedSourceLanguage;
    const trimmedText = selection.text.trim();
    if (!state || !reasoner || !sessionId || sessionSignal?.aborted || !sourceLanguage || !trimmedText) return;

    const rows: MatchPhraseRowInput[] = [
      { rowKey: 'source', language: sourceLanguage, text: state.sourceText },
      ...state.rows
        .filter((r) => r.status === 'done' && r.text.trim().length > 0)
        .map((r) => ({ rowKey: r.targetLanguage, language: r.targetLanguage, text: r.text })),
    ];
    const selectedRow = rows.find((r) => r.rowKey === selection.rowKey);
    if (!selectedRow || rows.length < 2) return;

    this.matchController?.abort();
    const matchController = new AbortController();
    this.matchController = matchController;
    const isCurrentMatch = (): boolean =>
      this.isSessionActive(sessionId, sessionSignal) && this.matchController === matchController && !matchController.signal.aborted;
    const emit = (): void => { if (isCurrentMatch()) onStateChange(cloneSessionState(state)); };

    const cacheKey = `${selection.rowKey}:${selection.start}:${selection.end}:${trimmedText}`;
    if (this.phraseMatchCache.has(cacheKey)) {
      const cached = this.phraseMatchCache.get(cacheKey) ?? null;
      state.alignment = cached;
      state.alignmentStatus = cached ? 'done' : 'idle';
      emit();
      return;
    }

    const selectedSlice = selectedRow.text.slice(selection.start, selection.end) || trimmedText;
    state.alignment = {
      groups: [{ groupId: 1, phrases: { [selection.rowKey]: selectedSlice } }],
      rows: { [selection.rowKey]: { rowKey: selection.rowKey, spans: [{ groupId: 1, start: selection.start, end: selection.end, text: selectedSlice }] } },
    };
    state.alignmentStatus = 'loading';
    emit();

    let result: AlignmentResult | null = null;
    try {
      result = await raceWithAbort(
        reasoner.matchPhrase({
          selectedRowKey: selection.rowKey, selectedLanguage: selectedRow.language,
          selectedText: selectedSlice, selectedStart: selection.start, selectedEnd: selection.end,
          rows, signal: matchController.signal,
          onThinking: (isThinking) => {
            if (!isCurrentMatch() || state.alignmentStatus === 'done' || state.alignmentStatus === 'unavailable') return;
            state.alignmentStatus = isThinking ? 'thinking' : 'loading';
            emit();
          },
          onProgress: (p) => { if (isCurrentMatch()) { state.downloadProgress = p; emit(); } },
        }),
        matchController.signal,
      );
    } catch { result = null; }
    if (!isCurrentMatch()) return;

    state.downloadProgress = undefined;
    this.phraseMatchCache.set(cacheKey, result);
    state.alignment = result;
    state.alignmentStatus = result ? 'done' : 'idle';
    emit();
  }

  async explainGrammar(settings: Settings, onStateChange: (state: TranslationSessionState) => void): Promise<void> {
    const state = this.currentState, resolution = this.activeResolution, cacheKey = this.activeCacheKey;
    const sessionId = this.activeSessionId, signal = this.activeController?.signal, sourceLanguage = state?.detectedSourceLanguage;
    if (!state || !resolution || !cacheKey || !sessionId || signal?.aborted || !sourceLanguage || !state.sourceText.trim()) return;

    const isCurrent = (): boolean => this.isSessionActive(sessionId, signal);
    const emit = (): void => { if (isCurrent()) onStateChange(cloneSessionState(state)); };

    let cached = this.cache.getGrammarExplanation(cacheKey, sourceLanguage, settings.grammarLanguage);
    if (!cached) {
      const l2 = await readBackgroundSessionCache(cacheKey);
      if (!isCurrent()) return;
      if (l2) {
        this.cache.set(cacheKey, l2);
        cached = this.cache.getGrammarExplanation(cacheKey, sourceLanguage, settings.grammarLanguage);
      }
    }
    if (cached) { state.sourceGrammar = { status: 'done', data: cached }; emit(); return; }

    const locale = resolveLocale(settings.uiLanguage);
    if (!resolution.reasoner) {
      state.sourceGrammar = { status: 'error', error: translate(locale, 'grammarUnavailable') };
      emit();
      return;
    }

    state.sourceGrammar = { status: 'loading' };
    emit();
    try {
      const explanation = await resolution.reasoner.explainGrammar({
        sourceLanguage, sourceText: state.sourceText, explanationLanguage: settings.grammarLanguage, signal,
        onThinking: (isThinking) => {
          if (!isCurrent() || state.sourceGrammar.status === 'done' || state.sourceGrammar.status === 'error') return;
          state.sourceGrammar = { status: isThinking ? 'thinking' : 'loading' };
          emit();
        },
        onProgress: (p) => { if (isCurrent()) { state.downloadProgress = p; emit(); } },
      });
      if (!isCurrent()) return;
      state.downloadProgress = undefined;
      if (explanation) {
        state.sourceGrammar = { status: 'done', data: explanation };
        this.cache.setGrammarExplanation(cacheKey, explanation);
        writeBackgroundSessionCache(cacheKey, {
          grammarExplanations: { [`${explanation.sourceLanguage}:${explanation.explanationLanguage}`]: explanation },
        });
      } else {
        state.sourceGrammar = { status: 'error', error: translate(locale, 'grammarGenerateFailed') };
      }
      emit();
    } catch (err) {
      if (!isCurrent()) return;
      state.downloadProgress = undefined;
      state.sourceGrammar = { status: 'error', error: getErrorMessage(err) };
      emit();
    }
  }
}

export const createTranslationOrchestrator = (options?: TranslationOrchestratorOptions): TranslationOrchestrator =>
  new TranslationOrchestrator(options);
