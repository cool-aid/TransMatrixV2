import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALIGNMENT_JSON_SCHEMA, GRAMMAR_JSON_SCHEMA } from '@/lib/alignment';
import type { DownloadProgress } from '@/lib/types';
import {
  ChromeDetector,
  ChromeReasoner,
  ChromeTranslator,
  getBuiltInAiBrand,
  isEdgeBrowser,
  normalizeToSupportedLanguage,
  type ChromeAIAvailability,
  type ChromeCreateMonitor,
  type ChromeDownloadProgressEvent,
  type ChromeLanguageDetectorStatic,
  type ChromeLanguageModelStatic,
  type ChromeTranslatorStatic,
} from './index';

function setChromeGlobals(mocks: {
  LanguageDetector?: ChromeLanguageDetectorStatic;
  Translator?: ChromeTranslatorStatic;
  LanguageModel?: ChromeLanguageModelStatic;
}) {
  if ('LanguageDetector' in mocks) {
    (globalThis as Record<string, unknown>).LanguageDetector = mocks.LanguageDetector;
  }
  if ('Translator' in mocks) {
    (globalThis as Record<string, unknown>).Translator = mocks.Translator;
  }
  if ('LanguageModel' in mocks) {
    (globalThis as Record<string, unknown>).LanguageModel = mocks.LanguageModel;
  }
}

function createFakeMonitor(events: ChromeDownloadProgressEvent[]) {
  return (monitor?: (m: ChromeCreateMonitor) => void) => {
    if (!monitor) {
      return;
    }
    const listeners: Array<(e: ChromeDownloadProgressEvent) => void> = [];
    monitor({
      addEventListener: (_type, listener) => {
        listeners.push(listener);
      },
    });
    for (const event of events) {
      for (const listener of listeners) {
        listener(event);
      }
    }
  };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).LanguageDetector;
  delete (globalThis as Record<string, unknown>).Translator;
  delete (globalThis as Record<string, unknown>).LanguageModel;
  vi.restoreAllMocks();
});

