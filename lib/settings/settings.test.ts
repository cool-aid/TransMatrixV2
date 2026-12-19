import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LOCAL_SERVER_URL, DEFAULT_SETTINGS } from '../constants';
import {
  GOOGLE_API_KEY_STORAGE_KEY,
  clearGoogleApiKey,
  getGoogleApiKey,
  hasGoogleApiKey,
  initializeSettingsOnInstall,
  isSupportedLanguage,
  isValidLocalServerUrl,
  loadSettings,
  migrateV1Settings,
  normalizeLocalServerUrl,
  resolveDefaultGrammarLanguage,
  sanitizeSettings,
  saveSettings,
  setGoogleApiKey,
  subscribeSettings,
} from './index';

type StorageChangedListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

function createChromeMock(initialSync: Record<string, unknown> = {}, uiLanguage = 'en-US') {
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
      listener(changes, 'sync');
    }
  });

  const addListener = vi.fn((listener: StorageChangedListener) => {
    listeners.add(listener);
  });

  const removeListener = vi.fn((listener: StorageChangedListener) => {
    listeners.delete(listener);
  });

  const getUILanguage = vi.fn(() => uiLanguage);

  const chromeMock = {
    storage: {
      sync: { get, set },
      onChanged: { addListener, removeListener },
    },
    i18n: {
      getUILanguage,
    },
  };

  return {
    chromeMock,
    syncStore,
    listeners,
    spies: { get, set, addListener, removeListener, getUILanguage },
    emitChange(changes: Record<string, chrome.storage.StorageChange>, areaName: string) {
      for (const listener of listeners) {
        listener(changes, areaName);
      }
    },
  };
}

