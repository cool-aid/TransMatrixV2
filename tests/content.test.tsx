import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { render as preactRender } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranslationOrchestrator } from '@/lib/pipeline';
import type { TtsClient, TtsSpeakRequest, TtsState } from '@/lib/tts';
import type {
  AlignmentResult,
  GrammarExplanation,
  LanguageCode,
  Settings,
  TranslationSessionState,
} from '@/lib/types';
import { App } from '../entrypoints/content/App';
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  VIEWPORT_MARGIN,
  clampPosition,
} from '../entrypoints/content/positioning';

type StorageChangedListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

type RuntimeMessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
) => void;

interface MockChromeOptions {
  initialSync?: Record<string, unknown>;
}

function setupChromeAndBrowserMocks({ initialSync = {} }: MockChromeOptions = {}) {
  const syncStore: Record<string, unknown> = { ...initialSync };
  const storageListeners = new Set<StorageChangedListener>();
  const runtimeMessageListeners = new Set<RuntimeMessageListener>();

  const get = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
    if (keys === null || keys === undefined) {
      return { ...syncStore };
    }
    if (typeof keys === 'string') {
      return keys in syncStore ? { [keys]: syncStore[keys] } : {};
    }
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (k in syncStore) out[k] = syncStore[k];
      }
      return out;
    }
    return { ...keys, ...syncStore };
  });

  const set = vi.fn(async (items: Record<string, unknown>) => {
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [key, newValue] of Object.entries(items)) {
      const oldValue = syncStore[key];
      syncStore[key] = newValue;
      changes[key] = { oldValue, newValue };
    }
    for (const listener of storageListeners) {
      listener(changes, 'sync');
    }
  });

  const addStorageListener = vi.fn((fn: StorageChangedListener) => {
    storageListeners.add(fn);
  });
  const removeStorageListener = vi.fn((fn: StorageChangedListener) => {
    storageListeners.delete(fn);
  });

  const addMessageListener = vi.fn((fn: RuntimeMessageListener) => {
    runtimeMessageListeners.add(fn);
  });
  const removeMessageListener = vi.fn((fn: RuntimeMessageListener) => {
    runtimeMessageListeners.delete(fn);
  });

  const getURL = vi.fn((path: string) => `chrome-extension://test-ext-id/${path}`);
  const writeText = vi.fn(async () => undefined);

  vi.stubGlobal('chrome', {
    storage: {
      sync: { get, set },
      onChanged: {
        addListener: addStorageListener,
        removeListener: removeStorageListener,
      },
    },
    runtime: {
      getURL,
      onMessage: {
        addListener: addMessageListener,
        removeListener: removeMessageListener,
      },
    },
    i18n: {
      getUILanguage: vi.fn(() => 'en-US'),
    },
  });

  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });

  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: 1024,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: 768,
  });

  const emitRuntimeMessage = (message: unknown) => {
    for (const listener of runtimeMessageListeners) {
      listener(message, {} as chrome.runtime.MessageSender, vi.fn());
    }
  };

  const updateStorageExternally = async (items: Record<string, unknown>) => {
    await set(items);
  };

  return {
    syncStore,
    emitRuntimeMessage,
    updateStorageExternally,
    spies: {
      get,
      set,
      getURL,
      writeText,
    },
  };
}

interface MockOrchestratorController {
  orchestrator: TranslationOrchestrator;
  emitState: (state: TranslationSessionState) => void;
  getLastOnStateChange: () => ((state: TranslationSessionState) => void) | null;
  getLastGrammarOnStateChange: () => ((state: TranslationSessionState) => void) | null;
  translateSpy: ReturnType<typeof vi.fn>;
  explainGrammarSpy: ReturnType<typeof vi.fn>;
  cancelSpy: ReturnType<typeof vi.fn>;
  disposeSpy: ReturnType<typeof vi.fn>;
}

function createMockOrchestrator(
  initialAutoState?: (text: string, settings: Settings) => TranslationSessionState,
): MockOrchestratorController {
  let lastOnStateChange: ((state: TranslationSessionState) => void) | null = null;
  let lastGrammarOnStateChange: ((state: TranslationSessionState) => void) | null = null;
  let currentState: TranslationSessionState | null = null;

  const translateSpy = vi.fn(
    async (
      rawText: string,
      settings: Settings,
      onStateChange: (state: TranslationSessionState) => void,
    ) => {
      lastOnStateChange = onStateChange;
      if (initialAutoState) {
        currentState = initialAutoState(rawText, settings);
        onStateChange(currentState);
        return currentState;
      }
      currentState = buildSessionState({
        sourceText: rawText,
        activeEngine: settings.engineMode,
        modelName: settings.engineMode === 'local' ? 'qwen3.5-4b' : undefined,
        rows: settings.targetLanguages.map((lang) => ({
          targetLanguage: lang,
          status: 'done',
          text: `[${lang}] ${rawText}`,
        })),
      });
      onStateChange(currentState);
      return currentState;
    },
  );

  const explainGrammarSpy = vi.fn(
    async (
      _settings: Settings,
      onStateChange: (state: TranslationSessionState) => void,
    ) => {
      lastGrammarOnStateChange = onStateChange;
    },
  );

  const cancelSpy = vi.fn(() => {
    // No-op mock
  });
  const disposeSpy = vi.fn(() => {
    // No-op mock
  });

  const orchestrator = {
    translate: translateSpy,
    explainGrammar: explainGrammarSpy,
    cancel: cancelSpy,
    dispose: disposeSpy,
    getState: vi.fn(() => currentState),
  } as unknown as TranslationOrchestrator;

  return {
    orchestrator,
    emitState: (state: TranslationSessionState) => {
      currentState = state;
      lastOnStateChange?.(state);
    },
    getLastOnStateChange: () => lastOnStateChange,
    getLastGrammarOnStateChange: () => lastGrammarOnStateChange,
    translateSpy,
    explainGrammarSpy,
    cancelSpy,
    disposeSpy,
  };
}

