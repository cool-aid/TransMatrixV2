import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleContextMenuClick,
  handleInstalled,
  handleRuntimeMessage,
  handleStreamPort,
  handleTtsPort,
  pickChineseChromeTtsVoice,
  resetBackgroundSessionCache,
  resetStandaloneTranslatorState,
  resetTtsBackgroundState,
  setupBackground,
} from '@/entrypoints/background';
import { CONTEXT_MENU_ID, DEFAULT_SETTINGS } from '@/lib/constants';
import { LOCAL_STREAM_PORT, TTS_PORT } from '@/lib/messaging/protocol';
import { GOOGLE_API_KEY_STORAGE_KEY } from '@/lib/settings';

function createChromeMock(
  initialSyncStorage: Record<string, unknown> = {},
  initialLocalStorage: Record<string, unknown> = {},
) {
  const syncStore: Record<string, unknown> = { ...initialSyncStorage };
  const localStore: Record<string, unknown> = { ...initialLocalStorage };
  const sessionStore: Record<string, unknown> = {};

  const installedListeners: Array<(details: chrome.runtime.InstalledDetails) => void> = [];
  const startupListeners: Array<() => void> = [];
  const clickedListeners: Array<
    (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void
  > = [];
  const messageListeners: Array<
    (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response: unknown) => void,
    ) => boolean | void
  > = [];
  const connectListeners: Array<(port: chrome.runtime.Port) => void> = [];

  const chromeMock = {
    runtime: {
      lastError: undefined as chrome.runtime.LastError | undefined,
      onInstalled: {
        addListener: vi.fn((fn) => installedListeners.push(fn)),
      },
      onStartup: {
        addListener: vi.fn((fn) => startupListeners.push(fn)),
      },
      onMessage: {
        addListener: vi.fn((fn) => messageListeners.push(fn)),
      },
      onConnect: {
        addListener: vi.fn((fn) => connectListeners.push(fn)),
      },
    },
    contextMenus: {
      create: vi.fn((_props: unknown, cb?: () => void) => cb?.()),
      onClicked: {
        addListener: vi.fn((fn) => clickedListeners.push(fn)),
      },
    },
    tabs: {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    },
    storage: {
      sync: {
        get: vi.fn(async () => ({ ...syncStore })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(syncStore, items);
        }),
      },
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
      session: {
        get: vi.fn(async (key?: string) => {
          if (typeof key === 'string') {
            return key in sessionStore ? { [key]: sessionStore[key] } : {};
          }
          return { ...sessionStore };
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(sessionStore, items);
        }),
      },
    },
  };

  vi.stubGlobal('chrome', chromeMock);

  return {
    chromeMock,
    syncStore,
    sessionStore,
    installedListeners,
    startupListeners,
    clickedListeners,
    messageListeners,
    connectListeners,
  };
}

function createPortMock(name: string) {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();

  const port = {
    name,
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: {
      addListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.add(fn)),
      removeListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.delete(fn)),
    },
    onDisconnect: {
      addListener: vi.fn((fn: () => void) => disconnectListeners.add(fn)),
      removeListener: vi.fn((fn: () => void) => disconnectListeners.delete(fn)),
    },
    emitMessage(msg: unknown) {
      for (const fn of [...messageListeners]) fn(msg);
    },
    emitDisconnect() {
      for (const fn of [...disconnectListeners]) fn();
    },
  };

  return port as unknown as chrome.runtime.Port & {
    postMessage: ReturnType<typeof vi.fn>;
    emitMessage: (msg: unknown) => void;
    emitDisconnect: () => void;
  };
}