describe('lib/settings validation', () => {
  it('validates supported language codes', () => {
    expect(isSupportedLanguage('zh')).toBe(true);
    expect(isSupportedLanguage('es')).toBe(true);
    expect(isSupportedLanguage('auto')).toBe(false);
    expect(isSupportedLanguage('nl')).toBe(false);
    expect(isSupportedLanguage(123)).toBe(false);
  });

  it('resolves browser UI languages to supported codes and defaults to en', () => {
    expect(resolveDefaultGrammarLanguage('zh-CN')).toBe('zh');
    expect(resolveDefaultGrammarLanguage('zh-Hans-SG')).toBe('zh');
    expect(resolveDefaultGrammarLanguage('en-US')).toBe('en');
    expect(resolveDefaultGrammarLanguage('pt_BR')).toBe('pt');
    expect(resolveDefaultGrammarLanguage('JA')).toBe('ja');
    expect(resolveDefaultGrammarLanguage('nl-NL')).toBe('en');
    expect(resolveDefaultGrammarLanguage('')).toBe('en');
  });

  it('reads chrome.i18n.getUILanguage when uiLanguage is omitted', () => {
    const mock = createChromeMock({}, 'fr-FR');
    vi.stubGlobal('chrome', mock.chromeMock);

    expect(resolveDefaultGrammarLanguage()).toBe('fr');
    expect(mock.spies.getUILanguage).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('enforces local-only server URL rules and normalizes trailing slashes', () => {
    expect(isValidLocalServerUrl('http://localhost:1234/v1')).toBe(true);
    expect(isValidLocalServerUrl('https://localhost:8443/v1/')).toBe(true);
    expect(isValidLocalServerUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isValidLocalServerUrl('  HTTP://LOCALHOST:1234/v1/  ')).toBe(true);
    expect(isValidLocalServerUrl('http://localhost:1234/v1/@local')).toBe(true);

    expect(isValidLocalServerUrl('https://api.openai.com/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://192.168.1.5:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://0.0.0.0:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://[::1]:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://localhost.evil.com:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('ftp://localhost:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://user:pass@localhost:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://@localhost:1234/v1')).toBe(false);
    expect(isValidLocalServerUrl('http://localhost:1234/v1?foo=bar')).toBe(false);
    expect(isValidLocalServerUrl('not a url')).toBe(false);
    expect(isValidLocalServerUrl('')).toBe(false);

    expect(normalizeLocalServerUrl('http://localhost:1234/v1///')).toBe('http://localhost:1234/v1');
    expect(normalizeLocalServerUrl('http://127.0.0.1:1234/')).toBe('http://127.0.0.1:1234');
    expect(normalizeLocalServerUrl('  HTTP://LOCALHOST:1234/v1/ ')).toBe('http://localhost:1234/v1');
    expect(() => normalizeLocalServerUrl('https://example.com/v1')).toThrow();
  });

  it('sanitizes arbitrary stored settings safely', () => {
    const defaults = sanitizeSettings(null, 'ko-KR');
    expect(defaults).toEqual({
      ...DEFAULT_SETTINGS,
      grammarLanguage: 'ko',
    });

    const sanitized = sanitizeSettings(
      {
        sourceLanguage: 'invalid',
        targetLanguages: ['fr', 'invalid', 'fr', 'de', 'es', 'ru'],
        engineMode: 'local',
        localServerUrl: 'http://127.0.0.1:1234/v1/',
        localModel: '  qwen2.5-7b-instruct-uncensored  ',
        grammarEnabled: true,
        grammarLanguage: 'ja',
      },
      'en-US',
    );

    expect(sanitized).toEqual({
      sourceLanguage: 'auto',
      targetLanguages: ['fr', 'de', 'es'],
      engineMode: 'local',
      localServerUrl: 'http://127.0.0.1:1234/v1',
      localModel: 'qwen2.5-7b-instruct-uncensored',
      grammarEnabled: true,
      grammarLanguage: 'ja',
      ttsSpeed: 1,
      ttsVoice: 'F1',
    });

    const sanitizedTts = sanitizeSettings({
      ttsSpeed: 1.5,
      ttsVoice: 'M3',
    });
    expect(sanitizedTts.ttsSpeed).toBe(1.5);
    expect(sanitizedTts.ttsVoice).toBe('M3');

    const clampedTts = sanitizeSettings({
      ttsSpeed: 5,
    });
    expect(clampedTts.ttsSpeed).toBe(2);

    const fallbackRemoteUrl = sanitizeSettings({
      targetLanguages: [],
      localServerUrl: 'https://remote.example.com/v1',
    });
    expect(fallbackRemoteUrl.targetLanguages).toEqual(DEFAULT_SETTINGS.targetLanguages);
    expect(fallbackRemoteUrl.localServerUrl).toBe(DEFAULT_LOCAL_SERVER_URL);
  });

  it('migrates v1 settings without losing user choices', () => {
    const migrated = migrateV1Settings(
      {
        sourceLanguage: 'en',
        targetLanguages: ['fr', 'de'],
      },
      'zh-TW',
    );

    expect(migrated).toEqual({
      sourceLanguage: 'en',
      targetLanguages: ['fr', 'de'],
      engineMode: 'chrome',
      localServerUrl: DEFAULT_LOCAL_SERVER_URL,
      localModel: '',
      grammarEnabled: false,
      grammarLanguage: 'zh',
      ttsSpeed: 1,
      ttsVoice: 'F1',
    });
  });
});

describe('lib/settings storage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads and sanitizes settings from chrome.storage.sync', async () => {
    const mock = createChromeMock(
      {
        sourceLanguage: 'ja',
        targetLanguages: ['en', 'zh'],
        localServerUrl: 'http://localhost:1234/v1/',
      },
      'de-DE',
    );
    vi.stubGlobal('chrome', mock.chromeMock);

    const settings = await loadSettings();
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      sourceLanguage: 'ja',
      targetLanguages: ['en', 'zh'],
      localServerUrl: 'http://localhost:1234/v1',
      grammarLanguage: 'de',
    });
  });

  it('saves partial settings updates with normalization and validation', async () => {
    const mock = createChromeMock({
      sourceLanguage: 'en',
      targetLanguages: ['zh', 'ja'],
    });
    vi.stubGlobal('chrome', mock.chromeMock);

    const updated = await saveSettings({
      engineMode: 'local',
      localServerUrl: 'http://127.0.0.1:8080/v1/',
      targetLanguages: ['fr', 'fr', 'es'],
    });

    expect(mock.spies.set).toHaveBeenCalledWith({
      engineMode: 'local',
      localServerUrl: 'http://127.0.0.1:8080/v1',
      targetLanguages: ['fr', 'es'],
    });
    expect(updated.engineMode).toBe('local');
    expect(updated.localServerUrl).toBe('http://127.0.0.1:8080/v1');
    expect(updated.targetLanguages).toEqual(['fr', 'es']);
    expect(updated.sourceLanguage).toBe('en');
  });

  it('subscribes to sync changes, ignores non-sync/unrelated keys, and unsubscribes cleanly', async () => {
    const mock = createChromeMock({
      sourceLanguage: 'auto',
      targetLanguages: ['zh', 'ja', 'ko'],
    });
    vi.stubGlobal('chrome', mock.chromeMock);

    const onChange = vi.fn();
    const unsubscribe = subscribeSettings(onChange);

    // Local area change should be ignored
    mock.emitChange({ engineMode: { oldValue: 'chrome', newValue: 'local' } }, 'local');
    await Promise.resolve();
    expect(onChange).not.toHaveBeenCalled();

    // Unrelated sync key should be ignored
    mock.emitChange({ unrelatedKey: { oldValue: undefined, newValue: 123 } }, 'sync');
    await Promise.resolve();
    expect(onChange).not.toHaveBeenCalled();

    // Relevant sync change triggers full settings callback
    await saveSettings({ grammarEnabled: true });
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledTimes(1);
    });
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ grammarEnabled: true });

    unsubscribe();
    expect(mock.spies.removeListener).toHaveBeenCalledTimes(1);

    await saveSettings({ engineMode: 'local' });
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('guards subscribeSettings against out-of-order resolutions and storage rejections', async () => {
    const mock = createChromeMock({ sourceLanguage: 'auto' });
    vi.stubGlobal('chrome', mock.chromeMock);

    const pendingReads: {
      first?: (val: Record<string, unknown>) => void;
      second?: (val: Record<string, unknown>) => void;
    } = {};
    mock.spies.get
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            pendingReads.first = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            pendingReads.second = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error('Storage read failed'));

    const onChange = vi.fn();
    const unsubscribe = subscribeSettings(onChange);

    mock.emitChange({ sourceLanguage: { oldValue: 'auto', newValue: 'en' } }, 'sync');
    mock.emitChange({ sourceLanguage: { oldValue: 'en', newValue: 'ja' } }, 'sync');

    // Newer read resolves first
    pendingReads.second?.({ sourceLanguage: 'ja' });
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledTimes(1);
    });
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ sourceLanguage: 'ja' });

    // Stale first read resolves later and must be ignored
    pendingReads.first?.({ sourceLanguage: 'en' });
    await Promise.resolve();
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);

    // Storage rejection is swallowed cleanly without unhandled rejection
    mock.emitChange({ sourceLanguage: { oldValue: 'ja', newValue: 'fr' } }, 'sync');
    await Promise.resolve();
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it('initializeSettingsOnInstall applies full defaults on fresh install', async () => {
    const mock = createChromeMock({}, 'ja-JP');
    vi.stubGlobal('chrome', mock.chromeMock);

    const result = await initializeSettingsOnInstall('install');
    expect(result).toEqual({
      ...DEFAULT_SETTINGS,
      grammarLanguage: 'ja',
    });
    expect(mock.spies.set).toHaveBeenCalledTimes(1);
    expect(mock.syncStore).toEqual({
      ...DEFAULT_SETTINGS,
      grammarLanguage: 'ja',
    });
  });

  it('initializeSettingsOnInstall preserves pre-existing sync keys on install', async () => {
    const mock = createChromeMock({ sourceLanguage: 'fr', targetLanguages: ['en'] }, 'en-US');
    vi.stubGlobal('chrome', mock.chromeMock);

    await initializeSettingsOnInstall('install');
    expect(mock.syncStore.sourceLanguage).toBe('fr');
    expect(mock.syncStore.targetLanguages).toEqual(['en']);
    expect(mock.spies.set).toHaveBeenCalledWith({
      engineMode: 'chrome',
      localServerUrl: DEFAULT_LOCAL_SERVER_URL,
      localModel: '',
      grammarEnabled: false,
      grammarLanguage: 'en',
      ttsSpeed: 1,
      ttsVoice: 'F1',
    });
  });

  it('initializeSettingsOnInstall never overwrites v1 or v2 settings on update and only backfills missing v2 keys', async () => {
    const mock = createChromeMock(
      {
        sourceLanguage: 'en',
        targetLanguages: ['de', 'fr'],
      },
      'es-ES',
    );
    vi.stubGlobal('chrome', mock.chromeMock);

    const migrated = await initializeSettingsOnInstall('update');
    expect(migrated.sourceLanguage).toBe('en');
    expect(migrated.targetLanguages).toEqual(['de', 'fr']);
    expect(migrated.grammarLanguage).toBe('es');

    expect(mock.spies.set).toHaveBeenCalledTimes(1);
    const written = mock.spies.set.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(written).not.toHaveProperty('sourceLanguage');
    expect(written).not.toHaveProperty('targetLanguages');
    expect(written).toEqual({
      engineMode: 'chrome',
      localServerUrl: DEFAULT_LOCAL_SERVER_URL,
      localModel: '',
      grammarEnabled: false,
      grammarLanguage: 'es',
      ttsSpeed: 1,
      ttsVoice: 'F1',
    });
  });

  it('initializeSettingsOnInstall does not write on update when all v2 keys exist or on chrome_update', async () => {
    const fullV2 = {
      ...DEFAULT_SETTINGS,
      sourceLanguage: 'ru',
      targetLanguages: ['en'],
      engineMode: 'local',
      grammarEnabled: true,
    };
    const mock = createChromeMock(fullV2, 'en-US');
    vi.stubGlobal('chrome', mock.chromeMock);

    await initializeSettingsOnInstall('update');
    expect(mock.spies.set).not.toHaveBeenCalled();

    const emptyMock = createChromeMock({}, 'en-US');
    vi.stubGlobal('chrome', emptyMock.chromeMock);
    await initializeSettingsOnInstall('chrome_update');
    expect(emptyMock.spies.set).not.toHaveBeenCalled();
  });

  it('accepts google engineMode in sanitizeSettings and saveSettings', async () => {
    const mock = createChromeMock({}, 'en-US');
    vi.stubGlobal('chrome', mock.chromeMock);

    expect(sanitizeSettings({ engineMode: 'google' }).engineMode).toBe('google');
    const saved = await saveSettings({ engineMode: 'google' });
    expect(saved.engineMode).toBe('google');
    expect(mock.syncStore.engineMode).toBe('google');
  });

  it('stores, trims, checks, and clears Google API key in chrome.storage.local only', async () => {
    const localStore: Record<string, unknown> = {};
    const mock = createChromeMock({}, 'en-US');
    const localGet = vi.fn(async (key: string) =>
      key in localStore ? { [key]: localStore[key] } : {},
    );
    const localSet = vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(localStore, items);
    });
    const localRemove = vi.fn(async (key: string) => {
      delete localStore[key];
    });
    vi.stubGlobal('chrome', {
      ...mock.chromeMock,
      storage: {
        ...mock.chromeMock.storage,
        local: { get: localGet, set: localSet, remove: localRemove },
      },
    });

    expect(await getGoogleApiKey()).toBe('');
    expect(await hasGoogleApiKey()).toBe(false);

    await setGoogleApiKey('  my-cloud-key  ');
    expect(localStore[GOOGLE_API_KEY_STORAGE_KEY]).toBe('my-cloud-key');
    expect(mock.syncStore).not.toHaveProperty(GOOGLE_API_KEY_STORAGE_KEY);
    expect(mock.spies.set).not.toHaveBeenCalled();
    expect(await getGoogleApiKey()).toBe('my-cloud-key');
    expect(await hasGoogleApiKey()).toBe(true);

    // Setting whitespace/empty removes the key.
    await setGoogleApiKey('   ');
    expect(localRemove).toHaveBeenCalledWith(GOOGLE_API_KEY_STORAGE_KEY);
    expect(await hasGoogleApiKey()).toBe(false);

    await setGoogleApiKey('key-2');
    await clearGoogleApiKey();
    expect(await getGoogleApiKey()).toBe('');
    expect(await hasGoogleApiKey()).toBe(false);
  });
});