function buildSessionState(
  overrides: Partial<TranslationSessionState> = {},
): TranslationSessionState {
  return {
    sessionId: 'session-1',
    sourceText: 'Good morning',
    wasTruncated: false,
    originalLength: 12,
    detectedSourceLanguage: 'en',
    activeEngine: 'chrome',
    notices: [],
    sourceGrammar: { status: 'idle' },
    rows: [
      {
        targetLanguage: 'zh',
        status: 'done',
        text: '早上好',
      },
      {
        targetLanguage: 'ja',
        status: 'done',
        text: 'おはようございます',
      },
    ],
    alignmentStatus: 'done',
    alignment: null,
    reasonerAvailable: true,
    fromCache: false,
    ...overrides,
  };
}

function mockPageSelection(
  text: string,
  rect: { top: number; left: number; right: number; bottom: number; width: number; height: number },
  anchorNode: Node = document.body,
) {
  const domRect = {
    ...rect,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  } as DOMRect;

  const range = {
    commonAncestorContainer: anchorNode,
    getBoundingClientRect: () => domRect,
    getClientRects: () => [domRect] as unknown as DOMRectList,
  } as unknown as Range;

  const selection = {
    isCollapsed: text.length === 0,
    rangeCount: text.length > 0 ? 1 : 0,
    anchorNode,
    focusNode: anchorNode,
    toString: () => text,
    getRangeAt: () => range,
  } as unknown as Selection;

  vi.spyOn(window, 'getSelection').mockReturnValue(selection);
  return selection;
}

function mountInShadowRoot(ui: preact.VNode, hostTag = 'transmatrix-ui') {
  const shadowHost = document.createElement(hostTag);
  document.body.appendChild(shadowHost);
  const shadow = shadowHost.attachShadow({ mode: 'open' });
  const container = document.createElement('div');
  shadow.appendChild(container);

  const rendered = render(ui, { container });

  return {
    shadowHost,
    shadow,
    container,
    unmount: () => {
      rendered.unmount();
      preactRender(null, container);
      shadowHost.remove();
    },
  };
}