describe('background service worker', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetBackgroundSessionCache();
    resetStandaloneTranslatorState();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers context menu and seeds DEFAULT_SETTINGS only on fresh install without overwriting existing keys', async () => {
    const { chromeMock, syncStore } = createChromeMock({ sourceLanguage: 'en' });

    await handleInstalled({ reason: 'install' } as chrome.runtime.InstalledDetails);

    expect(chromeMock.contextMenus.create).toHaveBeenCalledWith(
      {
        id: CONTEXT_MENU_ID,
        title: 'Translate with TransMatrix',
        contexts: ['selection'],
      },
      expect.any(Function),
    );
    expect(syncStore.sourceLanguage).toBe('en');
    expect(syncStore.targetLanguages).toEqual(DEFAULT_SETTINGS.targetLanguages);
    expect(syncStore.engineMode).toBe(DEFAULT_SETTINGS.engineMode);
    expect(syncStore.localServerUrl).toBe(DEFAULT_SETTINGS.localServerUrl);
  });

  it('preserves v1/existing settings on update and only backfills missing v2 keys', async () => {
    const v1Settings = {
      sourceLanguage: 'ja',
      targetLanguages: ['en', 'fr'],
    };
    const { chromeMock, syncStore } = createChromeMock(v1Settings);

    await handleInstalled({
      reason: 'update',
      previousVersion: '1.0.0',
    } as chrome.runtime.InstalledDetails);

    expect(chromeMock.contextMenus.create).toHaveBeenCalledTimes(1);
    expect(syncStore.sourceLanguage).toBe('ja');
    expect(syncStore.targetLanguages).toEqual(['en', 'fr']);
    expect(syncStore.engineMode).toBe(DEFAULT_SETTINGS.engineMode);
    expect(syncStore.localServerUrl).toBe(DEFAULT_SETTINGS.localServerUrl);
    expect(chromeMock.storage.sync.set).toHaveBeenCalledTimes(1);
    const written = chromeMock.storage.sync.set.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(written).not.toHaveProperty('sourceLanguage');
    expect(written).not.toHaveProperty('targetLanguages');

    // When all v2 keys already exist, update makes no storage writes.
    chromeMock.storage.sync.set.mockClear();
    await handleInstalled({
      reason: 'update',
      previousVersion: '2.0.0',
    } as chrome.runtime.InstalledDetails);
    expect(chromeMock.storage.sync.set).not.toHaveBeenCalled();
  });

  it('dispatches TRANSLATE_SELECTION to tab on context menu click and handles tabs without content script', () => {
    const { chromeMock } = createChromeMock();

    handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_ID,
        selectionText: 'Bonjour',
        editable: false,
        pageUrl: 'https://example.com',
      },
      { id: 42 } as chrome.tabs.Tab,
    );
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(42, {
      type: 'TRANSLATE_SELECTION',
      text: 'Bonjour',
    });

    chromeMock.tabs.sendMessage.mockRejectedValueOnce(new Error('Receiving end does not exist'));
    expect(() =>
      handleContextMenuClick(
        {
          menuItemId: CONTEXT_MENU_ID,
          selectionText: 'Hello',
          editable: false,
          pageUrl: 'chrome://settings',
        },
        { id: 7 } as chrome.tabs.Tab,
      ),
    ).not.toThrow();

    chromeMock.tabs.sendMessage.mockClear();
    handleContextMenuClick(
      {
        menuItemId: 'other-menu',
        selectionText: 'Hello',
        editable: false,
        pageUrl: 'https://example.com',
      },
      { id: 7 } as chrome.tabs.Tab,
    );
    expect(chromeMock.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('targets info.frameId, falls back to frameId 0 for PDF viewer iframes, and opens standalone translator popup when no content script is attached', async () => {
    const { chromeMock, sessionStore } = createChromeMock();
    const createWindow = vi.fn().mockResolvedValue({ id: 900, tabs: [{ id: 901 }] });
    const updateWindow = vi.fn().mockResolvedValue({ id: 900 });
    Object.assign(chromeMock, {
      windows: {
        create: createWindow,
        update: updateWindow,
      },
      runtime: {
        ...chromeMock.runtime,
        getURL: vi.fn((p: string) => `chrome-extension://test-id/${p}`),
      },
    });

    // 1. Targets specific iframe when frameId is provided.
    handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_ID,
        selectionText: 'Inside iframe',
        editable: false,
        frameId: 5,
        pageUrl: 'https://example.com/viewer',
      },
      { id: 10 } as chrome.tabs.Tab,
    );
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(
        10,
        { type: 'TRANSLATE_SELECTION', text: 'Inside iframe' },
        { frameId: 5 },
      );
    });
    expect(createWindow).not.toHaveBeenCalled();

    // 2. Falls back to top-level frameId 0 when PDFium child frame rejects.
    chromeMock.tabs.sendMessage.mockReset();
    chromeMock.tabs.sendMessage
      .mockRejectedValueOnce(new Error('Could not establish connection'))
      .mockResolvedValueOnce(undefined);

    handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_ID,
        selectionText: 'PDF text',
        editable: false,
        frameId: 12,
        pageUrl: 'https://example.com/sample.pdf',
      },
      { id: 11 } as chrome.tabs.Tab,
    );
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenNthCalledWith(
        1,
        11,
        { type: 'TRANSLATE_SELECTION', text: 'PDF text' },
        { frameId: 12 },
      );
      expect(chromeMock.tabs.sendMessage).toHaveBeenNthCalledWith(
        2,
        11,
        { type: 'TRANSLATE_SELECTION', text: 'PDF text' },
        { frameId: 0 },
      );
    });
    expect(createWindow).not.toHaveBeenCalled();

    // 3. Opens standalone translator popup when tab has no content script (e.g. file:// PDF).
    chromeMock.tabs.sendMessage.mockReset();
    chromeMock.tabs.sendMessage.mockRejectedValue(new Error('Receiving end does not exist'));

    handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_ID,
        selectionText: 'Local PDF text',
        editable: false,
        frameId: 3,
        pageUrl: 'file:///Users/test/doc.pdf',
      },
      { id: 12 } as chrome.tabs.Tab,
    );
    await vi.waitFor(() => {
      expect(createWindow).toHaveBeenCalledWith({
        url: 'chrome-extension://test-id/translator.html?text=Local%20PDF%20text',
        type: 'popup',
        width: 460,
        height: 560,
        focused: true,
      });
    });
    expect(sessionStore.transmatrix_pending_translation_v1).toBe('Local PDF text');

    // 4. Subsequent fallback reuses & focuses the existing standalone translator popup.
    chromeMock.tabs.sendMessage.mockReset();
    chromeMock.tabs.sendMessage
      .mockRejectedValueOnce(new Error('Receiving end does not exist'))
      .mockResolvedValueOnce(undefined);

    handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_ID,
        selectionText: 'Second PDF text',
        editable: false,
        frameId: 0,
        pageUrl: 'file:///Users/test/doc.pdf',
      },
      { id: 12 } as chrome.tabs.Tab,
    );
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(901, {
        type: 'TRANSLATE_SELECTION',
        text: 'Second PDF text',
      });
      expect(updateWindow).toHaveBeenCalledWith(900, { focused: true });
    });
    expect(createWindow).toHaveBeenCalledTimes(1);
  });

  it('handles LOCAL_LIST_MODELS and LOCAL_TEST_CONNECTION messages', async () => {
    createChromeMock();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'qwen3.5-4b' }] }), { status: 200 }),
    );
    const listResponse = await new Promise((resolve) => {
      const keepOpen = handleRuntimeMessage(
        { type: 'LOCAL_LIST_MODELS', serverUrl: 'http://localhost:1234/v1' },
        {},
        resolve,
      );
      expect(keepOpen).toBe(true);
    });
    expect(listResponse).toEqual({ ok: true, models: [{ id: 'qwen3.5-4b' }] });

    const remoteErrorResponse = await new Promise((resolve) => {
      const keepOpen = handleRuntimeMessage(
        { type: 'LOCAL_LIST_MODELS', serverUrl: 'https://evil.com/v1' },
        {},
        resolve,
      );
      expect(keepOpen).toBe(true);
    });
    expect(remoteErrorResponse).toMatchObject({ ok: false });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'qwen3.5-4b' }] }), { status: 200 }),
    );
    const testResponse = await new Promise((resolve) => {
      const keepOpen = handleRuntimeMessage(
        {
          type: 'LOCAL_TEST_CONNECTION',
          serverUrl: 'http://localhost:1234/v1',
          preferredModel: 'qwen3.5-4b',
        },
        {},
        resolve,
      );
      expect(keepOpen).toBe(true);
    });
    expect(testResponse).toEqual({
      ok: true,
      reachable: true,
      models: [{ id: 'qwen3.5-4b' }],
      selectedModel: 'qwen3.5-4b',
      modelLoaded: true,
    });

    expect(handleRuntimeMessage({ type: 'UNKNOWN' }, {}, vi.fn())).toBe(false);
  });

  it('streams over LOCAL_STREAM_PORT and aborts active streams on abort or disconnect', async () => {
    createChromeMock();
    const encoder = new TextEncoder();

    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"<think>x</think>Hi"}}]}\n\n'),
            );
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        }),
        { status: 200 },
      ),
    );

    const port = createPortMock(LOCAL_STREAM_PORT);
    handleStreamPort(port);

    port.emitMessage({
      type: 'start',
      payload: {
        requestId: 's1',
        serverUrl: 'http://localhost:1234/v1',
        model: 'qwen2.5-7b-instruct-uncensored',
        messages: [{ role: 'user', content: 'Hello' }],
      },
    });

    await vi.waitFor(() => {
      expect(port.postMessage).toHaveBeenCalledWith({
        type: 'done',
        requestId: 's1',
        content: 'Hi',
      });
    });

    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'thinking',
      requestId: 's1',
      active: true,
    });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'thinking',
      requestId: 's1',
      active: false,
    });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'delta',
      requestId: 's1',
      text: 'Hi',
    });

    // Abort / disconnect cleans up in-flight AbortController
    let capturedSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {
        // Keep pending until aborted
      });
    });

    const port2 = createPortMock(LOCAL_STREAM_PORT);
    handleStreamPort(port2);
    port2.emitMessage({
      type: 'start',
      payload: {
        requestId: 's2',
        serverUrl: 'http://localhost:1234/v1',
        model: 'qwen2.5-7b-instruct-uncensored',
        messages: [{ role: 'user', content: 'Wait' }],
      },
    });

    await vi.waitFor(() => {
      expect(capturedSignal).toBeDefined();
    });
    expect(capturedSignal?.aborted).toBe(false);

    port2.emitDisconnect();
    expect(capturedSignal?.aborted).toBe(true);

    // Explicit abort message aborts only that requestId
    let abortMsgSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url, init) => {
      abortMsgSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    const port3 = createPortMock(LOCAL_STREAM_PORT);
    handleStreamPort(port3);
    port3.emitMessage({
      type: 'start',
      payload: {
        requestId: 's3',
        serverUrl: 'http://localhost:1234/v1',
        model: 'qwen2.5-7b-instruct-uncensored',
        messages: [{ role: 'user', content: 'Wait' }],
      },
    });

    await vi.waitFor(() => {
      expect(abortMsgSignal).toBeDefined();
    });
    port3.emitMessage({ type: 'abort', requestId: 's3' });
    expect(abortMsgSignal?.aborted).toBe(true);
  });

  it('wires all background listeners via setupBackground', () => {
    const { chromeMock } = createChromeMock();
    setupBackground();

    expect(chromeMock.runtime.onInstalled.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMock.runtime.onStartup.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMock.contextMenus.onClicked.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMock.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMock.runtime.onConnect.addListener).toHaveBeenCalledTimes(1);
  });

  it('stores and retrieves session cache entries in memory and survives worker restarts via chrome.storage.session', async () => {
    const { chromeMock } = createChromeMock();

    const missResponse = await new Promise((resolve) => {
      const keepOpen = handleRuntimeMessage(
        { type: 'SESSION_CACHE_GET', key: 'missing-key' },
        {},
        resolve,
      );
      expect(keepOpen).toBe(true);
    });
    expect(missResponse).toEqual({ ok: true, entry: null });

    const setResponse = await new Promise((resolve) => {
      const keepOpen = handleRuntimeMessage(
        {
          type: 'SESSION_CACHE_SET',
          key: 'k-cross-tab',
          entry: {
            detectedSourceLanguage: 'en',
            translations: { zh: '你好', ja: 'こんにちは' },
          },
        },
        {},
        resolve,
      );
      expect(keepOpen).toBe(true);
    });
    expect(setResponse).toEqual({ ok: true });
    expect(chromeMock.storage.session.set).toHaveBeenCalled();

    // Simulate MV3 service worker idle restart: clear in-memory cache while preserving session storage
    resetBackgroundSessionCache();

    const hydratedHit = await new Promise((resolve) => {
      handleRuntimeMessage({ type: 'SESSION_CACHE_GET', key: 'k-cross-tab' }, {}, resolve);
    });
    expect(hydratedHit).toEqual({
      ok: true,
      entry: {
        detectedSourceLanguage: 'en',
        translations: { zh: '你好', ja: 'こんにちは' },
        alignmentResult: null,
        grammarExplanations: {},
      },
    });
  });

  it('routes TTS_PORT speak/stop to the offscreen document and relays status updates', async () => {
    resetTtsBackgroundState();
    const { chromeMock } = createChromeMock();
    const createDocument = vi.fn().mockResolvedValue(undefined);
    const getContexts = vi.fn().mockResolvedValue([]);
    const sendMessage = vi.fn().mockResolvedValue({ ok: true });
    const getURL = vi.fn((p: string) => `chrome-extension://test-id/${p}`);

    Object.assign(chromeMock, {
      offscreen: { createDocument },
      runtime: {
        ...chromeMock.runtime,
        getContexts,
        sendMessage,
        getURL,
      },
    });

    const port = createPortMock(TTS_PORT);
    handleTtsPort(port);

    port.emitMessage({
      type: 'speak',
      requestId: 'tts-1',
      text: 'Hello Supertonic 3',
      language: 'en',
      speed: 1.0,
      voice: 'F1',
    });

    await vi.waitFor(() => {
      expect(createDocument).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'OFFSCREEN_TTS_SPEAK',
        target: 'offscreen',
        requestId: 'tts-1',
        text: 'Hello Supertonic 3',
        language: 'en',
        speed: 1.0,
        voice: 'F1',
      });
    });

    // Relay status update from offscreen back to the content-script port
    handleRuntimeMessage(
      {
        type: 'OFFSCREEN_TTS_STATUS',
        target: 'background',
        requestId: 'tts-1',
        status: 'playing',
      },
      {},
      vi.fn(),
    );

    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'status',
      requestId: 'tts-1',
      status: 'playing',
    });

    // Port disconnect stops offscreen playback cleanly
    port.emitDisconnect();
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'OFFSCREEN_TTS_STOP',
      target: 'offscreen',
      requestId: 'tts-1',
    });

    resetTtsBackgroundState();
  });

  it('routes Chinese (zh) TTS_PORT speak/stop to chrome.tts, relays lifecycle events, and coordinates with offscreen', async () => {
    resetTtsBackgroundState();
    const { chromeMock } = createChromeMock();
    const createDocument = vi.fn().mockResolvedValue(undefined);
    const getContexts = vi.fn().mockResolvedValue([]);
    const sendMessage = vi.fn().mockResolvedValue({ ok: true });
    const getURL = vi.fn((p: string) => `chrome-extension://test-id/${p}`);

    let capturedOptions: chrome.tts.TtsOptions | undefined;
    const ttsSpeak = vi.fn(async (_text: string, options?: chrome.tts.TtsOptions) => {
      capturedOptions = options;
    });
    const ttsStop = vi.fn();
    const ttsGetVoices = vi.fn(async (): Promise<chrome.tts.TtsVoice[]> => [
      { voiceName: 'Samantha', lang: 'en-US' },
      { voiceName: 'Tingting', lang: 'zh-CN' },
    ]);

    Object.assign(chromeMock, {
      offscreen: { createDocument },
      tts: {
        speak: ttsSpeak,
        stop: ttsStop,
        getVoices: ttsGetVoices,
      },
      runtime: {
        ...chromeMock.runtime,
        getContexts,
        sendMessage,
        getURL,
      },
    });

    const port = createPortMock(TTS_PORT);
    handleTtsPort(port);

    port.emitMessage({
      type: 'speak',
      requestId: 'zh-1',
      text: '你好世界',
      language: 'zh',
      speed: 1.25,
    });

    await vi.waitFor(() => {
      expect(ttsSpeak).toHaveBeenCalledTimes(1);
    });

    // Must not open offscreen document for chrome.tts fallback
    expect(createDocument).not.toHaveBeenCalled();
    expect(ttsSpeak).toHaveBeenCalledWith(
      '你好世界',
      expect.objectContaining({
        lang: 'zh-CN',
        voiceName: 'Tingting',
        rate: 1.25,
        enqueue: false,
      }),
    );

    // Relay chrome.tts start and end events
    capturedOptions?.onEvent?.({ type: 'start' });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'status',
      requestId: 'zh-1',
      status: 'playing',
    });

    capturedOptions?.onEvent?.({ type: 'end' });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'status',
      requestId: 'zh-1',
      status: 'idle',
    });

    // Start another zh utterance, then stop via stop message -> calls chrome.tts.stop()
    port.emitMessage({
      type: 'speak',
      requestId: 'zh-2',
      text: '再见',
      language: 'zh',
      speed: 1.0,
    });
    await vi.waitFor(() => {
      expect(ttsSpeak).toHaveBeenCalledTimes(2);
    });

    port.emitMessage({ type: 'stop', requestId: 'zh-2' });
    expect(ttsStop).toHaveBeenCalledTimes(1);

    // Start zh-3, then switch to Supertonic (en) -> stops chrome.tts and sends idle to zh-3
    port.emitMessage({
      type: 'speak',
      requestId: 'zh-3',
      text: '切换',
      language: 'zh',
      speed: 1.0,
    });
    await vi.waitFor(() => {
      expect(ttsSpeak).toHaveBeenCalledTimes(3);
    });

    port.emitMessage({
      type: 'speak',
      requestId: 'en-1',
      text: 'Switch to Supertonic',
      language: 'en',
      speed: 1.0,
      voice: 'F1',
    });
    expect(ttsStop).toHaveBeenCalledTimes(2);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'status',
      requestId: 'zh-3',
      status: 'idle',
    });

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'OFFSCREEN_TTS_SPEAK',
          requestId: 'en-1',
        }),
      );
    });

    // Switch back from Supertonic (en-1) to chrome.tts (zh-4) -> stops offscreen
    port.emitMessage({
      type: 'speak',
      requestId: 'zh-4',
      text: '回来',
      language: 'zh',
      speed: 1.0,
    });
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'OFFSCREEN_TTS_STOP',
      target: 'offscreen',
      requestId: 'en-1',
    });
    await vi.waitFor(() => {
      expect(ttsSpeak).toHaveBeenCalledTimes(4);
    });

    // Relay chrome.tts error event
    capturedOptions?.onEvent?.({ type: 'error', errorMessage: 'No voice available' });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'status',
      requestId: 'zh-4',
      status: 'error',
      error: 'No voice available',
    });

    resetTtsBackgroundState();
  });

  it('reports error cleanly when chrome.tts API is unavailable for Chinese', async () => {
    resetTtsBackgroundState();
    createChromeMock();

    const port = createPortMock(TTS_PORT);
    handleTtsPort(port);

    port.emitMessage({
      type: 'speak',
      requestId: 'zh-unavailable',
      text: '你好',
      language: 'zh',
      speed: 1.0,
    });

    await vi.waitFor(() => {
      expect(port.postMessage).toHaveBeenCalledWith({
        type: 'status',
        requestId: 'zh-unavailable',
        status: 'error',
        error: 'Chrome TTS API is unavailable.',
      });
    });

    resetTtsBackgroundState();
  });

  it('prefers natural female Mandarin voices over male/novelty zh-CN voices in chrome.tts', () => {
    const eddy: chrome.tts.TtsVoice = {
      voiceName: 'Eddy (Chinese (China mainland))',
      lang: 'zh-CN',
    };
    const grandpa: chrome.tts.TtsVoice = {
      voiceName: 'Grandpa (Chinese (China mainland))',
      lang: 'zh-CN',
    };
    const tingting: chrome.tts.TtsVoice = { voiceName: 'Tingting', lang: 'zh-CN' };
    const kangkang: chrome.tts.TtsVoice = { voiceName: 'Microsoft Kangkang', lang: 'zh-CN' };
    const googleZh: chrome.tts.TtsVoice = {
      voiceName: 'Google 普通话（中国大陆）',
      lang: 'zh-CN',
    };

    expect(pickChineseChromeTtsVoice([eddy, grandpa, tingting])).toBe(tingting);
    expect(pickChineseChromeTtsVoice([kangkang, googleZh])).toBe(googleZh);
  });
});

