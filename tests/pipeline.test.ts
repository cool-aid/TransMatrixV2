import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleRuntimeMessage,
  handleStreamPort,
  resetBackgroundSessionCache,
} from '@/entrypoints/background';
import {
  DEFAULT_SETTINGS,
  LOCAL_MAX_CONCURRENT_TRANSLATIONS,
  MAX_ALIGNMENT_TOTAL_CHARS,
  MAX_SELECTION_LENGTH,
} from '@/lib/constants';
import { EngineRegistry, LocalReasoner, resolveEngines } from '@/lib/engines';
import { createTranslationOrchestrator } from '@/lib/pipeline';
import { GOOGLE_API_KEY_STORAGE_KEY } from '@/lib/settings';
import type { Settings, TranslationSessionState } from '@/lib/types';

function createSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
  };
}

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function createPortBridge(name: string) {
  const clientMessageListeners = new Set<(msg: unknown) => void>();
  const clientDisconnectListeners = new Set<() => void>();
  const serverMessageListeners = new Set<(msg: unknown) => void>();
  const serverDisconnectListeners = new Set<() => void>();

  let disconnected = false;

  const clientPort = {
    name,
    postMessage(msg: unknown) {
      if (disconnected) return;
      for (const fn of [...serverMessageListeners]) {
        fn(msg);
      }
    },
    disconnect() {
      if (disconnected) return;
      disconnected = true;
      for (const fn of [...serverDisconnectListeners]) {
        fn();
      }
    },
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => clientMessageListeners.add(fn),
      removeListener: (fn: (msg: unknown) => void) => clientMessageListeners.delete(fn),
    },
    onDisconnect: {
      addListener: (fn: () => void) => clientDisconnectListeners.add(fn),
      removeListener: (fn: () => void) => clientDisconnectListeners.delete(fn),
    },
  };

  const serverPort = {
    name,
    postMessage(msg: unknown) {
      if (disconnected) return;
      queueMicrotask(() => {
        if (disconnected) return;
        for (const fn of [...clientMessageListeners]) {
          fn(msg);
        }
      });
    },
    disconnect() {
      if (disconnected) return;
      disconnected = true;
      for (const fn of [...clientDisconnectListeners]) {
        fn();
      }
    },
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => serverMessageListeners.add(fn),
      removeListener: (fn: (msg: unknown) => void) => serverMessageListeners.delete(fn),
    },
    onDisconnect: {
      addListener: (fn: () => void) => serverDisconnectListeners.add(fn),
      removeListener: (fn: () => void) => serverDisconnectListeners.delete(fn),
    },
  };

  return {
    clientPort: clientPort as unknown as chrome.runtime.Port,
    serverPort: serverPort as unknown as chrome.runtime.Port,
  };
}

function setupChromeRuntimeBridge() {
  const chromeMock = {
    runtime: {
      lastError: undefined as chrome.runtime.LastError | undefined,
      sendMessage: vi.fn((message: unknown) => {
        return new Promise((resolve) => {
          const handled = handleRuntimeMessage(
            message,
            {} as chrome.runtime.MessageSender,
            resolve,
          );
          if (!handled) {
            resolve(undefined);
          }
        });
      }),
      connect: vi.fn(({ name }: { name: string }) => {
        const { clientPort, serverPort } = createPortBridge(name);
        handleStreamPort(serverPort);
        return clientPort;
      }),
    },
  };

  vi.stubGlobal('chrome', chromeMock);
  return chromeMock;
}