describe('ChromeDetector', () => {
  it('checks availability across Chrome 138 statuses', async () => {
    const detector = new ChromeDetector();
    expect(await detector.isAvailable()).toBe(false);

    const statuses: Array<[ChromeAIAvailability, boolean]> = [
      ['available', true],
      ['downloadable', true],
      ['downloading', true],
      ['unavailable', false],
    ];

    for (const [status, expected] of statuses) {
      setChromeGlobals({
        LanguageDetector: {
          availability: vi.fn().mockResolvedValue(status),
          create: vi.fn(),
        },
      });
      expect(await detector.isAvailable()).toBe(expected);
    }
  });

  it('normalizes BCP-47 tags and picks highest-confidence supported language', async () => {
    expect(normalizeToSupportedLanguage('zh-Hans')).toBe('zh');
    expect(normalizeToSupportedLanguage('zh-Hant')).toBe('zh-Hant');
    expect(normalizeToSupportedLanguage('zh-TW')).toBe('zh-Hant');
    expect(normalizeToSupportedLanguage('zh-HK')).toBe('zh-Hant');
    expect(normalizeToSupportedLanguage('en-US')).toBe('en');
    expect(normalizeToSupportedLanguage('nl-NL')).toBeNull();

    const destroyMock = vi.fn();
    const triggerMonitor = createFakeMonitor([
      { loaded: 50, total: 100 },
      { loaded: 100, total: 100 },
    ]);

    setChromeGlobals({
      LanguageDetector: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: vi.fn(async (options) => {
          triggerMonitor(options?.monitor);
          return {
            detect: vi.fn().mockResolvedValue([
              { detectedLanguage: 'und', confidence: 0.95 },
              { detectedLanguage: 'zh-Hans', confidence: 0.88 },
              { detectedLanguage: 'ja', confidence: 0.12 },
            ]),
            destroy: destroyMock,
          };
        }),
      },
    });

    const detector = new ChromeDetector();
    const progressEvents: DownloadProgress[] = [];
    const result = await detector.detect('你好世界', {
      onProgress: (p) => progressEvents.push(p),
    });

    expect(result).toEqual({ language: 'zh', confidence: 0.88 });
    expect(progressEvents).toEqual([
      { kind: 'language-detector', loaded: 50, total: 100, ratio: 0.5 },
      { kind: 'language-detector', loaded: 100, total: 100, ratio: 1 },
    ]);
    expect(destroyMock).toHaveBeenCalledTimes(1);
  });

  it('returns null when unavailable and throws AbortError when aborted', async () => {
    const detector = new ChromeDetector();
    expect(await detector.detect('hello')).toBeNull();

    const controller = new AbortController();
    controller.abort();
    await expect(detector.detect('hello', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('rethrows NotAllowedError when downloadable detector creation requires user activation', async () => {
    setChromeGlobals({
      LanguageDetector: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: vi.fn(async () => {
          throw new DOMException('Requires a user gesture', 'NotAllowedError');
        }),
      },
    });

    const detector = new ChromeDetector();
    await expect(detector.detect('hello')).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
  });
});

describe('ChromeTranslator', () => {
  it('passes through same-language text without calling Translator API', async () => {
    const availabilityMock = vi.fn();
    const createMock = vi.fn();
    setChromeGlobals({
      Translator: {
        availability: availabilityMock,
        create: createMock,
      },
    });

    const translator = new ChromeTranslator();
    const output = await translator.translate({
      text: 'Same language text',
      sourceLanguage: 'en',
      targetLanguage: 'en',
    });

    expect(output).toBe('Same language text');
    expect(availabilityMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it('streams incremental delta chunks, emits download progress, and caches per pair', async () => {
    const destroyMock = vi.fn();
    const triggerMonitor = createFakeMonitor([{ loaded: 0.4, total: 1 }]);
    const createMock = vi.fn(async (options) => {
      triggerMonitor(options.monitor);
      return {
        translate: vi.fn(),
        translateStreaming: vi.fn(async function* () {
          yield '你好';
          yield '，';
          yield '世界';
        }),
        destroy: destroyMock,
      };
    });

    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: createMock,
      },
    });

    const translator = new ChromeTranslator();
    const progress: DownloadProgress[] = [];
    const chunks: Array<{ accumulated: string; delta: string }> = [];

    const first = await translator.translate({
      text: 'Hello, world',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
      onProgress: (p) => progress.push(p),
      onChunk: (accumulated, delta) => chunks.push({ accumulated, delta }),
    });

    expect(first).toBe('你好，世界');
    expect(chunks).toEqual([
      { accumulated: '你好', delta: '你好' },
      { accumulated: '你好，', delta: '，' },
      { accumulated: '你好，世界', delta: '世界' },
    ]);
    expect(progress).toEqual([
      {
        kind: 'translator',
        languagePair: { source: 'en', target: 'zh' },
        loaded: 0.4,
        total: 1,
        ratio: 0.4,
      },
    ]);

    // Second call for same pair reuses cached instance without calling create again.
    const second = await translator.translate({
      text: 'Hello again',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
    expect(second).toBe('你好，世界');
    expect(createMock).toHaveBeenCalledTimes(1);

    translator.dispose();
    expect(destroyMock).toHaveBeenCalledTimes(1);
  });

  it('handles cumulative ReadableStream chunks and fallback translate()', async () => {
    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn(async ({ targetLanguage }) => {
          if (targetLanguage === 'ja') {
            return {
              translate: vi.fn(),
              translateStreaming: vi.fn(
                () =>
                  new ReadableStream<string>({
                    start(controller) {
                      controller.enqueue('こん');
                      controller.enqueue('こんにち');
                      controller.enqueue('こんにちは');
                      controller.close();
                    },
                  }),
              ),
            };
          }
          return {
            translate: vi.fn().mockResolvedValue('Bonjour'),
          };
        }),
      },
    });

    const translator = new ChromeTranslator();
    const jaChunks: Array<{ accumulated: string; delta: string }> = [];
    const jaResult = await translator.translate({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      onChunk: (accumulated, delta) => jaChunks.push({ accumulated, delta }),
    });
    expect(jaResult).toBe('こんにちは');
    expect(jaChunks).toEqual([
      { accumulated: 'こん', delta: 'こん' },
      { accumulated: 'こんにち', delta: 'にち' },
      { accumulated: 'こんにちは', delta: 'は' },
    ]);

    const frResult = await translator.translate({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'fr',
    });
    expect(frResult).toBe('Bonjour');
  });

  it('respects AbortSignal mid-stream', async () => {
    const controller = new AbortController();
    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn().mockResolvedValue({
          translate: vi.fn(),
          translateStreaming: vi.fn(async function* () {
            yield 'First';
            controller.abort();
            yield 'Second';
          }),
        }),
      },
    });

    const translator = new ChromeTranslator();
    await expect(
      translator.translate({
        text: 'Hello',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not wedge subsequent callers when the first caller aborts during pending create()', async () => {
    const deferred: {
      resolve?: (instance: { translate: (text: string) => Promise<string> }) => void;
    } = {};
    const createMock = vi.fn(
      (options?: { signal?: AbortSignal }) =>
        new Promise<{ translate: (text: string) => Promise<string> }>((resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
          deferred.resolve = resolve;
        }),
    );

    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: createMock,
      },
    });

    const translator = new ChromeTranslator();
    const controller1 = new AbortController();
    const controller2 = new AbortController();

    const firstPromise = translator.translate({
      text: 'First',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
      signal: controller1.signal,
    });

    await vi.waitFor(() => {
      expect(createMock).toHaveBeenCalledTimes(1);
    });
    expect(createMock.mock.calls[0]?.[0]?.signal).toBeUndefined();

    // Cancel caller 1 before create() settles, then immediately start caller 2 for the same pair.
    controller1.abort();
    await expect(firstPromise).rejects.toMatchObject({ name: 'AbortError' });

    const secondPromise = translator.translate({
      text: 'Second',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
      signal: controller2.signal,
    });

    expect(createMock).toHaveBeenCalledTimes(1);
    deferred.resolve?.({
      translate: vi.fn(async (text: string) => `ZH:${text}`),
    });

    await expect(secondPromise).resolves.toBe('ZH:Second');
  });

  it('evicts poisoned cached translator and retries once on UnknownError', async () => {
    const firstDestroy = vi.fn();
    const secondDestroy = vi.fn();
    let firstCallCount = 0;

    const createMock = vi
      .fn()
      .mockResolvedValueOnce({
        translate: vi.fn(async () => {
          firstCallCount += 1;
          if (firstCallCount === 1) {
            return '안녕';
          }
          throw new DOMException('Other generic failures occurred.', 'UnknownError');
        }),
        destroy: firstDestroy,
      })
      .mockResolvedValueOnce({
        translate: vi.fn(async (text: string) => `KO:${text}`),
        destroy: secondDestroy,
      });

    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('available'),
        create: createMock,
      },
    });

    const translator = new ChromeTranslator();
    await expect(
      translator.translate({
        text: 'Hi',
        sourceLanguage: 'en',
        targetLanguage: 'ko',
      }),
    ).resolves.toBe('안녕');

    // Second call hits the cached instance which throws UnknownError; it should evict, recreate, and succeed.
    await expect(
      translator.translate({
        text: 'Hello',
        sourceLanguage: 'en',
        targetLanguage: 'ko',
      }),
    ).resolves.toBe('KO:Hello');

    expect(createMock).toHaveBeenCalledTimes(2);
    expect(firstDestroy).toHaveBeenCalledTimes(1);
    expect(secondDestroy).not.toHaveBeenCalled();
  });

  it('falls back from translateStreaming() to translate() on fresh UnknownError', async () => {
    const firstDestroy = vi.fn();
    const secondTranslate = vi.fn(async () => 'こんにちは');
    const secondStreaming = vi.fn();

    const createMock = vi
      .fn()
      .mockResolvedValueOnce({
        translate: vi.fn(),
        translateStreaming: vi.fn(async function* () {
          throw new DOMException('Other generic failures occurred.', 'UnknownError');
        }),
        destroy: firstDestroy,
      })
      .mockResolvedValueOnce({
        translate: secondTranslate,
        translateStreaming: secondStreaming,
      });

    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('available'),
        create: createMock,
      },
    });

    const translator = new ChromeTranslator();
    const chunks: string[] = [];
    const result = await translator.translate({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      onChunk: (acc) => chunks.push(acc),
    });

    expect(result).toBe('こんにちは');
    expect(chunks).toEqual(['こんにちは']);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(firstDestroy).toHaveBeenCalledTimes(1);
    expect(secondStreaming).not.toHaveBeenCalled();
    expect(secondTranslate).toHaveBeenCalledTimes(1);
  });

  it('retries Translator.create() once on transient UnknownError but not on NotAllowedError', async () => {
    const createMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('Other generic failures occurred.', 'UnknownError'))
      .mockResolvedValueOnce({
        translate: vi.fn(async () => '你好'),
      });

    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('available'),
        create: createMock,
      },
    });

    const translator = new ChromeTranslator();
    await expect(
      translator.translate({
        text: 'Hello',
        sourceLanguage: 'en',
        targetLanguage: 'zh',
      }),
    ).resolves.toBe('你好');
    expect(createMock).toHaveBeenCalledTimes(2);

    const notAllowedCreate = vi
      .fn()
      .mockRejectedValue(new DOMException('Requires a user gesture', 'NotAllowedError'));
    setChromeGlobals({
      Translator: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: notAllowedCreate,
      },
    });

    await expect(
      translator.translate({
        text: 'Hello',
        sourceLanguage: 'en',
        targetLanguage: 'ko',
      }),
    ).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(notAllowedCreate).toHaveBeenCalledTimes(1);
  });

  it('pivots through English when a non-English pair (e.g. th -> ja) is unavailable', async () => {
    const availabilityMock = vi.fn(async ({ sourceLanguage, targetLanguage }) => {
      if (sourceLanguage === 'th' && targetLanguage === 'ja') return 'unavailable';
      if (sourceLanguage === 'th' && targetLanguage === 'en') return 'available';
      if (sourceLanguage === 'en' && targetLanguage === 'ja') return 'available';
      return 'unavailable';
    });
    const createMock = vi.fn(async ({ sourceLanguage, targetLanguage }) => ({
      translate: vi.fn(async (text: string) => {
        if (sourceLanguage === 'th' && targetLanguage === 'en') return 'Hello';
        if (sourceLanguage === 'en' && targetLanguage === 'ja') return `JA:${text}`;
        throw new Error('Unexpected pair');
      }),
    }));

    setChromeGlobals({
      Translator: { availability: availabilityMock, create: createMock },
    });

    const translator = new ChromeTranslator();
    const chunks: string[] = [];
    const result = await translator.translate({
      text: 'สวัสดี',
      sourceLanguage: 'th',
      targetLanguage: 'ja',
      onChunk: (acc) => chunks.push(acc),
    });

    expect(result).toBe('JA:Hello');
    // Intermediate English pivot must not flash into streamed UI chunks.
    expect(chunks).toEqual(['JA:Hello']);
    expect(createMock).toHaveBeenCalledTimes(2);
  });
});