describe('background Google Translate handlers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function sendBackgroundMessage(message: unknown): Promise<unknown> {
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
  }

  it('handles GOOGLE_TRANSLATE via free endpoint when no API key is stored', async () => {
    createChromeMock({}, {});
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain('https://translate.googleapis.com/translate_a/single');
      expect(url).toContain('client=gtx');
      expect(url).toContain('dt=t');
      expect(url).toContain('sl=en');
      expect(url).toContain('tl=zh-CN');
      return new Response(JSON.stringify([[['你好', 'Hello'], ['世界', ' world']], null, 'en']), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await sendBackgroundMessage({
      type: 'GOOGLE_TRANSLATE',
      text: 'Hello world',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });

    expect(response).toEqual({
      ok: true,
      text: '你好世界',
      detectedSourceLanguage: 'en',
      variant: 'free',
    });
  });

  it('handles GOOGLE_TRANSLATE via Cloud API v2 with format=text when API key is stored', async () => {
    createChromeMock({}, { [GOOGLE_API_KEY_STORAGE_KEY]: 'cloud-secret-key' });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain('https://translation.googleapis.com/language/translate/v2');
      expect(url).toContain('key=cloud-secret-key');
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      expect(body).toEqual({
        q: "It's fine",
        target: 'zh-CN',
        format: 'text',
        source: 'en',
      });
      return new Response(
        JSON.stringify({
          data: {
            translations: [{ translatedText: '没关系', detectedSourceLanguage: 'en' }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await sendBackgroundMessage({
      type: 'GOOGLE_TRANSLATE',
      text: "It's fine",
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });

    expect(response).toEqual({
      ok: true,
      text: '没关系',
      detectedSourceLanguage: 'en',
      variant: 'cloud-v2',
    });
  });

  it('handles GOOGLE_DETECT via Cloud API v2 /detect when API key is stored', async () => {
    createChromeMock({}, { [GOOGLE_API_KEY_STORAGE_KEY]: 'cloud-key' });
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain('https://translation.googleapis.com/language/translate/v2/detect');
      return new Response(
        JSON.stringify({
          data: {
            detections: [[{ language: 'zh-Hans', confidence: 0.99 }]],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await sendBackgroundMessage({
      type: 'GOOGLE_DETECT',
      text: '你好世界',
    });

    expect(response).toEqual({
      ok: true,
      language: 'zh',
      confidence: 0.99,
      variant: 'cloud-v2',
    });
  });

  it('handles GOOGLE_TEST_CONNECTION for free and Cloud API v2 override keys', async () => {
    createChromeMock({}, { [GOOGLE_API_KEY_STORAGE_KEY]: 'stored-key' });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('translate_a/single')) {
        return new Response(JSON.stringify([[['Hola', 'Hello']], null, 'en']), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'API key not valid.',
            errors: [{ reason: 'keyInvalid' }],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const storedTest = (await sendBackgroundMessage({
      type: 'GOOGLE_TEST_CONNECTION',
    })) as { ok: boolean; reachable: boolean; variant: string; error?: string };
    expect(storedTest.ok).toBe(false);
    expect(storedTest.reachable).toBe(true);
    expect(storedTest.variant).toBe('cloud-v2');
    expect(storedTest.error).toMatch(/invalid google cloud api key/i);

    const freeOverride = await sendBackgroundMessage({
      type: 'GOOGLE_TEST_CONNECTION',
      apiKey: '',
    });
    expect(freeOverride).toEqual({
      ok: true,
      reachable: true,
      variant: 'free',
    });
  });
});