describe('EngineRegistry + TranslationOrchestrator pipeline', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetBackgroundSessionCache();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    setupChromeRuntimeBridge();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips LanguageDetector when sourceLanguage is explicit and runs it when auto (with progress)', async () => {
    const detectSpy = vi.fn(async () => [{ detectedLanguage: 'en', confidence: 0.99 }]);
    const detectorCreateSpy = vi.fn(
      async (opts?: {
        monitor?: (m: {
          addEventListener: (
            type: 'downloadprogress',
            cb: (ev: { loaded: number; total: number }) => void,
          ) => void;
        }) => void;
      }) => {
        opts?.monitor?.({
          addEventListener: (_type, cb) => {
            cb({ loaded: 50, total: 100 });
            cb({ loaded: 100, total: 100 });
          },
        });
        return { detect: detectSpy, destroy: vi.fn() };
      },
    );

    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'downloadable'),
      create: detectorCreateSpy,
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async ({ targetLanguage }: { targetLanguage: string }) => ({
        translate: vi.fn(async (text: string) => `[${targetLanguage}] ${text}`),
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();

    // Explicit source language skips LanguageDetector completely.
    const explicitStates: TranslationSessionState[] = [];
    const explicitFinal = await orchestrator.translate(
      'Hello world',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh'] }),
      (s) => explicitStates.push(s),
    );

    expect(detectSpy).not.toHaveBeenCalled();
    expect(detectorCreateSpy).not.toHaveBeenCalled();
    expect(explicitFinal.detectedSourceLanguage).toBe('en');
    expect(explicitFinal.rows[0]?.text).toBe('[zh] Hello world');

    // Auto source language invokes LanguageDetector and reports download progress.
    const autoStates: TranslationSessionState[] = [];
    const autoFinal = await orchestrator.translate(
      'Good morning',
      createSettings({ sourceLanguage: 'auto', targetLanguages: ['ja'] }),
      (s) => autoStates.push(s),
    );

    expect(detectorCreateSpy).toHaveBeenCalledTimes(1);
    expect(detectSpy).toHaveBeenCalledWith('Good morning', expect.anything());
    expect(autoFinal.detectedSourceLanguage).toBe('en');
    expect(
      autoStates.some((s) => s.downloadProgress?.kind === 'language-detector'),
    ).toBe(true);
  });

  it('truncates selections exceeding 2,000 characters and emits a clear truncation notice', async () => {
    const translateMock = vi.fn(async (text: string) => `ZH:${text.length}`);

    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: translateMock,
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const longText = 'A'.repeat(2350);
    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      longText,
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh'] }),
      () => undefined,
    );

    expect(finalState.wasTruncated).toBe(true);
    expect(finalState.originalLength).toBe(2350);
    expect(finalState.sourceText).toHaveLength(MAX_SELECTION_LENGTH);
    expect(finalState.notices.some((n) => n.includes('2000'))).toBe(true);
    expect(translateMock).toHaveBeenCalledWith(
      'A'.repeat(MAX_SELECTION_LENGTH),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('executes targets in parallel with streaming chunks and isolates single-target errors', async () => {
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async ({ targetLanguage }: { targetLanguage: string }) =>
        targetLanguage === 'ko' ? 'unavailable' : 'available',
      ),
      create: vi.fn(async ({ targetLanguage }: { targetLanguage: string }) => ({
        translate: vi.fn(),
        translateStreaming: vi.fn(async function* () {
          if (targetLanguage === 'zh') {
            yield '你好';
            yield '你好世界';
          } else if (targetLanguage === 'ja') {
            yield 'こんにちは';
            yield '世界';
          }
        }),
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const snapshots: TranslationSessionState[] = [];
    const finalState = await orchestrator.translate(
      'Hello world',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh', 'ja', 'ko'] }),
      (s) => snapshots.push(s),
    );

    expect(
      snapshots.some((s) =>
        s.rows.some((r) => r.targetLanguage === 'zh' && r.status === 'streaming'),
      ),
    ).toBe(true);

    const zhRow = finalState.rows.find((r) => r.targetLanguage === 'zh');
    const jaRow = finalState.rows.find((r) => r.targetLanguage === 'ja');
    const koRow = finalState.rows.find((r) => r.targetLanguage === 'ko');

    expect(zhRow).toMatchObject({ status: 'done', text: '你好世界' });
    expect(jaRow).toMatchObject({ status: 'done', text: 'こんにちは世界' });
    expect(koRow?.status).toBe('error');
    expect(koRow?.error).toContain('unavailable');
  });

  it('uses LocalTranslator + LocalReasoner when LM Studio is reachable and falls back to Chrome with notice when unreachable or model missing', async () => {
    // Reachable LM Studio with loaded qwen3.5-4b model
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit' }],
          }),
          { status: 200 },
        );
      }

      const body = JSON.parse(String(init?.body)) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
        response_format?: { type?: string; json_schema?: { name: string } };
      };

      const systemText = body.messages[0]?.content ?? '';

      if (body.response_format?.json_schema?.name === 'phrase_match') {
        return new Response(
          createSseStream([
            `data: {"choices":[{"delta":{"content":${JSON.stringify(
              JSON.stringify({
                matches: { zh: '你好' },
              }),
            )}}}]}\n\n`,
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }

      if (systemText.includes('language teacher explaining grammar')) {
        expect(body.response_format).toEqual({
          type: 'json_schema',
          json_schema: expect.objectContaining({ name: 'grammar_explanation' }),
        });
        return new Response(
          createSseStream([
            'data: {"choices":[{"delta":{"content":"<think>analyzing</think>"}}]}\n\n',
            `data: {"choices":[{"delta":{"content":${JSON.stringify(
              `\`\`\`json\n${JSON.stringify({
                points: [
                  {
                    title: 'Greeting',
                    explanation: 'Standard polite greeting.',
                    examples: [
                      { sentence: '你好！', translation: 'Hello!' },
                      { sentence: '你好吗？', translation: 'How are you?' },
                    ],
                  },
                ],
              })}\n\`\`\``,
            )}}}]}\n\n`,
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }

      expect(body.model).toBe('lmstudio-community/Qwen3.5-4B-MLX-4bit');
      return new Response(
        createSseStream([
          'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200 },
      );
    });

    const localSettings = createSettings({
      sourceLanguage: 'en',
      targetLanguages: ['zh'],
      engineMode: 'local',
      localServerUrl: 'http://localhost:1234/v1',
      localModel: '',
      grammarLanguage: 'en',
    });

    const orchestrator = createTranslationOrchestrator();
    const localState = await orchestrator.translate('Hello', localSettings, () => undefined);

    expect(localState.activeEngine).toBe('local');
    expect(localState.modelName).toBe('lmstudio-community/Qwen3.5-4B-MLX-4bit');
    expect(localState.notices).toEqual([]);
    expect(localState.rows[0]).toMatchObject({ status: 'done', text: '你好' });
    // Alignment stays idle until the user explicitly selects words to match
    expect(localState.alignmentStatus).toBe('idle');
    expect(localState.alignment).toBeNull();

    const matchStates: TranslationSessionState[] = [];
    await orchestrator.matchPhrase(
      { rowKey: 'source', text: 'Hello', start: 0, end: 5 },
      (s) => matchStates.push(s),
    );
    expect(matchStates.at(-1)?.alignmentStatus).toBe('done');
    expect(matchStates.at(-1)?.alignment?.rows.zh?.spans[0]).toMatchObject({
      groupId: 1,
      start: 0,
      end: 2,
      text: '你好',
    });

    // Grammar explanation in local mode emits thinking -> done
    const grammarStates: TranslationSessionState[] = [];
    await orchestrator.explainGrammar(localSettings, (s) => grammarStates.push(s));
    expect(grammarStates.some((s) => s.sourceGrammar.status === 'thinking')).toBe(true);
    expect(grammarStates.at(-1)?.sourceGrammar.status).toBe('done');

    // Now test fallback when LM Studio is unreachable -> falls back to Chrome + fallbackNotice
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => 'Chrome你好'),
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const fallbackState = await orchestrator.translate('Hello', localSettings, () => undefined);
    expect(fallbackState.activeEngine).toBe('chrome');
    expect(fallbackState.modelName).toBeUndefined();
    expect(fallbackState.notices.some((n) => n.includes('Falling back to Chrome Built-in AI'))).toBe(
      true,
    );
    expect(fallbackState.rows[0]).toMatchObject({ status: 'done', text: 'Chrome你好' });

    // Also verify missing model fallback in resolveEngines directly
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'other-model' }] }), { status: 200 }),
    );
    const missingModelRes = await resolveEngines(
      createSettings({
        engineMode: 'local',
        localModel: 'missing-model',
      }),
    );
    expect(missingModelRes.requestedEngine).toBe('local');
    expect(missingModelRes.activeEngine).toBe('chrome');
    expect(missingModelRes.fallbackNotice).toContain('missing-model');
  });

  it('disables alignment and grammar cleanly when no reasoner is available without blocking translation', async () => {
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => 'Bonjour'),
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const settings = createSettings({ sourceLanguage: 'en', targetLanguages: ['fr'] });
    const finalState = await orchestrator.translate('Hello', settings, () => undefined);

    expect(finalState.reasonerAvailable).toBe(false);
    expect(finalState.alignmentStatus).toBe('unavailable');
    expect(finalState.alignment).toBeNull();
    expect(finalState.rows[0]).toMatchObject({ status: 'done', text: 'Bonjour' });

    const grammarStates: TranslationSessionState[] = [];
    await orchestrator.explainGrammar(settings, (s) => grammarStates.push(s));
    expect(grammarStates.at(-1)?.sourceGrammar.status).toBe('error');
  });

  it('runs on-demand phrase matching only when words are selected and quietly skips unverified rows', async () => {
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async ({ targetLanguage }: { targetLanguage: string }) => ({
        translate: vi.fn(async () => (targetLanguage === 'zh' ? '早上好' : 'おはようございます')),
        destroy: vi.fn(),
      })),
    });

    const promptSpy = vi.fn(async () =>
      JSON.stringify({
        matches: {
          zh: '早上好',
          // Intentionally hallucinated Japanese phrase that is NOT in 'おはようございます'
          ja: 'こんばんは',
        },
      }),
    );

    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        prompt: promptSpy,
        destroy: vi.fn(),
      })),
    });

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      'Good morning',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh', 'ja'] }),
      () => undefined,
    );

    // No background alignment call is made during translate()
    expect(promptSpy).toHaveBeenCalledTimes(0);
    expect(finalState.alignmentStatus).toBe('idle');
    expect(finalState.alignment).toBeNull();

    // Invoked on demand when the user selects words in a row
    const matchSnapshots: TranslationSessionState[] = [];
    await orchestrator.matchPhrase(
      { rowKey: 'source', text: 'Good morning', start: 0, end: 12 },
      (s) => matchSnapshots.push(s),
    );

    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(matchSnapshots.some((s) => s.alignmentStatus === 'loading')).toBe(true);
    const matched = matchSnapshots.at(-1);
    expect(matched?.alignmentStatus).toBe('done');
    expect(matched?.alignment?.rows.source?.spans).toHaveLength(1);
    expect(matched?.alignment?.rows.zh?.spans[0]?.text).toBe('早上好');
    expect(matched?.alignment?.rows.ja).toBeNull();

    // Selecting the same phrase again hits the per-session match cache
    await orchestrator.matchPhrase(
      { rowKey: 'source', text: 'Good morning', start: 0, end: 12 },
      () => undefined,
    );
    expect(promptSpy).toHaveBeenCalledTimes(1);
  });

  it('caches grammar explanations per (sourceLanguage, explanationLanguage) and tracks thinking state', async () => {
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn(async () => 'Bonjour le monde'),
        destroy: vi.fn(),
      })),
    });

    const promptSpy = vi.fn(async (userPrompt: string) => {
      if (userPrompt.includes('Align the following parallel texts')) {
        return JSON.stringify({
          groups: [{ groupId: 1, phrases: { source: 'Hello world', fr: 'Bonjour le monde' } }],
        });
      }
      return JSON.stringify({
        points: [
          {
            title: 'Definite article',
            explanation: 'Used before masculine singular noun.',
            examples: [
              { sentence: 'le monde', translation: 'the world' },
              { sentence: 'le soleil', translation: 'the sun' },
            ],
          },
        ],
      });
    });

    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        prompt: promptSpy,
        destroy: vi.fn(),
      })),
    });

    const orchestrator = createTranslationOrchestrator();
    const settings = createSettings({
      sourceLanguage: 'en',
      targetLanguages: ['fr'],
      grammarLanguage: 'en',
    });

    await orchestrator.translate('Hello world', settings, () => undefined);
    expect(promptSpy).toHaveBeenCalledTimes(0);

    const states1: TranslationSessionState[] = [];
    await orchestrator.explainGrammar(settings, (s) => states1.push(s));
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(states1[0]?.sourceGrammar.status).toBe('loading');
    expect(states1.at(-1)?.sourceGrammar.status).toBe('done');

    // Second call with same grammarLanguage hits cache without calling LanguageModel
    const states2: TranslationSessionState[] = [];
    await orchestrator.explainGrammar(settings, (s) => states2.push(s));
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(states2.at(-1)?.sourceGrammar.status).toBe('done');

    // Changing grammarLanguage triggers a fresh LanguageModel call
    await orchestrator.explainGrammar(
      createSettings({ ...settings, grammarLanguage: 'zh' }),
      () => undefined,
    );
    expect(promptSpy).toHaveBeenCalledTimes(2);
  });

  it('hits session cache immediately without re-invoking engines and isolates by engine, languages, and text', async () => {
    const detectSpy = vi.fn(async () => [{ detectedLanguage: 'en', confidence: 0.99 }]);
    const chromeTranslateSpy = vi.fn(async (text: string) => `CHR:${text}`);
    const alignPromptSpy = vi.fn(async () =>
      JSON.stringify({
        groups: [{ groupId: 1, phrases: { source: 'Hello', zh: 'CHR:Hello' } }],
      }),
    );

    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ detect: detectSpy, destroy: vi.fn() })),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ translate: chromeTranslateSpy, destroy: vi.fn() })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ prompt: alignPromptSpy, destroy: vi.fn() })),
    });

    const orchestrator = createTranslationOrchestrator({
      registry: new EngineRegistry(),
    });
    const chromeSettings = createSettings({
      sourceLanguage: 'auto',
      targetLanguages: ['zh'],
      engineMode: 'chrome',
    });

    const first = await orchestrator.translate('Hello', chromeSettings, () => undefined);
    expect(first.fromCache).toBe(false);
    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(chromeTranslateSpy).toHaveBeenCalledTimes(1);
    expect(alignPromptSpy).toHaveBeenCalledTimes(0);

    // Identical request hits cache immediately without calling any engine
    const second = await orchestrator.translate('Hello', chromeSettings, () => undefined);
    expect(second.fromCache).toBe(true);
    expect(second.detectedSourceLanguage).toBe('en');
    expect(second.rows[0]?.text).toBe('CHR:Hello');
    expect(second.alignmentStatus).toBe('idle');
    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(chromeTranslateSpy).toHaveBeenCalledTimes(1);
    expect(alignPromptSpy).toHaveBeenCalledTimes(0);

    // Different target language misses cache
    await orchestrator.translate(
      'Hello',
      createSettings({ ...chromeSettings, targetLanguages: ['ja'] }),
      () => undefined,
    );
    expect(chromeTranslateSpy).toHaveBeenCalledTimes(2);

    // Different text misses cache
    await orchestrator.translate('World', chromeSettings, () => undefined);
    expect(chromeTranslateSpy).toHaveBeenCalledTimes(3);

    // Different engine (local) isolates cache even for identical text & languages
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'qwen3.5-4b' }] }), { status: 200 });
      }
      return new Response(
        createSseStream([
          'data: {"choices":[{"delta":{"content":"LOC:Hello"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200 },
      );
    });

    const localResult = await orchestrator.translate(
      'Hello',
      createSettings({
        sourceLanguage: 'auto',
        targetLanguages: ['zh'],
        engineMode: 'local',
      }),
      () => undefined,
    );
    expect(localResult.fromCache).toBe(false);
    expect(localResult.activeEngine).toBe('local');
    expect(localResult.rows[0]?.text).toBe('LOC:Hello');
  });

  it('aborts in-flight session on cancel() or superseding translate()', async () => {
    let firstSignal: AbortSignal | undefined;
    let callCount = 0;

    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn((text: string, opts?: { signal?: AbortSignal }) => {
          callCount += 1;
          if (callCount === 1) {
            firstSignal = opts?.signal;
            return new Promise<string>(() => {
              // Hang indefinitely until aborted
            });
          }
          return Promise.resolve(`Done:${text}`);
        }),
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const firstStates: TranslationSessionState[] = [];
    const firstPromise = orchestrator.translate(
      'First',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh'] }),
      (s) => firstStates.push(s),
    );

    await vi.waitFor(() => {
      expect(firstSignal).toBeDefined();
    });
    expect(firstSignal?.aborted).toBe(false);

    // Superseding translate cancels the first signal cleanly
    const secondStates: TranslationSessionState[] = [];
    const secondFinal = await orchestrator.translate(
      'Second',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh'] }),
      (s) => secondStates.push(s),
    );

    expect(firstSignal?.aborted).toBe(true);
    expect(secondFinal.rows[0]).toMatchObject({ status: 'done', text: 'Done:Second' });
    await firstPromise;
    expect(firstStates.every((s) => s.rows[0]?.status !== 'done')).toBe(true);

    // Explicit cancel() also aborts in-flight session
    let thirdSignal: AbortSignal | undefined;
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: vi.fn((_text: string, opts?: { signal?: AbortSignal }) => {
          thirdSignal = opts?.signal;
          return new Promise<string>(() => {});
        }),
        destroy: vi.fn(),
      })),
    });

    const cancelOrchestrator = createTranslationOrchestrator();
    const cancelPromise = cancelOrchestrator.translate(
      'Third',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh'] }),
      () => undefined,
    );
    await vi.waitFor(() => {
      expect(thirdSignal).toBeDefined();
    });
    cancelOrchestrator.cancel();
    expect(thirdSignal?.aborted).toBe(true);
    await cancelPromise;
  });

  it('LocalReasoner sends json_schema for align and grammar, strips <think>, and returns null on malformed/aborted output', async () => {
    const capturedResponseFormats: Array<unknown> = [];

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'qwen2.5-7b-instruct-uncensored' }] }), {
          status: 200,
        });
      }
      const body = JSON.parse(String(init?.body)) as {
        response_format?: unknown;
      };
      capturedResponseFormats.push(body.response_format);
      return new Response(
        createSseStream([
          'data: {"choices":[{"delta":{"content":"<think>thinking</think>"}}]}\n\n',
          `data: {"choices":[{"delta":{"content":${JSON.stringify(
            JSON.stringify({
              groups: [{ groupId: 1, phrases: { source: 'Hi', zh: '嗨' } }],
            }),
          )}}}]}\n\n`,
          'data: [DONE]\n\n',
        ]),
        { status: 200 },
      );
    });

    const reasoner = new LocalReasoner({
      serverUrl: 'http://localhost:1234/v1',
      modelName: 'qwen2.5-7b-instruct-uncensored',
    });
    expect(await reasoner.isAvailable()).toBe(true);

    const thinkingStates: boolean[] = [];
    const aligned = await reasoner.align({
      sourceLanguage: 'en',
      sourceText: 'Hi',
      targets: [{ language: 'zh', text: '嗨' }],
      onThinking: (active) => thinkingStates.push(active),
    });
    expect(capturedResponseFormats[0]).toEqual({
      type: 'json_schema',
      json_schema: expect.objectContaining({ name: 'phrase_alignment' }),
    });
    expect(thinkingStates).toEqual([true, false]);
    expect(aligned?.rows.zh?.spans[0]?.text).toBe('嗨');

    await reasoner.explainGrammar({
      sourceLanguage: 'en',
      sourceText: 'Hi',
      explanationLanguage: 'en',
    });
    expect(capturedResponseFormats[1]).toEqual({
      type: 'json_schema',
      json_schema: expect.objectContaining({ name: 'grammar_explanation' }),
    });

    // Malformed JSON returns null cleanly
    fetchMock.mockResolvedValueOnce(
      new Response(
        createSseStream([
          'data: {"choices":[{"delta":{"content":"not-json"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200 },
      ),
    );
    expect(
      await reasoner.align({
        sourceLanguage: 'en',
        sourceText: 'Hi',
        targets: [{ language: 'zh', text: '嗨' }],
      }),
    ).toBeNull();

    // Aborted signal returns null cleanly
    const aborted = new AbortController();
    aborted.abort();
    expect(
      await reasoner.explainGrammar({
        sourceLanguage: 'en',
        sourceText: 'Hi',
        explanationLanguage: 'en',
        signal: aborted.signal,
      }),
    ).toBeNull();
  });

  it('omits destination language rows that match the detected or explicit source language', async () => {
    const detectSpy = vi.fn(async () => [{ detectedLanguage: 'en', confidence: 0.99 }]);
    const translateSpy = vi.fn(async (text: string) => `ZH:${text}`);

    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        detect: detectSpy,
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({
        translate: translateSpy,
        destroy: vi.fn(),
      })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const state = await orchestrator.translate(
      'Hello world',
      createSettings({
        sourceLanguage: 'auto',
        targetLanguages: ['en', 'zh'],
        engineMode: 'chrome',
      }),
      () => undefined,
    );

    expect(state.detectedSourceLanguage).toBe('en');
    expect(state.rows.map((r) => r.targetLanguage)).toEqual(['zh']);
    expect(state.rows[0]).toMatchObject({ status: 'done', text: 'ZH:Hello world' });
    expect(translateSpy).toHaveBeenCalledTimes(1);

    // When all target languages match the detected source language, show a clear notice and 0 rows
    const sameOnly = await orchestrator.translate(
      'Only English',
      createSettings({
        sourceLanguage: 'auto',
        targetLanguages: ['en'],
        engineMode: 'chrome',
      }),
      () => undefined,
    );
    expect(sameOnly.rows).toEqual([]);
    expect(sameOnly.notices).toContain('Original text is already in English.');
  });

  it('pairs TranslateGemma translator with a companion local chat model for alignment and grammar', async () => {
    const usedModels: Array<{ task: string; model: string }> = [];

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'translategemma-12b-it' },
              { id: 'qwen2.5-7b-instruct-uncensored' },
              { id: 'text-embedding-nomic-embed-text-v1.5' },
            ],
          }),
          { status: 200 },
        );
      }

      const body = JSON.parse(String(init?.body)) as {
        model: string;
        prompt?: string;
        messages?: Array<{ role: string; content: string }>;
        response_format?: { json_schema?: { name: string } };
      };

      if (body.response_format?.json_schema?.name === 'phrase_match') {
        usedModels.push({ task: 'match', model: body.model });
        return new Response(
          createSseStream([
            `data: {"choices":[{"delta":{"content":${JSON.stringify(
              JSON.stringify({
                matches: { zh: '你好' },
              }),
            )}}}]}\n\n`,
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }

      usedModels.push({ task: 'translate', model: body.model });
      expect(url.endsWith('/completions')).toBe(true);
      expect(body.prompt).toContain('<start_of_turn>user');
      return new Response(
        createSseStream([
          'data: {"choices":[{"text":"你好"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200 },
      );
    });

    const orchestrator = createTranslationOrchestrator();
    const state = await orchestrator.translate(
      'Hello',
      createSettings({
        sourceLanguage: 'en',
        targetLanguages: ['zh'],
        engineMode: 'local',
        localModel: 'translategemma-12b-it',
      }),
      () => undefined,
    );

    expect(state.activeEngine).toBe('local');
    expect(state.modelName).toBe('translategemma-12b-it');
    expect(state.rows[0]).toMatchObject({ status: 'done', text: '你好' });
    expect(state.alignmentStatus).toBe('idle');

    const matchStates: TranslationSessionState[] = [];
    await orchestrator.matchPhrase(
      { rowKey: 'source', text: 'Hello', start: 0, end: 5 },
      (s) => matchStates.push(s),
    );
    expect(matchStates.at(-1)?.alignmentStatus).toBe('done');
    expect(usedModels).toEqual([
      { task: 'translate', model: 'translategemma-12b-it' },
      { task: 'match', model: 'qwen2.5-7b-instruct-uncensored' },
    ]);
  });

  it('shares cached translations, alignment, and grammar across orchestrator instances via background L2 cache', async () => {
    const detectSpy = vi.fn(async () => [{ detectedLanguage: 'en', confidence: 0.99 }]);
    const chromeTranslateSpy = vi.fn(async (text: string) => `CHR:${text}`);
    const promptSpy = vi.fn(async (userPrompt: string) => {
      if (userPrompt.includes('Align the following parallel texts')) {
        return JSON.stringify({
          groups: [{ groupId: 1, phrases: { source: 'Cross tab', zh: 'CHR:Cross tab' } }],
        });
      }
      return JSON.stringify({
        points: [
          {
            title: 'Noun phrase',
            explanation: 'Simple noun phrase.',
            examples: [
              { sentence: 'Example one', translation: '例一' },
              { sentence: 'Example two', translation: '例二' },
            ],
          },
        ],
      });
    });

    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ detect: detectSpy, destroy: vi.fn() })),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ translate: chromeTranslateSpy, destroy: vi.fn() })),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ prompt: promptSpy, destroy: vi.fn() })),
    });

    const settings = createSettings({
      sourceLanguage: 'auto',
      targetLanguages: ['zh'],
      engineMode: 'chrome',
      grammarEnabled: true,
      grammarLanguage: 'en',
    });

    const tab1Orchestrator = createTranslationOrchestrator();
    const tab1Result = await tab1Orchestrator.translate('Cross tab', settings, () => undefined);
    expect(tab1Result.fromCache).toBe(false);
    await tab1Orchestrator.explainGrammar(settings, () => undefined);

    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(chromeTranslateSpy).toHaveBeenCalledTimes(1);
    expect(promptSpy).toHaveBeenCalledTimes(1);

    // Wait for fire-and-forget SESSION_CACHE_SET microtasks to settle
    await Promise.resolve();
    await Promise.resolve();

    // New orchestrator (simulating a new tab or page navigation with empty L1 cache)
    const tab2Orchestrator = createTranslationOrchestrator();
    const tab2Result = await tab2Orchestrator.translate('Cross tab', settings, () => undefined);

    expect(tab2Result.fromCache).toBe(true);
    expect(tab2Result.detectedSourceLanguage).toBe('en');
    expect(tab2Result.rows[0]?.text).toBe('CHR:Cross tab');
    expect(tab2Result.alignmentStatus).toBe('idle');
    expect(tab2Result.sourceGrammar.status).toBe('done');

    // No model APIs were re-invoked in tab 2
    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(chromeTranslateSpy).toHaveBeenCalledTimes(1);
    expect(promptSpy).toHaveBeenCalledTimes(1);
  });

  it('bounds concurrent local target translations and skips alignment above MAX_ALIGNMENT_TOTAL_CHARS', async () => {
    let inFlightTranslations = 0;
    let maxInFlightTranslations = 0;
    let alignCalls = 0;

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'qwen3.5-4b' }] }), { status: 200 });
      }
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      if ((body.messages[0]?.content ?? '').includes('phrase aligner')) {
        alignCalls += 1;
        return new Response(
          createSseStream([
            'data: {"choices":[{"delta":{"content":"{}"}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }

      inFlightTranslations += 1;
      maxInFlightTranslations = Math.max(maxInFlightTranslations, inFlightTranslations);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlightTranslations -= 1;

      const longTranslated = 'T'.repeat(700);
      return new Response(
        createSseStream([
          `data: {"choices":[{"delta":{"content":${JSON.stringify(longTranslated)}}}]}\n\n`,
          'data: [DONE]\n\n',
        ]),
        { status: 200 },
      );
    });

    const sourceText = 'S'.repeat(700);
    expect(sourceText.length + 3 * 700).toBeGreaterThan(MAX_ALIGNMENT_TOTAL_CHARS);

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      sourceText,
      createSettings({
        sourceLanguage: 'en',
        targetLanguages: ['zh', 'ja', 'ko'],
        engineMode: 'local',
      }),
      () => undefined,
    );

    expect(maxInFlightTranslations).toBeLessThanOrEqual(LOCAL_MAX_CONCURRENT_TRANSLATIONS);
    expect(finalState.rows.every((r) => r.status === 'done')).toBe(true);
    expect(alignCalls).toBe(0);
    expect(finalState.alignmentStatus).toBe('idle');
    expect(finalState.alignment).toBeNull();
  });

  it('surfaces actionable guidance when LanguageDetector is unavailable in auto mode', async () => {
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      'Hello world',
      createSettings({ sourceLanguage: 'auto', targetLanguages: ['zh'] }),
      () => undefined,
    );

    expect(
      finalState.notices.some((n) => n.includes('Select an explicit source language')),
    ).toBe(true);
    expect(finalState.rows[0]?.status).toBe('error');
  });

  it('sets needsUserActivation when Chrome AI creation throws NotAllowedError', async () => {
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'downloadable'),
      create: vi.fn(async () => {
        throw new DOMException('Requires a user gesture', 'NotAllowedError');
      }),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      'Hello world',
      createSettings({ sourceLanguage: 'en', targetLanguages: ['zh'] }),
      () => undefined,
    );

    expect(finalState.needsUserActivation).toBe(true);
    expect(finalState.notices.some((n) => n.includes('Download & retry'))).toBe(true);
    expect(finalState.rows[0]?.status).toBe('error');
  });

  it('sets needsUserActivation when LanguageDetector creation throws NotAllowedError in auto mode', async () => {
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'downloadable'),
      create: vi.fn(async () => {
        throw new DOMException('Requires a user gesture', 'NotAllowedError');
      }),
    });
    vi.stubGlobal('Translator', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(),
    });
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
    });

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      'Hello world',
      createSettings({ sourceLanguage: 'auto', targetLanguages: ['zh'] }),
      () => undefined,
    );

    expect(finalState.needsUserActivation).toBe(true);
    expect(finalState.notices.some((n) => n.includes('Download & retry'))).toBe(true);
    expect(finalState.rows[0]?.status).toBe('error');
  });
});

describe('Google Translate pipeline + background integration', () => {
  beforeEach(() => {
    resetBackgroundSessionCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setupGoogleChromeBridge(initialLocalStorage: Record<string, unknown> = {}) {
    const localStore: Record<string, unknown> = { ...initialLocalStorage };
    const chromeMock = {
      runtime: {
        lastError: undefined as chrome.runtime.LastError | undefined,
        sendMessage: vi.fn((message: unknown) => {
          return new Promise((resolve) => {
            const handled = handleRuntimeMessage(
              message,
              {} as chrome.runtime.MessageSender,
              resolve,
            );
            if (!handled) {
              resolve(undefined);
            }
          });
        }),
        connect: vi.fn(({ name }: { name: string }) => {
          const { clientPort, serverPort } = createPortBridge(name);
          handleStreamPort(serverPort);
          return clientPort;
        }),
      },
      storage: {
        local: {
          get: vi.fn(async (key?: string) => {
            if (typeof key === 'string') {
              return key in localStore ? { [key]: localStore[key] } : {};
            }
            return { ...localStore };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localStore, items);
          }),
          remove: vi.fn(async (key: string) => {
            delete localStore[key];
          }),
        },
      },
    };
    vi.stubGlobal('chrome', chromeMock);
    return { chromeMock, localStore };
  }

  it('translates in parallel via free endpoint with reasonerAvailable=false and alignmentStatus=unavailable', async () => {
    setupGoogleChromeBridge();
    const promptAvailability = vi.fn(async () => 'available');
    vi.stubGlobal('LanguageModel', { availability: promptAvailability, create: vi.fn() });

    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      const tl = parsed.searchParams.get('tl');
      const map: Record<string, string> = { 'zh-CN': '你好', ja: 'こんにちは', fr: 'Bonjour' };
      return new Response(
        JSON.stringify([[[map[tl ?? ''] ?? 'ok', 'Hello']], null, 'en']),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      'Hello',
      createSettings({
        engineMode: 'google',
        sourceLanguage: 'en',
        targetLanguages: ['zh', 'ja', 'fr'],
      }),
      () => undefined,
    );

    expect(finalState.activeEngine).toBe('google');
    expect(finalState.modelName).toBe('free');
    expect(finalState.reasonerAvailable).toBe(false);
    expect(finalState.alignmentStatus).toBe('unavailable');
    expect(promptAvailability).not.toHaveBeenCalled();
    expect(finalState.rows.map((r) => [r.targetLanguage, r.status, r.text])).toEqual([
      ['zh', 'done', '你好'],
      ['ja', 'done', 'こんにちは'],
      ['fr', 'done', 'Bonjour'],
    ]);
  });

  it('uses ready-only Chrome LanguageDetector when available and falls back to Google detect when downloadable', async () => {
    setupGoogleChromeBridge();
    const createReadyDetector = vi.fn(async () => ({
      detect: vi.fn(async () => [{ detectedLanguage: 'fr-FR', confidence: 0.98 }]),
      destroy: vi.fn(),
    }));
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'available'),
      create: createReadyDetector,
    });

    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      const sl = parsed.searchParams.get('sl');
      expect(sl).toBe('fr');
      return new Response(JSON.stringify([[['Hello', 'Bonjour']], null, 'fr']), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const orchestrator = createTranslationOrchestrator();
    const readyState = await orchestrator.translate(
      'Bonjour',
      createSettings({
        engineMode: 'google',
        sourceLanguage: 'auto',
        targetLanguages: ['en', 'fr'],
      }),
      () => undefined,
    );

    expect(createReadyDetector).toHaveBeenCalledTimes(1);
    expect(readyState.detectedSourceLanguage).toBe('fr');
    // Omits target language matching detected source language ('fr').
    expect(readyState.rows).toHaveLength(1);
    expect(readyState.rows[0]?.targetLanguage).toBe('en');

    // Now switch Chrome detector to 'downloadable': must NOT call create().
    const createDownloadable = vi.fn();
    vi.stubGlobal('LanguageDetector', {
      availability: vi.fn(async () => 'downloadable'),
      create: createDownloadable,
    });
    fetchMock.mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('sl') === 'auto') {
        return new Response(JSON.stringify([[['Hello', 'Hola']], null, 'es']), { status: 200 });
      }
      return new Response(JSON.stringify([[['Hello', 'Hola']], null, 'es']), { status: 200 });
    });

    const fallbackState = await orchestrator.translate(
      'Hola',
      createSettings({
        engineMode: 'google',
        sourceLanguage: 'auto',
        targetLanguages: ['en', 'es'],
      }),
      () => undefined,
    );

    expect(createDownloadable).not.toHaveBeenCalled();
    expect(fallbackState.detectedSourceLanguage).toBe('es');
    expect(fallbackState.rows.map((r) => r.targetLanguage)).toEqual(['en']);
  });

  it('isolates per-row errors (429 / 403 / network) without falling back to Chrome AI', async () => {
    setupGoogleChromeBridge({ [GOOGLE_API_KEY_STORAGE_KEY]: 'bad-key' });
    const chromeTranslatorAvailability = vi.fn(async () => 'available');
    vi.stubGlobal('Translator', { availability: chromeTranslatorAvailability, create: vi.fn() });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { target: string };
      if (body.target === 'ja') {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: 'Quota exceeded',
              errors: [{ reason: 'dailyLimitExceeded' }],
            },
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (body.target === 'fr') {
        throw new TypeError('Failed to fetch');
      }
      return new Response(
        JSON.stringify({
          data: { translations: [{ translatedText: '你好' }] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const orchestrator = createTranslationOrchestrator();
    const finalState = await orchestrator.translate(
      'Hello',
      createSettings({
        engineMode: 'google',
        sourceLanguage: 'en',
        targetLanguages: ['zh', 'ja', 'fr'],
      }),
      () => undefined,
    );

    expect(chromeTranslatorAvailability).not.toHaveBeenCalled();
    expect(finalState.rows[0]).toMatchObject({ targetLanguage: 'zh', status: 'done', text: '你好' });
    expect(finalState.rows[1]?.status).toBe('error');
    expect(finalState.rows[1]?.error).toMatch(/quota|rate limit/i);
    expect(finalState.rows[2]?.status).toBe('error');
    expect(finalState.rows[2]?.error).toMatch(/could not reach google translate/i);
  });

  it('partitions session cache cleanly between google:free and google:cloud-v2', async () => {
    const { localStore } = setupGoogleChromeBridge();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('translate_a/single')) {
        return new Response(JSON.stringify([[['你好-free', 'Hello']], null, 'en']), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({ data: { translations: [{ translatedText: '你好-cloud' }] } }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const orchestrator = createTranslationOrchestrator();
    const settings = createSettings({
      engineMode: 'google',
      sourceLanguage: 'en',
      targetLanguages: ['zh'],
    });

    const freeState = await orchestrator.translate('Hello', settings, () => undefined);
    expect(freeState.modelName).toBe('free');
    expect(freeState.rows[0]?.text).toBe('你好-free');
    expect(freeState.fromCache).toBe(false);

    // Repeat in free mode -> cache hit.
    const freeCached = await orchestrator.translate('Hello', settings, () => undefined);
    expect(freeCached.fromCache).toBe(true);
    expect(freeCached.rows[0]?.text).toBe('你好-free');

    // Add API key -> must NOT serve stale google:free cache entry.
    localStore[GOOGLE_API_KEY_STORAGE_KEY] = 'my-cloud-key';
    const cloudState = await orchestrator.translate('Hello', settings, () => undefined);
    expect(cloudState.modelName).toBe('cloud-v2');
    expect(cloudState.fromCache).toBe(false);
    expect(cloudState.rows[0]?.text).toBe('你好-cloud');
  });
});
