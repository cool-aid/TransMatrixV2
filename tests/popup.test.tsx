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
  initialLocal?: Record<string, unknown>;
  uiLanguage?: string;
  onSendMessage?: (message: RuntimeMessage) => unknown | Promise<unknown>;
}

function setupChromeMock({
  initialSync = {},
  initialLocal = {},
  uiLanguage = 'en-US',
  onSendMessage,
}: MockChromeOptions = {}) {
  const syncStore: Record<string, unknown> = { ...initialSync };
  const localStore: Record<string, unknown> = { ...initialLocal };
  const listeners = new Set<StorageChangedListener>();

  const makeArea = (store: Record<string, unknown>, areaName: string) => {
    const areaGet = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys === null || keys === undefined) {
        return { ...store };
      }
      if (typeof keys === 'string') {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in store) {
            out[k] = store[k];
          }
        }
        return out;
      }
      const out: Record<string, unknown> = { ...keys };
      for (const k of Object.keys(keys)) {
        if (k in store) {
          out[k] = store[k];
        }
      }
      return out;
    });

    const areaSet = vi.fn(async (items: Record<string, unknown>) => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, newValue] of Object.entries(items)) {
        const oldValue = store[key];
        store[key] = newValue;
        changes[key] = { oldValue, newValue };
      }
      for (const listener of listeners) {
        listener(changes, areaName);
      }
    });

    const areaRemove = vi.fn(async (keys: string | string[]) => {
      const keyList = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const key of keyList) {
        if (key in store) {
          const oldValue = store[key];
          delete store[key];
          changes[key] = { oldValue, newValue: undefined };
        }
      }
      if (Object.keys(changes).length > 0) {
        for (const listener of listeners) {
          listener(changes, areaName);
        }
      }
    });

    return { get: areaGet, set: areaSet, remove: areaRemove };
  };

  const syncArea = makeArea(syncStore, 'sync');
  const localArea = makeArea(localStore, 'local');
  const get = syncArea.get;
  const set = syncArea.set;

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
      sync: syncArea,
      local: localArea,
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
    localStore,
    spies: {
      get,
      set,
      localGet: localArea.get,
      localSet: localArea.set,
      localRemove: localArea.remove,
      addListener,
      removeListener,
      getUILanguage,
      sendMessage,
    },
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
    fireEvent.click(within(targetGroup).getByRole('button', { name: /Chinese/i }));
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
    const localRadio = await screen.findByRole('radio', { name: 'Local Mode (LM Studio)' });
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
    expect(await screen.findByText('Failed to fetch: connection refused')).toBeTruthy();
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
      await screen.findByText('No models loaded in LM Studio. Load a model and click Refresh.'),
    ).toBeTruthy();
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

    const grammarSwitch = await screen.findByRole('switch', { name: /Grammar explanations/i });
    expect(grammarSwitch.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByLabelText('Explanation language')).toBeNull();

    // Enable grammar explanations -> Explanation language appears defaulted to 'ja'
    fireEvent.click(grammarSwitch);
    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ grammarEnabled: true });
    });
    expect(syncStore.grammarEnabled).toBe(true);

    const explanationSelect = (await screen.findByLabelText(
      'Explanation language',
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

  it('selects Google Translate, masks/reveals, saves, and clears API key in chrome.storage.local only', async () => {
    const { syncStore, localStore, spies } = setupChromeMock({
      initialSync: {
        engineMode: 'chrome',
      },
      onSendMessage: (msg) => {
        if ((msg as { type?: string }).type === 'GOOGLE_TEST_CONNECTION') {
          return { ok: true, reachable: true, variant: 'free' };
        }
        return { ok: false, error: 'Unhandled message' };
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    const googleRadio = await screen.findByRole('radio', { name: 'Google Translate' });
    fireEvent.click(googleRadio);

    await waitFor(() => {
      expect(spies.set).toHaveBeenCalledWith({ engineMode: 'google' });
    });
    expect(syncStore.engineMode).toBe('google');

    expect(await screen.findByText('Free endpoint')).toBeTruthy();

    const apiKeyInput = (await screen.findByLabelText('Google Cloud API Key')) as HTMLInputElement;
    await waitFor(() => {
      expect(apiKeyInput.disabled).toBe(false);
    });
    expect(apiKeyInput.type).toBe('password');

    // Type key and toggle visibility
    fireEvent.input(apiKeyInput, { target: { value: '  AIza-test-key-123  ' } });
    const showBtn = screen.getByRole('button', { name: 'Show API key' });
    fireEvent.click(showBtn);
    expect(apiKeyInput.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide API key' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Hide API key' }));
    expect(apiKeyInput.type).toBe('password');

    // Save trimmed key to chrome.storage.local (never chrome.storage.sync)
    spies.set.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(localStore.transmatrix_google_api_key).toBe('AIza-test-key-123');
    });
    expect(apiKeyInput.value).toBe('AIza-test-key-123');
    expect(await screen.findByText('Cloud API v2')).toBeTruthy();
    expect(spies.set).not.toHaveBeenCalled();
    expect('transmatrix_google_api_key' in syncStore).toBe(false);

    // Clear key reverts to Free endpoint and removes from chrome.storage.local
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => {
      expect(localStore.transmatrix_google_api_key).toBeUndefined();
    });
    expect(apiKeyInput.value).toBe('');
    expect(await screen.findByText('Free endpoint')).toBeTruthy();
    expect(spies.set).not.toHaveBeenCalled();
  });

  it('displays Google Translate connection test success and error states for free and Cloud API v2', async () => {
    let testResponse: unknown = {
      ok: true,
      reachable: true,
      variant: 'free',
    };

    const { spies } = setupChromeMock({
      initialSync: {
        engineMode: 'google',
      },
      onSendMessage: (msg) => {
        if ((msg as { type?: string }).type === 'GOOGLE_TEST_CONNECTION') {
          return testResponse;
        }
        return { ok: false, error: 'Unhandled message' };
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Engine' }));
    const testBtn = await screen.findByRole('button', { name: 'Test connection' });
    await waitFor(() => {
      expect((testBtn as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(testBtn);
    await waitFor(() => {
      expect(spies.sendMessage).toHaveBeenCalledWith({
        type: 'GOOGLE_TEST_CONNECTION',
      });
    });
    expect(
      await screen.findByText(/Connected — Free endpoint is reachable and ready\./i),
    ).toBeTruthy();

    // Cloud API v2 error state
    testResponse = {
      ok: false,
      reachable: true,
      variant: 'cloud-v2',
      error: 'Invalid Google Cloud API key (HTTP 403).',
    };
    fireEvent.click(testBtn);
    expect(
      await screen.findByText(/Cloud API v2: Invalid Google Cloud API key \(HTTP 403\)\./i),
    ).toBeTruthy();

    // Cloud API v2 success state
    testResponse = {
      ok: true,
      reachable: true,
      variant: 'cloud-v2',
    };
    fireEvent.click(testBtn);
    expect(
      await screen.findByText(/Connected — Cloud API v2 is reachable and ready\./i),
    ).toBeTruthy();
  });
});
