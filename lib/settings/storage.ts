import { DEFAULT_SETTINGS, V1_STORAGE_KEYS } from '../constants';
import type { Settings } from '../types';
import { migrateV1Settings, sanitizeSettings } from './validation';

const ALL_SETTINGS_KEYS: readonly (keyof Settings)[] = [
  'uiLanguage',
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
  'uiLanguage',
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
 * Loads and sanitizes the user's v2 settings from `chrome.storage.local`.
 */
export async function loadSettings(): Promise<Settings> {
  const raw = await chrome.storage.local.get(null);
  return sanitizeSettings(raw);
}

/**
 * Validates and persists a partial settings update to `chrome.storage.local`,
 * returning the resulting full sanitized settings.
 */
export async function saveSettings(partial: Partial<Settings>): Promise<Settings> {
  const raw = await chrome.storage.local.get(null);
  const current = sanitizeSettings(raw);
  const next = sanitizeSettings({ ...current, ...partial });

  const patch: Partial<Settings> = {};
  for (const key of ALL_SETTINGS_KEYS) {
    if (key in partial && partial[key] !== undefined) {
      assignSettingKey(patch, key, next[key]);
    }
  }

  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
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
 * Subscribes to `chrome.storage.onChanged` for `local` storage updates and invokes `onChange`
 * with the full sanitized Settings whenever any settings key changes.
 */
export function subscribeSettings(onChange: (settings: Settings) => void): () => void {
  let active = true;
  let seq = 0;

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (!active || areaName !== 'local') {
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
 * - On `'install'`: writes defaults for any keys not already present in local storage.
 * - On `'update'`: preserves v1 (`sourceLanguage`, `targetLanguages`) and existing v2 settings,
 *   backfilling only missing v2 keys cleanly.
 * - Other reasons (e.g. `'chrome_update'`): makes no storage writes.
 */
export async function initializeSettingsOnInstall(reason: string): Promise<Settings> {
  const existing = (await chrome.storage.local.get(null)) as Record<string, unknown>;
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
    await chrome.storage.local.set(toWrite);
  }

  return resolved;
}

export { DEFAULT_SETTINGS };