describe('ChromeReasoner', () => {
  it('checks LanguageModel availability gracefully', async () => {
    const reasoner = new ChromeReasoner();
    expect(await reasoner.isAvailable()).toBe(false);

    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('unavailable'),
        create: vi.fn(),
      },
    });
    expect(await reasoner.isAvailable()).toBe(false);

    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: vi.fn(),
      },
    });
    expect(await reasoner.isAvailable()).toBe(true);
  });

  it('aligns rows with ALIGNMENT_JSON_SCHEMA, emits download progress, and verifies spans', async () => {
    const destroyMock = vi.fn();
    const promptMock = vi.fn().mockResolvedValue(
      JSON.stringify({
        groups: [
          { groupId: 1, phrases: { source: 'I love', zh: '我喜欢', ja: 'hallucinated' } },
          { groupId: 2, phrases: { source: 'music', zh: '音乐', ja: '音楽' } },
        ],
      }),
    );
    const triggerMonitor = createFakeMonitor([{ loaded: 25, total: 100 }]);

    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('downloadable'),
        create: vi.fn(async (options) => {
          triggerMonitor(options?.monitor);
          return {
            prompt: promptMock,
            destroy: destroyMock,
          };
        }),
      },
    });

    const reasoner = new ChromeReasoner();
    const progress: DownloadProgress[] = [];
    const alignment = await reasoner.align({
      sourceLanguage: 'en',
      sourceText: 'I love music.',
      targets: [
        { language: 'zh', text: '我喜欢音乐。' },
        { language: 'ja', text: '私は音楽が好きです。' },
      ],
      onProgress: (p) => progress.push(p),
    });

    expect(promptMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ responseConstraint: ALIGNMENT_JSON_SCHEMA }),
    );
    expect(progress).toEqual([
      { kind: 'language-model', loaded: 25, total: 100, ratio: 0.25 },
    ]);
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(alignment).not.toBeNull();
    expect(alignment?.rows.source?.spans).toHaveLength(2);
    expect(alignment?.rows.zh?.spans).toEqual([
      { groupId: 1, start: 0, end: 3, text: '我喜欢' },
      { groupId: 2, start: 3, end: 5, text: '音乐' },
    ]);
    // Partially verified row keeps the valid phrase spans instead of dropping the whole row.
    expect(alignment?.rows.ja?.spans).toEqual([
      { groupId: 2, start: 2, end: 4, text: '音楽' },
    ]);
  });

  it('explains grammar with GRAMMAR_JSON_SCHEMA and destroys temporary session', async () => {
    const destroyMock = vi.fn();
    const promptMock = vi.fn().mockResolvedValue(
      JSON.stringify({
        points: [
          {
            title: '把字句',
            explanation: 'Marks the object before the verb.',
            examples: [
              { sentence: '我把书看完了。', translation: 'I finished reading the book.' },
              { sentence: '请把门关上。', translation: 'Please close the door.' },
            ],
          },
        ],
      }),
    );

    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn().mockResolvedValue({
          prompt: promptMock,
          destroy: destroyMock,
        }),
      },
    });

    const reasoner = new ChromeReasoner();
    const grammar = await reasoner.explainGrammar({
      sourceLanguage: 'zh',
      sourceText: '请把门关上。',
      explanationLanguage: 'en',
    });

    expect(promptMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ responseConstraint: GRAMMAR_JSON_SCHEMA }),
    );
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(grammar).toEqual({
      sourceLanguage: 'zh',
      explanationLanguage: 'en',
      points: [
        {
          title: '把字句',
          explanation: 'Marks the object before the verb.',
          examples: [
            { sentence: '我把书看完了。', translation: 'I finished reading the book.' },
            { sentence: '请把门关上。', translation: 'Please close the door.' },
          ],
        },
      ],
    });
  });

  it('returns null cleanly on unavailability, NotAllowedError, or malformed output', async () => {
    const reasoner = new ChromeReasoner();

    // Missing global
    expect(
      await reasoner.align({
        sourceLanguage: 'en',
        sourceText: 'Hello',
        targets: [{ language: 'zh', text: '你好' }],
      }),
    ).toBeNull();

    // NotAllowedError from create()
    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn().mockRejectedValue(new DOMException('User denied', 'NotAllowedError')),
      },
    });
    expect(
      await reasoner.explainGrammar({
        sourceLanguage: 'en',
        sourceText: 'Hello',
        explanationLanguage: 'en',
      }),
    ).toBeNull();

    // Malformed JSON still destroys session and returns null
    const destroyMock = vi.fn();
    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn().mockResolvedValue({
          prompt: vi.fn().mockResolvedValue('{not valid json'),
          destroy: destroyMock,
        }),
      },
    });
    expect(
      await reasoner.align({
        sourceLanguage: 'en',
        sourceText: 'Hello',
        targets: [{ language: 'zh', text: '你好' }],
      }),
    ).toBeNull();
    expect(destroyMock).toHaveBeenCalledTimes(1);
  });

  it('skips download monitor when models are already available', async () => {
    const detectorCreate = vi.fn(async (options) => {
      expect(options?.monitor).toBeUndefined();
      return {
        detect: vi.fn().mockResolvedValue([{ detectedLanguage: 'en', confidence: 0.99 }]),
        destroy: vi.fn(),
      };
    });
    const translatorCreate = vi.fn(async (options) => {
      expect(options?.monitor).toBeUndefined();
      return {
        translate: vi.fn().mockResolvedValue('你好'),
        destroy: vi.fn(),
      };
    });
    const lmCreate = vi.fn(async (options) => {
      expect(options?.monitor).toBeUndefined();
      return {
        prompt: vi.fn().mockResolvedValue(JSON.stringify({ matches: { zh: '你好' } })),
        destroy: vi.fn(),
      };
    });

    setChromeGlobals({
      LanguageDetector: {
        availability: vi.fn().mockResolvedValue('available'),
        create: detectorCreate,
      },
      Translator: {
        availability: vi.fn().mockResolvedValue('available'),
        create: translatorCreate,
      },
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('available'),
        create: lmCreate,
      },
    });

    const progressEvents: DownloadProgress[] = [];
    const detector = new ChromeDetector();
    await detector.detect('Hello', { onProgress: (p) => progressEvents.push(p) });

    const translator = new ChromeTranslator();
    await translator.translate({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
      onProgress: (p) => progressEvents.push(p),
    });

    const reasoner = new ChromeReasoner();
    await reasoner.matchPhrase({
      selectedRowKey: 'source',
      selectedLanguage: 'en',
      selectedText: 'Hello',
      selectedStart: 0,
      selectedEnd: 5,
      rows: [
        { rowKey: 'source', language: 'en', text: 'Hello' },
        { rowKey: 'zh', language: 'zh', text: '你好' },
      ],
      onProgress: (p) => progressEvents.push(p),
    });

    expect(detectorCreate).toHaveBeenCalledTimes(1);
    expect(translatorCreate).toHaveBeenCalledTimes(1);
    expect(lmCreate).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 0, topK: 1 }),
    );
    expect(progressEvents).toEqual([]);
  });

  it('falls back to default LanguageModel.create options if deterministic sampling params throw', async () => {
    const promptMock = vi.fn().mockResolvedValue(JSON.stringify({ matches: { zh: '猫' } }));
    const lmCreate = vi
      .fn()
      .mockRejectedValueOnce(new RangeError('Unsupported topK/temperature'))
      .mockResolvedValueOnce({
        prompt: promptMock,
        destroy: vi.fn(),
      });

    setChromeGlobals({
      LanguageModel: {
        availability: vi.fn().mockResolvedValue('available'),
        create: lmCreate,
      },
    });

    const reasoner = new ChromeReasoner();
    const matched = await reasoner.matchPhrase({
      selectedRowKey: 'source',
      selectedLanguage: 'en',
      selectedText: 'cat',
      selectedStart: 4,
      selectedEnd: 7,
      rows: [
        { rowKey: 'source', language: 'en', text: 'The cat sat.' },
        { rowKey: 'zh', language: 'zh', text: '猫坐着。' },
      ],
    });

    expect(lmCreate).toHaveBeenCalledTimes(2);
    expect(matched?.rows.zh?.spans[0]?.text).toBe('猫');
  });
});