describe('TransMatrix content UI', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('shows floating trigger near selection and opens translation window on click', async () => {
    const { spies } = setupChromeAndBrowserMocks({
      initialSync: {
        sourceLanguage: 'en',
        targetLanguages: ['zh', 'ja'],
      },
    });
    const mock = createMockOrchestrator();

    const paragraph = document.createElement('p');
    paragraph.textContent = 'Good morning';
    document.body.appendChild(paragraph);
    mockPageSelection('Good morning', {
      top: 100,
      left: 120,
      right: 220,
      bottom: 120,
      width: 100,
      height: 20,
    }, paragraph.firstChild!);

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      fireEvent.mouseUp(paragraph, { clientX: 220, clientY: 120 });
    });

    const trigger = await screen.findByRole('button', { name: /Translate with TransMatrix/i });
    const icon = trigger.querySelector('img') as HTMLImageElement;
    expect(icon).toBeTruthy();
    expect(icon.getAttribute('src')).toBe('chrome-extension://test-ext-id/icon/48.png');
    expect(spies.getURL).toHaveBeenCalledWith('icon/48.png');

    await act(async () => {
      fireEvent.click(trigger);
    });

    await waitFor(() => {
      expect(mock.translateSpy).toHaveBeenCalledTimes(1);
    });
    expect(mock.translateSpy.mock.calls[0]?.[0]).toBe('Good morning');
    expect(screen.getByRole('dialog', { name: /TransMatrix translation/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Translate with TransMatrix/i })).toBeNull();
    expect(screen.getByText('[zh] Good morning')).toBeTruthy();
    expect(screen.getByText('[ja] Good morning')).toBeTruthy();
  });

  it('ignores selections made inside the Shadow DOM host', async () => {
    setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator();

    const mounted = mountInShadowRoot(<App orchestrator={mock.orchestrator} />);
    cleanups.push(mounted.unmount);

    const internalNode = document.createElement('span');
    internalNode.textContent = 'Internal text';
    mounted.container.appendChild(internalNode);

    mockPageSelection(
      'Internal text',
      { top: 50, left: 50, right: 150, bottom: 70, width: 100, height: 20 },
      internalNode.firstChild!,
    );

    await act(async () => {
      fireEvent.mouseUp(document, { clientX: 150, clientY: 70 });
    });

    expect(mounted.shadow.querySelector('.tm-trigger')).toBeNull();
  });

  it('opens translation window directly on TRANSLATE_SELECTION runtime message', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: {
        sourceLanguage: 'en',
        targetLanguages: ['fr'],
      },
    });
    const mock = createMockOrchestrator();

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Context menu phrase' });
    });

    await waitFor(() => {
      expect(mock.translateSpy).toHaveBeenCalledTimes(1);
    });
    expect(mock.translateSpy.mock.calls[0]?.[0]).toBe('Context menu phrase');
    expect(screen.getByRole('dialog', { name: /TransMatrix translation/i })).toBeTruthy();
    expect(screen.getByText('[fr] Context menu phrase')).toBeTruthy();
  });

  it('renders thinking indicator, download progress, parallel streaming, and isolated per-row errors', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: {
        sourceLanguage: 'auto',
        targetLanguages: ['zh', 'ja', 'ko'],
        engineMode: 'local',
      },
    });

    let capturedOnState: ((s: TranslationSessionState) => void) | null = null;
    const mock = createMockOrchestrator((rawText) => {
      return buildSessionState({
        sourceText: rawText,
        detectedSourceLanguage: null,
        activeEngine: 'local',
        modelName: 'qwen3.5-4b',
        downloadProgress: {
          kind: 'translator',
          languagePair: { source: 'en', target: 'zh' },
          loaded: 45,
          total: 100,
          ratio: 0.45,
        },
        rows: [
          { targetLanguage: 'zh', status: 'thinking', text: '' },
          { targetLanguage: 'ja', status: 'streaming', text: 'おは' },
          {
            targetLanguage: 'ko',
            status: 'error',
            text: '',
            error: 'Language pack unavailable',
          },
        ],
      });
    });

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Good morning' });
    });

    await waitFor(() => {
      expect(screen.getByText('Thinking…')).toBeTruthy();
    });

    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('45');
    expect(screen.getByText('45%')).toBeTruthy();
    expect(screen.getByText('おは')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Language pack unavailable');

    capturedOnState = mock.getLastOnStateChange();
    expect(capturedOnState).toBeTruthy();

    await act(async () => {
      capturedOnState?.(
        buildSessionState({
          sourceText: 'Good morning',
          detectedSourceLanguage: 'en',
          activeEngine: 'local',
          modelName: 'qwen3.5-4b',
          rows: [
            { targetLanguage: 'zh', status: 'done', text: '早上好' },
            {
              targetLanguage: 'ja',
              status: 'done',
              text: 'おはようございます',
            },
            {
              targetLanguage: 'ko',
              status: 'error',
              text: '',
              error: 'Language pack unavailable',
            },
          ],
        }),
      );
    });

    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('早上好')).toBeTruthy();
    expect(screen.getByText('おはようございます')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Language pack unavailable');
  });

  it('copies target row text to clipboard and displays Copied feedback', async () => {
    const { emitRuntimeMessage, spies } = setupChromeAndBrowserMocks({
      initialSync: { targetLanguages: ['zh', 'ja'] },
    });
    const mock = createMockOrchestrator();

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Hello' });
    });

    const copyZhBtn = await screen.findByRole('button', { name: /Copy Chinese translation/i });
    await act(async () => {
      fireEvent.click(copyZhBtn);
    });

    expect(spies.writeText).toHaveBeenCalledWith('[zh] Hello');
    expect(copyZhBtn.textContent).toBe('Copied');
  });

  it('closes via close button, Escape key, and outside click while preserving open state on Shadow DOM clicks', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator();

    const mounted = mountInShadowRoot(<App orchestrator={mock.orchestrator} />);
    cleanups.push(mounted.unmount);

    const openWindow = async () => {
      await act(async () => {
        emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Test close' });
      });
      await waitFor(() => {
        expect(mounted.shadow.querySelector('.tm-window')).toBeTruthy();
      });
    };

    // 1. Close via × button
    await openWindow();
    const closeBtn = mounted.shadow.querySelector('.tm-close-btn') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(closeBtn);
    });
    expect(mounted.shadow.querySelector('.tm-window')).toBeNull();
    expect(mock.cancelSpy).toHaveBeenCalledTimes(1);

    // 2. Close via Escape key
    await openWindow();
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(mounted.shadow.querySelector('.tm-window')).toBeNull();
    expect(mock.cancelSpy).toHaveBeenCalledTimes(2);

    // 3. Clicking inside Shadow DOM keeps window open; clicking outside closes it
    await openWindow();
    const rowInsideShadow = mounted.shadow.querySelector('.tm-source-row') as HTMLElement;
    await act(async () => {
      fireEvent.mouseDown(rowInsideShadow);
      fireEvent.click(rowInsideShadow);
    });
    expect(mounted.shadow.querySelector('.tm-window')).toBeTruthy();

    await act(async () => {
      fireEvent.mouseDown(document.body);
    });
    expect(mounted.shadow.querySelector('.tm-window')).toBeNull();
    expect(mock.cancelSpy).toHaveBeenCalledTimes(3);
  });

  it('supports dragging by header and clamps position strictly inside viewport bounds', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator();

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Drag me' });
    });

    const dialog = await screen.findByRole('dialog', { name: /TransMatrix translation/i });
    const header = screen.getByTestId('tm-window-header');

    // Drag to valid position
    await act(async () => {
      fireEvent.mouseDown(header, { button: 0, clientX: 300, clientY: 60 });
      fireEvent.mouseMove(document, { clientX: 400, clientY: 160 });
      fireEvent.mouseUp(document);
    });

    const leftAfterMove = parseInt(dialog.style.left, 10);
    const topAfterMove = parseInt(dialog.style.top, 10);
    expect(leftAfterMove).toBeGreaterThanOrEqual(VIEWPORT_MARGIN);
    expect(topAfterMove).toBeGreaterThanOrEqual(VIEWPORT_MARGIN);
    expect(leftAfterMove).toBeLessThanOrEqual(1024 - DEFAULT_WINDOW_WIDTH - VIEWPORT_MARGIN);
    expect(topAfterMove).toBeLessThanOrEqual(768 - DEFAULT_WINDOW_HEIGHT - VIEWPORT_MARGIN);

    // Drag far out of bounds (bottom-right overflow)
    await act(async () => {
      fireEvent.mouseDown(header, { button: 0, clientX: 400, clientY: 160 });
      fireEvent.mouseMove(document, { clientX: 4000, clientY: 4000 });
      fireEvent.mouseUp(document);
    });

    expect(dialog.style.left).toBe(`${1024 - DEFAULT_WINDOW_WIDTH - VIEWPORT_MARGIN}px`);
    expect(dialog.style.top).toBe(`${768 - DEFAULT_WINDOW_HEIGHT - VIEWPORT_MARGIN}px`);

    // Drag far negative (top-left overflow)
    await act(async () => {
      fireEvent.mouseDown(header, { button: 0, clientX: 400, clientY: 160 });
      fireEvent.mouseMove(document, { clientX: -2000, clientY: -2000 });
      fireEvent.mouseUp(document);
    });

    expect(dialog.style.left).toBe(`${VIEWPORT_MARGIN}px`);
    expect(dialog.style.top).toBe(`${VIEWPORT_MARGIN}px`);

    // Re-drag to bottom-right and shrink viewport to verify resize re-clamping
    await act(async () => {
      fireEvent.mouseDown(header, { button: 0, clientX: 12, clientY: 12 });
      fireEvent.mouseMove(document, { clientX: 500, clientY: 400 });
      fireEvent.mouseUp(document);
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 600 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(parseInt(dialog.style.left, 10)).toBeLessThanOrEqual(600 - DEFAULT_WINDOW_WIDTH - VIEWPORT_MARGIN);
    expect(parseInt(dialog.style.top, 10)).toBeLessThanOrEqual(500 - DEFAULT_WINDOW_HEIGHT - VIEWPORT_MARGIN);

    // Verify pure clamping helper directly as well
    expect(clampPosition(900, 700, 440, 320, { width: 1024, height: 768 }, 12)).toEqual({
      x: 572,
      y: 436,
    });
  });

  it('cleans up drag on pointercancel and blur without breaking outside-click dismissal or double-firing', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator();

    render(<App orchestrator={mock.orchestrator} />);

    // 1. Pointer drag interrupted by pointercancel: stops moving and preserves outside click dismissal
    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Cancel drag test' });
    });
    const dialog1 = await screen.findByRole('dialog', { name: /TransMatrix translation/i });
    const header1 = screen.getByTestId('tm-window-header');

    await act(async () => {
      fireEvent.pointerDown(header1, { button: 0, clientX: 200, clientY: 100 });
      // Paired mousedown on pointer devices must not double-start a mouse drag
      fireEvent.mouseDown(header1, { button: 0, clientX: 200, clientY: 100 });
      fireEvent.pointerMove(document, { clientX: 260, clientY: 140 });
      fireEvent.pointerCancel(document);
    });

    const leftAfterCancel = dialog1.style.left;
    const topAfterCancel = dialog1.style.top;

    // Subsequent pointer/mouse moves must not move the window after pointercancel
    await act(async () => {
      fireEvent.pointerMove(document, { clientX: 500, clientY: 500 });
      fireEvent.mouseMove(document, { clientX: 500, clientY: 500 });
    });
    expect(dialog1.style.left).toBe(leftAfterCancel);
    expect(dialog1.style.top).toBe(topAfterCancel);

    // Outside click immediately works after pointercancel
    await act(async () => {
      fireEvent.click(document.body);
    });
    expect(screen.queryByRole('dialog', { name: /TransMatrix translation/i })).toBeNull();

    // 2. Drag interrupted by window blur: cleans up listeners and preserves outside click dismissal
    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Blur drag test' });
    });
    const dialog2 = await screen.findByRole('dialog', { name: /TransMatrix translation/i });
    const header2 = screen.getByTestId('tm-window-header');

    await act(async () => {
      fireEvent.pointerDown(header2, { button: 0, clientX: 150, clientY: 80 });
      fireEvent.pointerMove(document, { clientX: 210, clientY: 120 });
      window.dispatchEvent(new Event('blur'));
    });

    const leftAfterBlur = dialog2.style.left;
    await act(async () => {
      fireEvent.pointerMove(document, { clientX: 400, clientY: 400 });
    });
    expect(dialog2.style.left).toBe(leftAfterBlur);

    await act(async () => {
      fireEvent.click(document.body);
    });
    expect(screen.queryByRole('dialog', { name: /TransMatrix translation/i })).toBeNull();
  });

  it('switches engine mode via the inline 3-engine dropdown and renders truncation & fallback notices', async () => {
    const { emitRuntimeMessage, syncStore } = setupChromeAndBrowserMocks({
      initialSync: {
        engineMode: 'chrome',
        targetLanguages: ['zh'],
      },
    });

    const mock = createMockOrchestrator((rawText, settings) => {
      if (settings.engineMode === 'local') {
        return buildSessionState({
          sourceText: rawText,
          activeEngine: 'local',
          modelName: 'qwen3.5-4b',
          notices: [
            'Selection exceeded 2000 characters (2400 chars) and was truncated.',
          ],
          rows: [
            { targetLanguage: 'zh', status: 'done', text: '本地翻译' },
          ],
        });
      }
      if (settings.engineMode === 'google') {
        return buildSessionState({
          sourceText: rawText,
          activeEngine: 'google',
          modelName: 'free',
          reasonerAvailable: false,
          alignmentStatus: 'unavailable',
          notices: [
            'Selection exceeded 2000 characters (2400 chars) and was truncated.',
          ],
          rows: [
            { targetLanguage: 'zh', status: 'done', text: 'Google翻译' },
          ],
        });
      }
      return buildSessionState({
        sourceText: rawText,
        activeEngine: 'chrome',
        notices: [
          'Selection exceeded 2000 characters (2400 chars) and was truncated.',
          'Local server at http://localhost:1234/v1 is unreachable. Falling back to Chrome Built-in AI.',
        ],
        rows: [
          { targetLanguage: 'zh', status: 'done', text: 'Chrome翻译' },
        ],
      });
    });

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'A'.repeat(2400) });
    });

    const badge = await screen.findByRole('button', { name: /Engine: Chrome Built-in/i });
    expect(badge.getAttribute('aria-haspopup')).toBe('menu');
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(badge.textContent).toContain('Chrome Built-in');
    expect(
      screen.getByText('Selection exceeded 2000 characters (2400 chars) and was truncated.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Local server at http://localhost:1234/v1 is unreachable. Falling back to Chrome Built-in AI.',
      ),
    ).toBeTruthy();

    // Open dropdown and verify all 3 options with Chrome active
    await act(async () => {
      fireEvent.click(badge);
    });
    expect(badge.getAttribute('aria-expanded')).toBe('true');

    const menu = screen.getByRole('menu', { name: /Select translation engine/i });
    const chromeOption = within(menu).getByRole('menuitemradio', { name: 'Chrome Built-in' });
    const localOption = within(menu).getByRole('menuitemradio', { name: 'Local Mode' });
    const googleOption = within(menu).getByRole('menuitemradio', { name: 'Google Translate' });

    expect(chromeOption.getAttribute('aria-checked')).toBe('true');
    expect(localOption.getAttribute('aria-checked')).toBe('false');
    expect(googleOption.getAttribute('aria-checked')).toBe('false');

    // Selecting already-active engine closes menu without re-translating
    await act(async () => {
      fireEvent.click(chromeOption);
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(mock.translateSpy).toHaveBeenCalledTimes(1);

    // Re-open and jump directly to Google Translate (skipping Local Mode)
    await act(async () => {
      fireEvent.click(badge);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Google Translate' }));
    });

    await waitFor(() => {
      expect(mock.translateSpy).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(syncStore.engineMode).toBe('google');
    expect(mock.translateSpy.mock.calls[1]?.[1].engineMode).toBe('google');
    const googleBadge = screen.getByRole('button', { name: /Engine: Google Translate/i });
    expect(googleBadge.textContent).toContain('Google Translate');
    expect(screen.getByText('Google翻译')).toBeTruthy();

    // Re-open and select Local Mode
    await act(async () => {
      fireEvent.click(googleBadge);
    });
    expect(
      screen.getByRole('menuitemradio', { name: 'Google Translate' }).getAttribute('aria-checked'),
    ).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Local Mode' }));
    });

    await waitFor(() => {
      expect(mock.translateSpy).toHaveBeenCalledTimes(3);
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(syncStore.engineMode).toBe('local');
    expect(mock.translateSpy.mock.calls[2]?.[1].engineMode).toBe('local');
    expect(screen.getByRole('button', { name: /Engine: Local · qwen3.5-4b/i }).textContent).toContain(
      'Local · qwen3.5-4b',
    );
    expect(screen.getByText('本地翻译')).toBeTruthy();
  });

  it('dismisses the engine dropdown on Escape and Shadow DOM outside click without closing the window, and displays Cloud v2 label', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: {
        engineMode: 'google',
        targetLanguages: ['zh'],
      },
    });

    const mock = createMockOrchestrator((rawText) =>
      buildSessionState({
        sourceText: rawText,
        activeEngine: 'google',
        modelName: 'cloud-v2',
        reasonerAvailable: false,
        alignmentStatus: 'unavailable',
        rows: [{ targetLanguage: 'zh', status: 'done', text: '云端翻译' }],
      }),
    );

    const mounted = mountInShadowRoot(<App orchestrator={mock.orchestrator} />);
    cleanups.push(mounted.unmount);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Hello cloud' });
    });

    await waitFor(() => {
      expect(mounted.shadow.querySelector('.tm-window')).toBeTruthy();
    });

    const badge = mounted.shadow.querySelector('.tm-engine-badge') as HTMLButtonElement;
    expect(badge.getAttribute('aria-label')).toBe('Engine: Google Translate · Cloud v2');
    expect(badge.textContent).toContain('Google Translate · Cloud v2');

    // 1. Escape closes only the dropdown, NOT the translation window
    await act(async () => {
      fireEvent.click(badge);
    });
    expect(mounted.shadow.querySelector('[role="menu"]')).toBeTruthy();

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(mounted.shadow.querySelector('[role="menu"]')).toBeNull();
    expect(mounted.shadow.querySelector('.tm-window')).toBeTruthy();

    // 2. Clicking outside the dropdown (inside Shadow DOM) closes only the dropdown
    await act(async () => {
      fireEvent.click(badge);
    });
    expect(mounted.shadow.querySelector('[role="menu"]')).toBeTruthy();

    const sourceRow = mounted.shadow.querySelector('.tm-source-row') as HTMLElement;
    await act(async () => {
      fireEvent.pointerDown(sourceRow);
      fireEvent.mouseDown(sourceRow);
      fireEvent.click(sourceRow);
    });
    expect(mounted.shadow.querySelector('[role="menu"]')).toBeNull();
    expect(mounted.shadow.querySelector('.tm-window')).toBeTruthy();

    // 3. Pressing Escape when dropdown is already closed closes the translation window
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(mounted.shadow.querySelector('.tm-window')).toBeNull();
  });

  it('does not start window dragging when interacting with the engine badge or dropdown items', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: {
        engineMode: 'chrome',
        targetLanguages: ['zh'],
      },
    });
    const mock = createMockOrchestrator();

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'No drag on menu' });
    });

    const dialog = await screen.findByRole('dialog', { name: /TransMatrix translation/i });
    const initialLeft = dialog.style.left;
    const initialTop = dialog.style.top;

    const badge = screen.getByRole('button', { name: /Engine: Chrome Built-in/i });
    await act(async () => {
      fireEvent.pointerDown(badge, { button: 0, clientX: 200, clientY: 60 });
      fireEvent.pointerMove(document, { clientX: 400, clientY: 200 });
      fireEvent.pointerUp(document);
    });
    expect(dialog.style.left).toBe(initialLeft);
    expect(dialog.style.top).toBe(initialTop);

    await act(async () => {
      fireEvent.click(badge);
    });
    const googleOption = screen.getByRole('menuitemradio', { name: 'Google Translate' });
    await act(async () => {
      fireEvent.pointerDown(googleOption, { button: 0, clientX: 200, clientY: 120 });
      fireEvent.pointerMove(document, { clientX: 450, clientY: 260 });
      fireEvent.pointerUp(document);
    });
    expect(dialog.style.left).toBe(initialLeft);
    expect(dialog.style.top).toBe(initialTop);
  });

  it('highlights matching cross-language spans across rows and quietly skips unverified null rows', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: { targetLanguages: ['zh', 'ja'] },
    });

    const sourceText = 'The red cat sleeps.';
    const zhText = '那只红猫在睡觉。';
    const jaText = '赤い猫が寝ています。';

    const alignment: AlignmentResult = {
      groups: [
        {
          groupId: 1,
          phrases: { source: 'red cat', zh: '红猫', ja: '赤い猫' },
        },
        {
          groupId: 2,
          phrases: { source: 'sleeps', zh: '在睡觉', ja: '寝ています' },
        },
      ],
      rows: {
        source: {
          rowKey: 'source',
          spans: [
            { groupId: 1, start: 4, end: 11, text: 'red cat' },
            { groupId: 2, start: 12, end: 18, text: 'sleeps' },
          ],
        },
        zh: {
          rowKey: 'zh',
          spans: [
            { groupId: 1, start: 2, end: 4, text: '红猫' },
            { groupId: 2, start: 4, end: 7, text: '在睡觉' },
          ],
        },
        // Simulate verification failure for Japanese row: must quietly render plain text!
        ja: null,
      },
    };

    const mock = createMockOrchestrator(() =>
      buildSessionState({
        sourceText,
        rows: [
          { targetLanguage: 'zh', status: 'done', text: zhText },
          { targetLanguage: 'ja', status: 'done', text: jaText },
        ],
        alignmentStatus: 'done',
        alignment,
      }),
    );

    const { container } = render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: sourceText });
    });

    const sourceRow = (await screen.findByLabelText('Original text')) as HTMLElement;
    const zhRow = screen.getByLabelText('Chinese translation') as HTMLElement;
    const jaRow = screen.getByLabelText('Japanese translation') as HTMLElement;

    // Verbatim character preservation including spaces & punctuation
    expect(sourceRow.querySelector('.tm-aligned-text')?.textContent).toBe(sourceText);
    expect(zhRow.querySelector('.tm-aligned-text')?.textContent).toBe(zhText);
    // Japanese unverified row renders plain text with zero aligned phrase spans
    expect(jaRow.querySelectorAll('.tm-aligned-phrase').length).toBe(0);
    expect(within(jaRow).getByText(jaText)).toBeTruthy();

    const zhPhrase = zhRow.querySelector('[data-group-id="1"]') as HTMLElement;
    const sourcePhrase = sourceRow.querySelector('[data-group-id="1"]') as HTMLElement;
    const sourceOther = sourceRow.querySelector('[data-group-id="2"]') as HTMLElement;
    expect(zhPhrase).toBeTruthy();
    expect(sourcePhrase).toBeTruthy();

    // Hovering alone must not trigger unnecessary phrase matching.
    await act(async () => {
      fireEvent.mouseEnter(zhPhrase);
    });
    expect(container.querySelectorAll('[data-highlighted="true"]').length).toBe(0);

    // Clicking / highlighting a phrase highlights matching phrases across all rows.
    await act(async () => {
      fireEvent.click(zhPhrase);
    });

    expect(zhPhrase.getAttribute('data-highlighted')).toBe('true');
    expect(sourcePhrase.getAttribute('data-highlighted')).toBe('true');
    expect(sourceOther.getAttribute('data-highlighted')).toBe('false');
    expect(container.querySelectorAll('[data-highlighted="true"]').length).toBe(2);

    // Clicking the highlighted phrase again clears the highlight.
    await act(async () => {
      fireEvent.click(zhPhrase);
    });

    expect(container.querySelectorAll('[data-highlighted="true"]').length).toBe(0);
  });

  it('gates grammar button on grammarEnabled && reasonerAvailable, explains grammar, and updates live via storage.onChanged', async () => {
    const { emitRuntimeMessage, updateStorageExternally } = setupChromeAndBrowserMocks({
      initialSync: {
        grammarEnabled: false,
        grammarLanguage: 'en',
        targetLanguages: ['ja'],
      },
    });

    const mock = createMockOrchestrator((rawText) =>
      buildSessionState({
        sourceText: rawText,
        reasonerAvailable: true,
        rows: [
          {
            targetLanguage: 'ja',
            status: 'done',
            text: '本を読んでいます。',
          },
        ],
      }),
    );

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'I am reading a book.' });
    });

    await waitFor(() => {
      expect(screen.getByText('本を読んでいます。')).toBeTruthy();
    });
    // Off by default
    expect(screen.queryByRole('button', { name: /Explain grammar/i })).toBeNull();

    // Live storage update enables grammar immediately on the Original row
    await act(async () => {
      await updateStorageExternally({ grammarEnabled: true });
    });

    const explainBtn = await screen.findByRole('button', {
      name: /Explain grammar for English/i,
    });
    // Must NOT render an Explain grammar button for the destination language
    expect(screen.queryByRole('button', { name: /Explain grammar for Japanese/i })).toBeNull();

    await act(async () => {
      fireEvent.click(explainBtn);
    });

    expect(mock.explainGrammarSpy).toHaveBeenCalledTimes(1);

    const grammarCallback = mock.getLastGrammarOnStateChange();
    expect(grammarCallback).toBeTruthy();

    await act(async () => {
      grammarCallback?.(
        buildSessionState({
          sourceText: 'I am reading a book.',
          reasonerAvailable: true,
          sourceGrammar: { status: 'thinking' },
          rows: [
            {
              targetLanguage: 'ja',
              status: 'done',
              text: '本を読んでいます。',
            },
          ],
        }),
      );
    });

    expect(screen.getByText('Thinking…')).toBeTruthy();

    const explanation: GrammarExplanation = {
      sourceLanguage: 'en',
      explanationLanguage: 'en',
      points: [
        {
          title: 'Present continuous (am + -ing)',
          explanation: 'Expresses an ongoing action in progress.',
          examples: [
            {
              sentence: 'I am watching a movie.',
              translation: 'I am watching a movie.',
            },
            {
              sentence: 'I am listening to music.',
              translation: 'I am listening to music.',
            },
          ],
        },
      ],
    };

    await act(async () => {
      grammarCallback?.(
        buildSessionState({
          sourceText: 'I am reading a book.',
          reasonerAvailable: true,
          sourceGrammar: { status: 'done', data: explanation },
          rows: [
            {
              targetLanguage: 'ja',
              status: 'done',
              text: '本を読んでいます。',
            },
          ],
        }),
      );
    });

    expect(screen.getByText('Present continuous (am + -ing)')).toBeTruthy();
    expect(screen.getByText('Expresses an ongoing action in progress.')).toBeTruthy();
    expect(screen.getAllByText('I am watching a movie.').length).toBeGreaterThanOrEqual(1);

    // Collapse & expand support
    const toggleBtn = screen.getByRole('button', { name: /Hide grammar/i });
    await act(async () => {
      fireEvent.click(toggleBtn);
    });
    expect(screen.queryByText('Present continuous (am + -ing)')).toBeNull();
    expect(screen.getByRole('button', { name: /Show grammar/i })).toBeTruthy();

    // If reasoner becomes unavailable, grammar controls stay hidden
    await act(async () => {
      grammarCallback?.(
        buildSessionState({
          sourceText: 'I am reading a book.',
          reasonerAvailable: false,
          sourceGrammar: { status: 'done', data: explanation },
          rows: [
            {
              targetLanguage: 'ja',
              status: 'done',
              text: '本を読んでいます。',
            },
          ],
        }),
      );
    });
    expect(screen.queryByRole('button', { name: /Show grammar|Hide grammar|Explain grammar/i })).toBeNull();
  });

  it('supports grammar retry on error and applies live target/grammarLanguage updates to subsequent requests', async () => {
    const { emitRuntimeMessage, updateStorageExternally } = setupChromeAndBrowserMocks({
      initialSync: {
        grammarEnabled: true,
        grammarLanguage: 'en',
        sourceLanguage: 'auto',
        targetLanguages: ['fr'],
      },
    });

    const mock = createMockOrchestrator((rawText, settings) =>
      buildSessionState({
        sourceText: rawText,
        detectedSourceLanguage: 'en',
        reasonerAvailable: true,
        rows: settings.targetLanguages.map((lang) => ({
          targetLanguage: lang,
          status: 'done',
          text: `[${lang}] ${rawText}`,
        })),
      }),
    );

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Bonjour' });
    });

    const explainBtn = await screen.findByRole('button', { name: /Explain grammar for English/i });
    await act(async () => {
      fireEvent.click(explainBtn);
    });

    const grammarCallback = mock.getLastGrammarOnStateChange();
    await act(async () => {
      grammarCallback?.(
        buildSessionState({
          sourceText: 'Bonjour',
          detectedSourceLanguage: 'en',
          reasonerAvailable: true,
          sourceGrammar: { status: 'error', error: 'Model timed out' },
          rows: [
            {
              targetLanguage: 'fr',
              status: 'done',
              text: '[fr] Bonjour',
            },
          ],
        }),
      );
    });

    expect(screen.getByText('Model timed out')).toBeTruthy();
    const retryBtn = screen.getByRole('button', { name: /Retry/i });

    await act(async () => {
      await updateStorageExternally({
        targetLanguages: ['es'],
        grammarLanguage: 'ja',
      });
    });

    await act(async () => {
      fireEvent.click(retryBtn);
    });
    expect(mock.explainGrammarSpy).toHaveBeenCalledTimes(2);
    expect(mock.explainGrammarSpy.mock.calls[1]?.[0].grammarLanguage).toBe('ja');

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Next phrase' });
    });
    await waitFor(() => {
      expect(mock.translateSpy).toHaveBeenCalledTimes(2);
    });
    expect(mock.translateSpy.mock.calls[1]?.[1].targetLanguages).toEqual(['es']);
  });

  it('hides floating trigger when selection clears on selectionchange', async () => {
    setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator();

    const paragraph = document.createElement('p');
    paragraph.textContent = 'Select me';
    document.body.appendChild(paragraph);
    mockPageSelection(
      'Select me',
      { top: 40, left: 40, right: 120, bottom: 60, width: 80, height: 20 },
      paragraph.firstChild!,
    );

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      fireEvent.keyUp(document, { key: 'ArrowRight' });
    });
    expect(screen.getByRole('button', { name: /Translate with TransMatrix/i })).toBeTruthy();

    mockPageSelection('', { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
    await act(async () => {
      fireEvent(document, new Event('selectionchange'));
    });
    expect(screen.queryByRole('button', { name: /Translate with TransMatrix/i })).toBeNull();
  });

  it('renders Thinking… in the source header when alignmentStatus is thinking', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: {
        sourceLanguage: 'en',
        targetLanguages: ['zh'],
        engineMode: 'local',
      },
    });

    const mock = createMockOrchestrator((rawText) =>
      buildSessionState({
        sourceText: rawText,
        activeEngine: 'local',
        modelName: 'qwen3.5-4b',
        alignmentStatus: 'thinking',
        rows: [
          {
            targetLanguage: 'zh',
            status: 'done',
            text: '早上好',
          },
        ],
      }),
    );

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Good morning' });
    });

    const sourceRow = (await screen.findByLabelText('Original text')) as HTMLElement;
    expect(within(sourceRow).getByText('Thinking…')).toBeTruthy();
    expect(within(sourceRow).queryByText('Linking phrases…')).toBeNull();
  });

  it('renders Download & retry button when needsUserActivation is true and retries on click', async () => {
    const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
      initialSync: {
        sourceLanguage: 'en',
        targetLanguages: ['zh'],
        engineMode: 'chrome',
      },
    });

    let callIndex = 0;
    const mock = createMockOrchestrator((rawText) => {
      callIndex += 1;
      if (callIndex === 1) {
        return buildSessionState({
          sourceText: rawText,
          activeEngine: 'chrome',
          needsUserActivation: true,
          notices: ['Chrome AI model download requires a user click. Click "Download & retry" to start the download.'],
          rows: [
            {
              targetLanguage: 'zh',
              status: 'error',
              text: '',
              error: 'Model download requires a click.',
            },
          ],
        });
      }
      return buildSessionState({
        sourceText: rawText,
        activeEngine: 'chrome',
        rows: [
          {
            targetLanguage: 'zh',
            status: 'done',
            text: '你好',
          },
        ],
      });
    });

    render(<App orchestrator={mock.orchestrator} />);

    await act(async () => {
      emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Hello' });
    });

    const retryBtn = await screen.findByRole('button', { name: /Download & retry/i });
    expect(retryBtn).toBeTruthy();

    await act(async () => {
      fireEvent.click(retryBtn);
    });

    await waitFor(() => {
      expect(mock.translateSpy).toHaveBeenCalledTimes(2);
    });
    expect(mock.translateSpy.mock.calls[1]?.[0]).toBe('Hello');
    expect(mock.translateSpy.mock.calls[1]?.[1]).toMatchObject({
      sourceLanguage: 'en',
      targetLanguages: ['zh'],
      engineMode: 'chrome',
    });
    expect(await screen.findByText('你好')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Download & retry/i })).toBeNull();
  });

  it('disposes the orchestrator on unmount', () => {
    setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator();

    const { unmount } = render(<App orchestrator={mock.orchestrator} />);
    expect(mock.disposeSpy).not.toHaveBeenCalled();

    unmount();
    expect(mock.disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('shows Read aloud and Listen/Stop buttons for Supertonic 3 languages when installed and for Chinese via Chrome TTS failover', async () => {
    setupChromeAndBrowserMocks({
      initialSync: {
        sourceLanguage: 'auto',
        targetLanguages: ['ja', 'zh'],
        ttsSpeed: 1.25,
        ttsVoice: 'M1',
      },
    });
    // Mark Supertonic 3 model as installed (supports en, ja; does NOT support zh)
    (chrome.storage as unknown as Record<string, unknown>).local = {
      get: vi.fn(async () => ({ tm_supertonic3_installed: true })),
      set: vi.fn(async () => undefined),
    };
    const mock = createMockOrchestrator();

    let currentTtsState: TtsState = { targetKey: null, status: 'idle' };
    const ttsListeners = new Set<(s: TtsState) => void>();
    const speakSpy = vi.fn((req: TtsSpeakRequest) => {
      currentTtsState = { targetKey: req.targetKey, status: 'playing' };
      for (const listener of ttsListeners) listener(currentTtsState);
    });
    const stopSpy = vi.fn(() => {
      currentTtsState = { targetKey: null, status: 'idle' };
      for (const listener of ttsListeners) listener(currentTtsState);
    });
    const disposeTtsSpy = vi.fn();
    const mockTtsClient = {
      getState: () => currentTtsState,
      subscribe: (fn: (s: TtsState) => void) => {
        ttsListeners.add(fn);
        return () => ttsListeners.delete(fn);
      },
      speak: speakSpy,
      stop: stopSpy,
      dispose: disposeTtsSpy,
    } as unknown as TtsClient;

    mock.translateSpy.mockImplementation(async (rawText, _settings, onUpdate) => {
      onUpdate({
        sessionId: 'tts-session',
        sourceText: rawText,
        wasTruncated: false,
        originalLength: rawText.length,
        detectedSourceLanguage: 'en',
        activeEngine: 'chrome',
        notices: [],
        sourceGrammar: { status: 'idle' },
        rows: [
          { targetLanguage: 'ja', status: 'done', text: 'こんにちは' },
          { targetLanguage: 'zh', status: 'done', text: '你好' },
        ],
        alignmentStatus: 'done',
        alignment: null,
        reasonerAvailable: false,
        fromCache: false,
      });
    });

    const hostText = document.createElement('p');
    hostText.textContent = 'Hello Supertonic 3';
    document.body.appendChild(hostText);

    const { unmount } = render(
      <App orchestrator={mock.orchestrator} ttsClient={mockTtsClient} />,
    );

    // Select English text on host page -> FloatingTrigger shows Translate + Read aloud
    const range = document.createRange();
    range.selectNodeContents(hostText);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    await act(async () => {
      fireEvent.mouseUp(hostText, { clientX: 120, clientY: 80 });
    });

    const readAloudBtn = await screen.findByRole('button', { name: 'Read aloud' });
    await act(async () => {
      fireEvent.click(readAloudBtn);
    });

    expect(speakSpy).toHaveBeenCalledWith({
      targetKey: 'selection',
      text: 'Hello Supertonic 3',
      language: 'en',
      speed: 1.25,
      voice: 'M1',
    });
    expect(await screen.findByRole('button', { name: 'Stop reading' })).toBeTruthy();

    // Open translation window -> renders Listen buttons on en, ja (Supertonic 3) AND zh (Chrome TTS failover)
    const translateBtn = screen.getByRole('button', { name: 'Translate with TransMatrix' });
    await act(async () => {
      fireEvent.click(translateBtn);
    });

    const listenSourceBtn = await screen.findByRole('button', { name: 'Listen to original text' });
    const listenJaBtn = await screen.findByRole('button', {
      name: 'Listen to Japanese translation',
    });
    const listenZhBtn = await screen.findByRole('button', {
      name: 'Listen to Chinese translation',
    });

    await act(async () => {
      fireEvent.click(listenSourceBtn);
    });
    expect(speakSpy).toHaveBeenLastCalledWith({
      targetKey: 'source',
      text: 'Hello Supertonic 3',
      language: 'en',
      speed: 1.25,
      voice: 'M1',
    });

    await act(async () => {
      fireEvent.click(listenJaBtn);
    });
    expect(speakSpy).toHaveBeenLastCalledWith({
      targetKey: 'ja',
      text: 'こんにちは',
      language: 'ja',
      speed: 1.25,
      voice: 'M1',
    });

    await act(async () => {
      fireEvent.click(listenZhBtn);
    });
    expect(speakSpy).toHaveBeenLastCalledWith({
      targetKey: 'zh',
      text: '你好',
      language: 'zh',
      speed: 1.25,
      voice: 'M1',
    });

    // Closing the window stops playback
    stopSpy.mockClear();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(stopSpy).toHaveBeenCalled();

    unmount();
    expect(disposeTtsSpy).toHaveBeenCalledTimes(1);
    hostText.remove();
  });

  it('unmounts cleanly without throwing when extension context is invalidated', () => {
    setupChromeAndBrowserMocks();
    const mock = createMockOrchestrator((rawText) => buildSessionState({ sourceText: rawText }));
    const { unmount } = render(<App orchestrator={mock.orchestrator} />);

    // Simulate Chrome invalidating the extension context (e.g. during WXT dev reload),
    // where reading `chrome.runtime.onMessage` or `chrome.storage.onChanged` throws.
    Object.defineProperty(globalThis.chrome.runtime, 'onMessage', {
      configurable: true,
      get() {
        throw new Error(
          "Failed to read the 'onMessage' property from 'Object': Extension context invalidated.",
        );
      },
    });
    Object.defineProperty(globalThis.chrome.storage, 'onChanged', {
      configurable: true,
      get() {
        throw new Error(
          "Failed to read the 'onChanged' property from 'Object': Extension context invalidated.",
        );
      },
    });

    expect(() => unmount()).not.toThrow();
  });

  it('uses Edge Built-in and Phi-4-mini wording when running in Microsoft Edge', async () => {
    const uaSpy = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
      );
    try {
      const { emitRuntimeMessage } = setupChromeAndBrowserMocks({
        initialSync: { grammarEnabled: true },
      });
      const mock = createMockOrchestrator((rawText) =>
        buildSessionState({
          sourceText: rawText,
          activeEngine: 'chrome',
          reasonerAvailable: false,
          downloadProgress: {
            kind: 'language-model',
            loaded: 40,
            total: 100,
            ratio: 0.4,
          },
        }),
      );

      render(<App orchestrator={mock.orchestrator} />);

      await act(async () => {
        emitRuntimeMessage({ type: 'TRANSLATE_SELECTION', text: 'Hello world' });
      });

      const badge = await screen.findByRole('button', { name: /Engine: Edge Built-in/i });
      expect(badge.textContent).toContain('Edge Built-in');
      expect(screen.getByText('Downloading Phi-4-mini…')).toBeTruthy();
      expect(
        screen.getByText(
          /Grammar explanations and phrase matching require Edge Built-in LanguageModel \(Phi-4-mini\) or Local Mode\./,
        ),
      ).toBeTruthy();
    } finally {
      uaSpy.mockRestore();
    }
  });
});
