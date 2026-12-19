import { DEFAULT_SETTINGS, V1_STORAGE_KEYS } from '../constants';
import type { Settings } from '../types';
import { migrateV1Settings, sanitizeSettings } from './validation';

const ALL_SETTINGS_KEYS: readonly (keyof Settings)[] = [
  'sourceLanguage',
  'targetLanguages',
  'engineMode',
  'localServerUrl',
  'localModel',
  'grammarEnabled',
  'grammarLanguage',
  'ttsSpeed',
  'ttsVoice',
];

const V2_BACKFILL_KEYS: readonly (keyof Settings)[] = [
  'engineMode',
  'localServerUrl',
  'localModel',
  'grammarEnabled',
  'grammarLanguage',
  'ttsSpeed',
  'ttsVoice',
];

const V1_KEY_SET: ReadonlySet<string> = new Set<string>([
  V1_STORAGE_KEYS.SOURCE_LANGUAGE,
  V1_STORAGE_KEYS.TARGET_LANGUAGES,
]);

function isSettingsKey(key: string): key is keyof Settings {
  return (ALL_SETTINGS_KEYS as readonly string[]).includes(key);
}

/**
 * Loads and sanitizes the user's v2 settings from `chrome.storage.sync`.
 */
export async function loadSettings(): Promise<Settings> {
  const raw = await chrome.storage.sync.get(null);
  return sanitizeSettings(raw);
}

/**
 * Validates and persists a partial settings update to `chrome.storage.sync`,
 * returning the resulting full sanitized settings.
 */
export async function saveSettings(partial: Partial<Settings>): Promise<Settings> {
  const raw = await chrome.storage.sync.get(null);
  const current = sanitizeSettings(raw);
  const next = sanitizeSettings({ ...current, ...partial });

  const patch: Partial<Settings> = {};
  for (const key of ALL_SETTINGS_KEYS) {
    if (key in partial && partial[key] !== undefined) {
      assignSettingKey(patch, key, next[key]);
    }
  }

  if (Object.keys(patch).length > 0) {
    await chrome.storage.sync.set(patch);
  }

  return next;
}

function assignSettingKey<K extends keyof Settings>(
  target: Partial<Settings>,
  key: K,
  value: Settings[K],
): void {
  target[key] = value;
}

/**
 * Subscribes to `chrome.storage.onChanged` for `sync` storage updates and invokes `onChange`
 * with the full sanitized Settings whenever any settings key changes.
 */
export function subscribeSettings(onChange: (settings: Settings) => void): () => void {
  let active = true;
  let seq = 0;

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (!active || areaName !== 'sync') {
      return;
    }

    const hasRelevantChange = Object.keys(changes).some((key) => isSettingsKey(key));
    if (!hasRelevantChange) {
      return;
    }

    const callSeq = ++seq;
    void loadSettings()
      .then((settings) => {
        if (active && callSeq === seq) {
          onChange(settings);
        }
      })
      .catch(() => {
        // Ignore transient storage failures in change listener.
      });
  };

  chrome.storage.onChanged.addListener(listener);

  return () => {
    active = false;
    try {
      chrome.storage?.onChanged?.removeListener?.(listener);
    } catch {
      // Ignore Extension context invalidated errors during teardown/reload.
    }
  };
}

/**
 * Initializes settings on extension install or update:
 * - On `'install'`: writes defaults for any keys not already present in sync storage.
 * - On `'update'`: preserves v1 (`sourceLanguage`, `targetLanguages`) and existing v2 settings,
 *   backfilling only missing v2 keys cleanly.
 * - Other reasons (e.g. `'chrome_update'`): makes no storage writes.
 */
export async function initializeSettingsOnInstall(reason: string): Promise<Settings> {
  const existing = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
  const resolved = migrateV1Settings(existing);

  if (reason !== 'install' && reason !== 'update') {
    return resolved;
  }

  const keysToCheck = reason === 'install' ? ALL_SETTINGS_KEYS : V2_BACKFILL_KEYS;
  const toWrite: Partial<Settings> = {};

  for (const key of keysToCheck) {
    if (reason === 'update' && V1_KEY_SET.has(key)) {
      continue;
    }
    if (!(key in existing) || existing[key] === undefined) {
      assignSettingKey(toWrite, key, resolved[key]);
    }
  }

  if (Object.keys(toWrite).length > 0) {
    await chrome.storage.sync.set(toWrite);
  }

  return resolved;
}

export const GOOGLE_API_KEY_STORAGE_KEY = 'transmatrix_google_api_key';

/**
 * Reads the optional Google Cloud Translation API v2 key from `chrome.storage.local` only.
 * Never reads from `chrome.storage.sync`. Returns a trimmed string or `''`.
 */
export async function getGoogleApiKey(): Promise<string> {
  const localStorage = chrome?.storage?.local;
  if (!localStorage || typeof localStorage.get !== 'function') {
    return '';
  }
  const result = await localStorage.get(GOOGLE_API_KEY_STORAGE_KEY);
  const raw = result?.[GOOGLE_API_KEY_STORAGE_KEY];
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Saves the optional Google Cloud Translation API v2 key to `chrome.storage.local` only.
 * Trims whitespace and removes the key if empty.
 */
export async function setGoogleApiKey(apiKey: string): Promise<void> {
  const localStorage = chrome?.storage?.local;
  if (!localStorage) {
    return;
  }
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) {
    if (typeof localStorage.remove === 'function') {
      await localStorage.remove(GOOGLE_API_KEY_STORAGE_KEY);
    }
    return;
  }
  await localStorage.set({ [GOOGLE_API_KEY_STORAGE_KEY]: trimmed });
}

/**
 * Removes the stored Google Cloud Translation API v2 key from `chrome.storage.local`.
 */
export async function clearGoogleApiKey(): Promise<void> {
  const localStorage = chrome?.storage?.local;
  if (!localStorage || typeof localStorage.remove !== 'function') {
    return;
  }
  await localStorage.remove(GOOGLE_API_KEY_STORAGE_KEY);
}

/**
 * Returns whether a non-empty Google Cloud Translation API v2 key is stored locally.
 */
export async function hasGoogleApiKey(): Promise<boolean> {
  return (await getGoogleApiKey()).length > 0;
}

export { DEFAULT_SETTINGS };