describe('getBuiltInAiBrand', () => {
  it('defaults to Chrome and Gemini Nano when not on Edge', () => {
    const chromeNav = {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    };
    expect(isEdgeBrowser(chromeNav)).toBe(false);
    expect(getBuiltInAiBrand(chromeNav)).toEqual({
      browserName: 'Chrome',
      builtInLabel: 'Chrome Built-in',
      languageModelName: 'Gemini Nano',
    });
  });

  it('detects Microsoft Edge via userAgent Edg/ token', () => {
    const edgeNav = {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
    };
    expect(isEdgeBrowser(edgeNav)).toBe(true);
    expect(getBuiltInAiBrand(edgeNav)).toEqual({
      browserName: 'Edge',
      builtInLabel: 'Edge Built-in',
      languageModelName: 'Phi-4-mini',
    });
  });

  it('detects Microsoft Edge via navigator.userAgentData.brands', () => {
    const edgeNav = {
      userAgent: 'Mozilla/5.0',
      userAgentData: {
        brands: [{ brand: 'Chromium' }, { brand: 'Microsoft Edge' }],
      },
    };
    expect(isEdgeBrowser(edgeNav)).toBe(true);
    expect(getBuiltInAiBrand(edgeNav)).toEqual({
      browserName: 'Edge',
      builtInLabel: 'Edge Built-in',
      languageModelName: 'Phi-4-mini',
    });
  });

  it('reports Phi-4-mini from ChromeReasoner.modelName on Edge', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
    );
    try {
      const reasoner = new ChromeReasoner();
      expect(reasoner.modelName).toBe('Phi-4-mini');
    } finally {
      vi.restoreAllMocks();
    }
  });
});
