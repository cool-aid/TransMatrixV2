import {
  DEFAULT_LOCAL_SERVER_URL,
  DEFAULT_SETTINGS,
  MAX_TARGET_LANGUAGES,
  SUPPORTED_LANGUAGE_CODES,
  V1_STORAGE_KEYS,
} from '../constants';
import { getBrowserLanguageTag, isUiLanguage } from '../i18n';
import { DEFAULT_TTS_SPEED, MAX_TTS_SPEED, MIN_TTS_SPEED, sanitizeSupertonicVoice } from '../tts/languages';
import type { EngineMode, LanguageCode, Settings } from '../types';

export { DEFAULT_SETTINGS };

const SUPPORTED_LANGUAGE_SET: ReadonlySet<string> = new Set(SUPPORTED_LANGUAGE_CODES);
const ENGINE_MODES: ReadonlySet<string> = new Set<EngineMode>(['chrome', 'local']);
const ALLOWED_LOCAL_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);
const ALL_SETTINGS_KEYS: readonly (keyof Settings)[] = [
  'uiLanguage', 'sourceLanguage', 'targetLanguages', 'engineMode',
  'localServerUrl', 'localModel', 'grammarEnabled', 'grammarLanguage', 'ttsSpeed', 'ttsVoice',
];
const V1_KEY_SET: ReadonlySet<string> = new Set<string>([
  V1_STORAGE_KEYS.SOURCE_LANGUAGE,
  V1_STORAGE_KEYS.TARGET_LANGUAGES,
]);

export const isSupportedLanguage = (value: unknown): value is LanguageCode =>
  typeof value === 'string' && SUPPORTED_LANGUAGE_SET.has(value);

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo']);

export function resolveDefaultGrammarLanguage(uiLanguage?: string): LanguageCode {
  const raw = uiLanguage !== undefined ? uiLanguage : getBrowserLanguageTag();
  const parts = raw?.trim().toLowerCase().replace(/_/g, '-').split('-');
  const base = parts?.[0];
  if (base === 'zh' && parts?.slice(1).some((part) => TRADITIONAL_CHINESE_SUBTAGS.has(part))) {
    return 'zh-Hant';
  }
  return base && isSupportedLanguage(base) ? base : DEFAULT_SETTINGS.grammarLanguage;
}

export function assertLocalServerUrl(url: string): string {
  if (typeof url !== 'string') throw new Error('Local server URL must be a string.');
  const trimmed = url.trim();
  if (!trimmed) throw new Error('Local server URL must not be empty.');
  if (/^https?:\/\/[^/?#]*@/i.test(trimmed)) throw new Error('Local server URL must not contain embedded credentials.');

  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { throw new Error(`Invalid local server URL: "${url}"`); }

  if (!ALLOWED_LOCAL_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Local server URL must use http: or https: protocol (received "${parsed.protocol}").`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Local server URL must not contain embedded credentials.');
  }
  if (!ALLOWED_LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Local server URL must target localhost or 127.0.0.1 (received "${parsed.hostname}").`);
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Local server URL must not include query parameters or fragments.');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function isValidLocalServerUrl(url: string): boolean {
  try { assertLocalServerUrl(url); return true; } catch { return false; }
}

export const normalizeLocalServerUrl = assertLocalServerUrl;

function sanitizeTargetLanguages(value: unknown): LanguageCode[] {
  if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.targetLanguages];
  const result = Array.from(new Set(value.filter(isSupportedLanguage))).slice(0, MAX_TARGET_LANGUAGES);
  return result.length > 0 ? result : [...DEFAULT_SETTINGS.targetLanguages];
}

export function sanitizeSettings(raw: unknown, uiLanguage?: string): Settings {
  const input = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const speed = input.ttsSpeed;
  return {
    uiLanguage: isUiLanguage(input.uiLanguage) ? input.uiLanguage : DEFAULT_SETTINGS.uiLanguage,
    sourceLanguage:
      input.sourceLanguage === 'auto' || isSupportedLanguage(input.sourceLanguage)
        ? input.sourceLanguage
        : DEFAULT_SETTINGS.sourceLanguage,
    targetLanguages: sanitizeTargetLanguages(input.targetLanguages),
    engineMode:
      typeof input.engineMode === 'string' && ENGINE_MODES.has(input.engineMode)
        ? (input.engineMode as EngineMode)
        : DEFAULT_SETTINGS.engineMode,
    localServerUrl:
      typeof input.localServerUrl === 'string' && isValidLocalServerUrl(input.localServerUrl)
        ? assertLocalServerUrl(input.localServerUrl)
        : DEFAULT_LOCAL_SERVER_URL,
    localModel: typeof input.localModel === 'string' ? input.localModel.trim() : DEFAULT_SETTINGS.localModel,
    grammarEnabled: typeof input.grammarEnabled === 'boolean' ? input.grammarEnabled : DEFAULT_SETTINGS.grammarEnabled,
    grammarLanguage: isSupportedLanguage(input.grammarLanguage)
      ? input.grammarLanguage
      : resolveDefaultGrammarLanguage(uiLanguage),
    ttsSpeed:
      typeof speed === 'number' && Number.isFinite(speed)
        ? Math.round(Math.min(MAX_TTS_SPEED, Math.max(MIN_TTS_SPEED, speed)) * 100) / 100
        : DEFAULT_TTS_SPEED,
    ttsVoice: sanitizeSupertonicVoice(input.ttsVoice),
  };
}

export const migrateV1Settings = sanitizeSettings;

export async function loadSettings(): Promise<Settings> {
  return sanitizeSettings(await chrome.storage.local.get(null));
}

export async function saveSettings(partial: Partial<Settings>): Promise<Settings> {
  const current = sanitizeSettings(await chrome.storage.local.get(null));
  const next = sanitizeSettings({ ...current, ...partial });
  const patch: Record<string, unknown> = {};
  for (const key of ALL_SETTINGS_KEYS) {
    if (key in partial && partial[key] !== undefined) patch[key] = next[key];
  }
  if (Object.keys(patch).length > 0) await chrome.storage.local.set(patch);
  return next;
}

export function subscribeSettings(onChange: (settings: Settings) => void): () => void {
  let active = true;
  let seq = 0;
  const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
    if (!active || areaName !== 'local') return;
    if (!Object.keys(changes).some((k) => (ALL_SETTINGS_KEYS as readonly string[]).includes(k))) return;
    const callSeq = ++seq;
    void loadSettings().then((s) => { if (active && callSeq === seq) onChange(s); }).catch(() => {});
  };
  chrome.storage.onChanged.addListener(listener);
  return () => {
    active = false;
    try { chrome.storage?.onChanged?.removeListener?.(listener); } catch { /* ignore */ }
  };
}

export async function initializeSettingsOnInstall(reason: string): Promise<Settings> {
  const existing = (await chrome.storage.local.get(null)) as Record<string, unknown>;
  const resolved = sanitizeSettings(existing);
  if (reason !== 'install' && reason !== 'update') return resolved;
  const toWrite: Record<string, unknown> = {};
  for (const key of ALL_SETTINGS_KEYS) {
    if (reason === 'update' && V1_KEY_SET.has(key)) continue;
    if (!(key in existing) || existing[key] === undefined) toWrite[key] = resolved[key];
  }
  if (Object.keys(toWrite).length > 0) await chrome.storage.local.set(toWrite);
  return resolved;
}
