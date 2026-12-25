import { DEFAULT_TTS_SPEED, DEFAULT_TTS_VOICE } from './tts/languages';
import type { LanguageCode, LanguageInfo, Settings } from './types';

export const SUPPORTED_LANGUAGES: readonly LanguageInfo[] = [
  { code: 'zh', name: 'Simplified Chinese' }, { code: 'zh-Hant', name: 'Traditional Chinese' },
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'French' }, { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' }, { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' }, { code: 'pt', name: 'Portuguese' },
  { code: 'ru', name: 'Russian' }, { code: 'es', name: 'Spanish' },
  { code: 'th', name: 'Thai' },
];
export const SUPPORTED_LANGUAGE_CODES: readonly LanguageCode[] = SUPPORTED_LANGUAGES.map((l) => l.code);
export const MAX_TARGET_LANGUAGES = 3;
export const MAX_SELECTION_LENGTH = 2000;
export const MAX_ALIGNMENT_TOTAL_CHARS = 2400;
export const LOCAL_CONNECT_TIMEOUT_MS = 5000;
export const LOCAL_MAX_CONCURRENT_TRANSLATIONS = 2;
export const DEFAULT_LOCAL_SERVER_URL = 'http://localhost:1234/v1';
export const V1_STORAGE_KEYS = { SOURCE_LANGUAGE: 'sourceLanguage', TARGET_LANGUAGES: 'targetLanguages' } as const;
export const CONTEXT_MENU_ID = 'transmatrix-translate-selection';
export const PENDING_TRANSLATION_STORAGE_KEY = 'transmatrix_pending_translation_v1';

export const DEFAULT_SETTINGS: Settings = {
  uiLanguage: 'auto',
  sourceLanguage: 'auto',
  targetLanguages: ['zh', 'ja', 'ko'],
  engineMode: 'chrome',
  localServerUrl: DEFAULT_LOCAL_SERVER_URL,
  localModel: '',
  grammarEnabled: false,
  grammarLanguage: 'en',
  ttsSpeed: DEFAULT_TTS_SPEED,
  ttsVoice: DEFAULT_TTS_VOICE,
};
