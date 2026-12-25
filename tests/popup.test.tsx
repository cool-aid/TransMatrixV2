import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import { App } from '../entrypoints/popup/App';

type StorageChangedListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

interface MockChromeOptions {
  initialSync?: Record<string, unknown>;
  uiLanguage?: string;
  onSendMessage?: (message: RuntimeMessage) => unknown | Promise<unknown>;
}

function setupChromeMock({
  initialSync = {},
  uiLanguage = 'en-US',
  onSendMessage,
}: MockChromeOptions = {}) {
  const syncStore: Record<string, unknown> = { ...initialSync };
  const listeners = new Set<StorageChangedListener>();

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
        if (k in syncStore) {
          out[k] = syncStore[k];
        }
      }
      return out;
    }
    const out: Record<string, unknown> = { ...keys };
    for (const k of Object.keys(keys)) {
      if (k in syncStore) {
        out[k] = syncStore[k];
      }
    }
    return out;
  });

  const set = vi.fn(async (items: Record<string, unknown>) => {
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [key, newValue] of Object.entries(items)) {
      const oldValue = syncStore[key];
      syncStore[key] = newValue;
      changes[key] = { oldValue, newValue };
    }
    for (const listener of listeners) {
      listener(changes, 'local');
    }
  });

  const addListener = vi.fn((listener: StorageChangedListener) => {
    listeners.add(listener);
  });

  const removeListener = vi.fn((listener: StorageChangedListener) => {
    listeners.delete(listener);
  });

  const getUILanguage = vi.fn(() => uiLanguage);

  const sendMessage = vi.fn(async (message: RuntimeMessage) => {
    if (onSendMessage) {
      return await onSendMessage(message);
    }
    if (message.type === 'LOCAL_LIST_MODELS') {
      return {
        ok: true,
        models: [
          { id: 'llama-3.2-3b-instruct' },
          { id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit' },
        ],
      };
    }
    if (message.type === 'LOCAL_TEST_CONNECTION') {
      return {
        ok: true,
        reachable: true,
        models: [{ id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit' }],
        selectedModel: message.preferredModel ?? 'lmstudio-community/Qwen3.5-4B-MLX-4bit',
        modelLoaded: true,
      };
    }
    return { ok: false, error: 'Unhandled message' };
  });

  vi.stubGlobal('chrome', {
    storage: {
      local: { get, set },
      onChanged: { addListener, removeListener },
    },
    i18n: {
      getUILanguage,
    },
    runtime: {
      sendMessage,
    },
  });

  return {
    syncStore,
    spies: { get, set, addListener, removeListener, getUILanguage, sendMessage },
  };
}

describe('TransMatrix popup UI', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('loads persisted settings and renders header icon and controls', async () => {
    setupChromeMock({
      initialSync: {
        sourceLanguage: 'en',
        targetLanguages: ['fr', 'de'],
        engineMode: 'chrome',
        grammarEnabled: true,
        grammarLanguage: 'es',
      },
    });

    render(<App />);

    const sourceSelect = (await screen.findByLabelText('Source language')) as HTMLSelectElement;
    expect(sourceSelect.value).toBe('en');

    const icon = screen.getByAltText('TransMatrix') as HTMLImageElement;
    expect(icon.getAttribute('src')).toBe('/icon/48.png');
    expect(screen.getByRole('heading', { name: 'TransMatrix' })).toBeTruthy();

    const targetGroup = screen.getByRole('group', { name: 'Target languages' });
    expect(
      within(targetGroup).getByRole('button', { name: /French/i }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(targetGroup).getByRole('button', { name: /German/i }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(targetGroup).getByRole('button', { name: /Japanese/i }).getAttribute('aria-pressed'),
    ).toBe('false');

    const grammarSwitch = screen.getByRole('switch', { name: /Grammar explanations/i });
    expect(grammarSwitch.getAttribute('aria-checked')).toBe('true');

    const grammarLangSelect = screen.getByLabelText('Explanation language') as HTMLSelectElement;
    expect(grammarLangSelect.value).toBe('es');

    fireEvent.click(screen.getByRole('tab', { name: 'Engine' }));
    expect(
      screen.getByRole('radio', { name: 'Chrome Built-in' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('persists source language changes immediately and enforces 1-to-3 target language bounds', async () => {
    const { syncStore, spies } = setupChromeMock({
      initialSync: {
        sourceLanguage: 'auto',
        targetLanguages: ['zh', 'ja'],
      },
    });

    render(<App />);

    const sourceSelect = (await screen.findByLabelText('Source language')) as HTMLSelectElement;
    fireEvent.change(sourceSelect, { target: { value: 'en' } });

    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ sourceLanguage: 'en' });
    });
    expect(syncStore.sourceLanguage).toBe('en');

    const targetGroup = screen.getByRole('group', { name: 'Target languages' });

    // Remove Japanese -> down to 1 language (['zh'])
    fireEvent.click(within(targetGroup).getByRole('button', { name: /Japanese/i }));
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ targetLanguages: ['zh'] });
    });

    // Try removing the last remaining language -> blocked with inline feedback
    spies.set.mockClear();
    fireEvent.click(within(targetGroup).getByRole('button', { name: /^Simplified Chinese$/i }));
    expect(screen.getByText('Select at least 1 target language.')).toBeTruthy();
    expect(spies.set).not.toHaveBeenCalled();

    // Add Korean and French -> up to 3 languages
    fireEvent.click(within(targetGroup).getByRole('button', { name: /Korean/i }));
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ targetLanguages: ['zh', 'ko'] });
    });

    fireEvent.click(within(targetGroup).getByRole('button', { name: /French/i }));
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ targetLanguages: ['zh', 'ko', 'fr'] });
    });

    // Try adding a 4th language -> blocked with inline feedback
    spies.set.mockClear();
    fireEvent.click(within(targetGroup).getByRole('button', { name: /Spanish/i }));
    expect(screen.getByText('You can select up to 3 target languages.')).toBeTruthy();
    expect(spies.set).not.toHaveBeenCalled();
  });

  it('switches to Local Mode, fetches models, auto-selects qwen3.5-4b, and allows selecting another model', async () => {
    const { syncStore, spies } = setupChromeMock({
      initialSync: {
        engineMode: 'chrome',
        localServerUrl: 'http://localhost:1234/v1',
        localModel: '',
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    const localRadio = await screen.findByRole('radio', { name: 'Local Mode' });
    fireEvent.click(localRadio);

    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ engineMode: 'local' });
    });

    await waitFor(() => {
      expect(spies.sendMessage).toHaveBeenCalledWith({
        type: 'LOCAL_LIST_MODELS',
        serverUrl: 'http://localhost:1234/v1',
      });
    });

    const modelSelect = (await screen.findByLabelText('Loaded Model')) as HTMLSelectElement;
    await waitFor(() => {
      expect(modelSelect.value).toBe('llama-3.2-3b-instruct');
      expect(syncStore.localModel).toBe('llama-3.2-3b-instruct');
    });

    // User picks another loaded model
    fireEvent.change(modelSelect, {
      target: { value: 'lmstudio-community/Qwen3.5-4B-MLX-4bit' },
    });
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({
        localModel: 'lmstudio-community/Qwen3.5-4B-MLX-4bit',
      });
    });
    expect(syncStore.localModel).toBe('lmstudio-community/Qwen3.5-4B-MLX-4bit');
  });

  it('rejects non-localhost URLs and accepts localhost / 127.0.0.1 updates', async () => {
    const { syncStore, spies } = setupChromeMock({
      initialSync: {
        engineMode: 'local',
        localServerUrl: 'http://localhost:1234/v1',
        localModel: 'lmstudio-community/Qwen3.5-4B-MLX-4bit',
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    const urlInput = (await screen.findByLabelText('Local Server URL')) as HTMLInputElement;
    await waitFor(() => {
      expect(spies.sendMessage).toHaveBeenCalledWith({
        type: 'LOCAL_LIST_MODELS',
        serverUrl: 'http://localhost:1234/v1',
      });
    });

    spies.set.mockClear();
    spies.sendMessage.mockClear();

    // Remote URL rejected
    fireEvent.input(urlInput, { target: { value: 'https://example.com/v1' } });
    expect(screen.getByRole('alert').textContent).toContain(
      'Server address must use localhost or 127.0.0.1',
    );
    expect(spies.set).not.toHaveBeenCalled();

    // Clicking Test connection refuses to send background message while URL is invalid
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(spies.sendMessage).not.toHaveBeenCalled();

    // Valid 127.0.0.1 URL with trailing slash is normalized, saved, and refreshes models
    fireEvent.input(urlInput, { target: { value: 'http://127.0.0.1:8080/v1/' } });
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ localServerUrl: 'http://127.0.0.1:8080/v1' });
    });
    expect(syncStore.localServerUrl).toBe('http://127.0.0.1:8080/v1');
    expect(screen.queryByRole('alert')).toBeNull();

    await waitFor(() => {
      expect(spies.sendMessage).toHaveBeenCalledWith({
        type: 'LOCAL_LIST_MODELS',
        serverUrl: 'http://127.0.0.1:8080/v1',
      });
    });
  });

  it('displays connection test success, model-not-loaded warning, and unreachable error states', async () => {
    let testResponse: unknown = {
      ok: true,
      reachable: true,
      models: [{ id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit' }],
      selectedModel: 'lmstudio-community/Qwen3.5-4B-MLX-4bit',
      modelLoaded: true,
    };

    const { spies } = setupChromeMock({
      initialSync: {
        engineMode: 'local',
        localServerUrl: 'http://localhost:1234/v1',
        localModel: 'lmstudio-community/Qwen3.5-4B-MLX-4bit',
      },
      onSendMessage: (msg) => {
        if (msg.type === 'LOCAL_LIST_MODELS') {
          return {
            ok: true,
            models: [{ id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit' }],
          };
        }
        if (msg.type === 'LOCAL_TEST_CONNECTION') {
          return testResponse;
        }
        return { ok: false, error: 'Unknown' };
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    const testBtn = await screen.findByRole('button', { name: 'Test connection' });
    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(spies.sendMessage).toHaveBeenCalledWith({
        type: 'LOCAL_TEST_CONNECTION',
        serverUrl: 'http://localhost:1234/v1',
        preferredModel: 'lmstudio-community/Qwen3.5-4B-MLX-4bit',
      });
    });
    expect(
      await screen.findByText(/Connected — lmstudio-community\/Qwen3\.5-4B-MLX-4bit is loaded/i),
    ).toBeTruthy();

    // Reachable, model not loaded warning
    testResponse = {
      ok: false,
      reachable: true,
      models: [{ id: 'other-model' }],
      selectedModel: null,
      modelLoaded: false,
      error: 'Model "lmstudio-community/Qwen3.5-4B-MLX-4bit" is not loaded on the local server.',
    };
    fireEvent.click(testBtn);
    expect(
      await screen.findByText(/is not loaded on the local server/i),
    ).toBeTruthy();

    // Unreachable error
    testResponse = {
      ok: false,
      reachable: false,
      models: [],
      selectedModel: null,
      modelLoaded: false,
      error: 'Failed to fetch: connection refused',
    };
    fireEvent.click(testBtn);
    expect(
      await screen.findByText('Could not reach local server (Failed to fetch: connection refused).'),
    ).toBeTruthy();
  });

  it('shows fallback message when local server fails to list models or has none loaded', async () => {
    let listResponse: unknown = { ok: false, error: 'Connection refused' };

    setupChromeMock({
      initialSync: {
        engineMode: 'local',
        localServerUrl: 'http://localhost:1234/v1',
      },
      onSendMessage: (msg) => {
        if (msg.type === 'LOCAL_LIST_MODELS') {
          return listResponse;
        }
        return { ok: false, error: 'Unknown' };
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    expect(await screen.findByText('Connection refused')).toBeTruthy();

    // Now server responds with empty models list on Refresh
    listResponse = { ok: true, models: [] };
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(
      await screen.findByText('No models loaded on the local server. Load a model and click Refresh.'),
    ).toBeTruthy();
  });

  it('shows local server setup instructions on hover or click and dismisses on toggle or Escape', async () => {
    setupChromeMock({
      initialSync: {
        engineMode: 'local',
        localServerUrl: 'http://localhost:1234/v1',
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    const infoBtn = await screen.findByRole('button', {
      name: 'Local server setup instructions',
    });
    expect(infoBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Local server setup' })).toBeNull();

    // Hover opens popover; leaving closes it when not pinned
    fireEvent.mouseEnter(infoBtn);
    const popover = screen.getByRole('region', { name: 'Local server setup' });
    expect(infoBtn.getAttribute('aria-expanded')).toBe('true');
    expect(popover.textContent).toContain('http://localhost:11434/v1');
    expect(popover.textContent).toContain('OLLAMA_ORIGINS="chrome-extension://*"');
    expect(popover.textContent).toContain('http://localhost:1234/v1');
    expect(popover.textContent).toContain('index-translate-9b');

    const lmStudioLink = within(popover).getByRole('link', { name: 'LM Studio' });
    expect(lmStudioLink.getAttribute('href')).toBe('https://lmstudio.ai/');
    expect(lmStudioLink.getAttribute('target')).toBe('_blank');

    const ollamaLink = within(popover).getByRole('link', { name: 'Ollama' });
    expect(ollamaLink.getAttribute('href')).toBe('https://ollama.com/download');

    const llamaCppLink = within(popover).getByRole('link', { name: 'llama.cpp' });
    expect(llamaCppLink.getAttribute('href')).toBe('https://github.com/ggml-org/llama.cpp');

    fireEvent.mouseLeave(infoBtn.closest('.local-url-header-wrap')!);
    expect(screen.queryByRole('region', { name: 'Local server setup' })).toBeNull();

    // Click pins popover open even after mouseLeave; Escape dismisses it
    fireEvent.click(infoBtn);
    expect(screen.getByRole('region', { name: 'Local server setup' })).toBeTruthy();
    fireEvent.mouseLeave(infoBtn.closest('.local-url-header-wrap')!);
    expect(screen.getByRole('region', { name: 'Local server setup' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Local server setup' })).toBeNull();
    expect(infoBtn.getAttribute('aria-expanded')).toBe('false');

    // Click again to open and click again to close
    fireEvent.click(infoBtn);
    expect(screen.getByRole('region', { name: 'Local server setup' })).toBeTruthy();
    fireEvent.click(infoBtn);
    expect(screen.queryByRole('region', { name: 'Local server setup' })).toBeNull();
  });

  it('does not render removed Qwen Thinking Mode controls in Local Mode', async () => {
    setupChromeMock({
      initialSync: {
        engineMode: 'local',
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    await screen.findByLabelText('Local Server URL');
    expect(screen.queryByText('Qwen Thinking Mode')).toBeNull();
  });

  it('toggles grammar explanations and defaults explanation language to browser UI language', async () => {
    const { syncStore, spies } = setupChromeMock({
      initialSync: {},
      uiLanguage: 'ja-JP',
    });

    render(<App />);

    const grammarSwitch = await screen.findByRole('switch', { name: /文法解説/i });
    expect(grammarSwitch.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByLabelText('解説の言語')).toBeNull();

    // Enable grammar explanations -> Explanation language appears defaulted to 'ja'
    fireEvent.click(grammarSwitch);
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ grammarEnabled: true });
    });
    expect(syncStore.grammarEnabled).toBe(true);

    const explanationSelect = (await screen.findByLabelText(
      '解説の言語',
    )) as HTMLSelectElement;
    expect(explanationSelect.value).toBe('ja');

    // Change explanation language -> persisted immediately
    fireEvent.change(explanationSelect, { target: { value: 'fr' } });
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ grammarLanguage: 'fr' });
    });
    expect(syncStore.grammarLanguage).toBe('fr');
  });

  it('preserves newer optimistic state across overlapping saves and rolls back on failure', async () => {
    const { syncStore, spies } = setupChromeMock({
      initialSync: {
        sourceLanguage: 'auto',
        grammarEnabled: false,
      },
    });

    const firstSave: { resolve?: () => void } = {};
    const originalSet = spies.set.getMockImplementation()!;
    spies.set
      .mockImplementationOnce(
        (items: Record<string, unknown>) =>
          new Promise<void>((resolve) => {
            firstSave.resolve = () => {
              void originalSet(items).then(resolve);
            };
          }),
      )
      .mockImplementation(originalSet);

    render(<App />);

    const sourceSelect = (await screen.findByLabelText('Source language')) as HTMLSelectElement;
    const grammarSwitch = screen.getByRole('switch', { name: /Grammar explanations/i });

    // Trigger overlapping saves: sourceLanguage='en' (deferred) then grammarEnabled=true
    fireEvent.change(sourceSelect, { target: { value: 'en' } });
    fireEvent.click(grammarSwitch);

    expect(sourceSelect.value).toBe('en');
    expect(grammarSwitch.getAttribute('aria-checked')).toBe('true');

    // Resolving the first save must NOT clobber the newer optimistic grammarEnabled=true state
    await waitFor(() => {
      expect(firstSave.resolve).toBeDefined();
    });
    firstSave.resolve?.();

    await waitFor(() => {
      expect(syncStore.grammarEnabled).toBe(true);
    });
    expect(sourceSelect.value).toBe('en');
    expect(grammarSwitch.getAttribute('aria-checked')).toBe('true');
    expect(await screen.findByText('Saved')).toBeTruthy();

    // Persistence failure shows Save failed and rolls back to persisted state
    spies.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    fireEvent.click(grammarSwitch);

    expect(await screen.findByText('Save failed')).toBeTruthy();
    await waitFor(() => {
      expect(grammarSwitch.getAttribute('aria-checked')).toBe('true');
    });
  });

  it('manages the Supertonic 3 model and persists reading speed and voice', async () => {
    const { syncStore, spies } = setupChromeMock({
      onSendMessage: async (msg) => {
        const m = msg as { type?: string };
        if (m.type === 'TTS_MODEL_STATUS') {
          return { ok: true, installed: false, download: null };
        }
        if (m.type === 'TTS_MODEL_INSTALL') {
          return { ok: true };
        }
        if (m.type === 'TTS_MODEL_REMOVE') {
          return { ok: true, installed: false };
        }
        return { ok: false, error: 'Unhandled message' };
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Audio' }));
    const speedSelect = (await screen.findByLabelText('Reading speed')) as HTMLSelectElement;
    expect(speedSelect.value).toBe('1');

    const voiceSelect = (await screen.findByLabelText('Voice')) as HTMLSelectElement;
    expect(voiceSelect.value).toBe('F1');

    const installBtn = await screen.findByRole('button', { name: 'Install Supertonic 3 model' });
    fireEvent.click(installBtn);
    await waitFor(() => {
      expect(spies.sendMessage).toHaveBeenCalledWith({
        type: 'TTS_MODEL_INSTALL',
      });
    });

    fireEvent.change(voiceSelect, { target: { value: 'M2' } });
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ ttsVoice: 'M2' });
    });
    expect(syncStore.ttsVoice).toBe('M2');

    fireEvent.change(speedSelect, { target: { value: '1.25' } });
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ ttsSpeed: 1.25 });
    });
    expect(syncStore.ttsSpeed).toBe(1.25);
  });

  it('switches UI language live in popup header, persists uiLanguage, and updates document lang', async () => {
    const { syncStore, spies } = setupChromeMock({
      initialSync: { uiLanguage: 'en' },
      uiLanguage: 'en-US',
    });

    render(<App />);

    const uiSelect = (await screen.findByLabelText('Interface language')) as HTMLSelectElement;
    expect(uiSelect.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(await screen.findByRole('tab', { name: 'Translation' })).toBeTruthy();

    fireEvent.change(uiSelect, { target: { value: 'zh_CN' } });

    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ uiLanguage: 'zh_CN' });
    });
    expect(syncStore.uiLanguage).toBe('zh_CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(await screen.findByRole('tab', { name: '翻译' })).toBeTruthy();
    expect(await screen.findByLabelText('界面语言')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /日语/ })).toBeTruthy();
  });
});
