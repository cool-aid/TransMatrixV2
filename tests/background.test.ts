import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleContextMenuClick,
  handleInstalled,
  handleRuntimeMessage,
  handleStreamPort,
  handleTtsPort,
  resetBackgroundSessionCache,
  resetTtsBackgroundState,
  setupBackground,
} from '@/entrypoints/background';
import { CONTEXT_MENU_ID, DEFAULT_SETTINGS } from '@/lib/constants';
import { LOCAL_STREAM_PORT, TTS_PORT } from '@/lib/messaging/protocol';

function createChromeMock(initialSyncStorage: Record<string, unknown> = {}) {
  const syncStore: Record<string, unknown> = { ...initialSyncStorage };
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
});
