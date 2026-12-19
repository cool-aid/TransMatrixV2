import type { SessionCacheEntry, SessionCacheEntryInput } from '../cache';
import type { FuriganaSegment } from '../furigana/types';
import type {
  SupertonicLanguageCode,
  SupertonicVoiceId,
  TtsLanguageCode,
} from '../tts/languages';
import type { TtsModelDownloadProgress } from '../tts/packageStore';
import type {
  ConnectionTestResult,
  GoogleConnectionTestResult,
  GoogleTranslateVariant,
  LanguageCode,
  LocalModelInfo,
  SourceLanguage,
} from '../types';

export const LOCAL_STREAM_PORT = 'transmatrix-local-stream' as const;
export const TTS_PORT = 'transmatrix-tts' as const;

export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LocalJsonSchemaFormat {
  type: 'json_schema';
  json_schema: {
    name: string;
    strict: boolean;
    schema: Record<string, unknown>;
  };
}

export interface LocalChatCompletionRequest {
  requestId: string;
  serverUrl: string;
  model: string;
  messages: LocalChatMessage[];
  /** When set, sends a raw `/completions` request (e.g. for TranslateGemma) instead of `/chat/completions`. */
  rawPrompt?: string;
  stop?: string[];
  responseFormat?: LocalJsonSchemaFormat;
}

export type RuntimeMessage =
  | {
      type: 'TRANSLATE_SELECTION';
      text: string;
    }
  | {
      type: 'LOCAL_LIST_MODELS';
      serverUrl: string;
    }
  | {
      type: 'LOCAL_TEST_CONNECTION';
      serverUrl: string;
      preferredModel?: string;
    }
  | {
      type: 'SESSION_CACHE_GET';
      key: string;
    }
  | {
      type: 'SESSION_CACHE_SET';
      key: string;
      entry: SessionCacheEntryInput;
    }
  | {
      type: 'OFFSCREEN_PING';
      target: 'offscreen';
    }
  | {
      type: 'OFFSCREEN_TTS_SPEAK';
      target: 'offscreen';
      requestId: string;
      text: string;
      language: SupertonicLanguageCode;
      speed: number;
      voice?: SupertonicVoiceId;
    }
  | {
      type: 'OFFSCREEN_TTS_STOP';
      target: 'offscreen';
      requestId?: string;
    }
  | {
      type: 'OFFSCREEN_TTS_STATUS';
      target: 'background';
      requestId: string;
      status: 'loading' | 'playing' | 'idle' | 'error';
      error?: string;
    }
  | {
      type: 'TTS_MODEL_STATUS';
    }
  | {
      type: 'TTS_MODEL_INSTALL';
    }
  | {
      type: 'TTS_MODEL_CANCEL';
    }
  | {
      type: 'TTS_MODEL_REMOVE';
    }
  | {
      type: 'OFFSCREEN_TTS_MODEL_UNLOAD';
      target: 'offscreen';
    }
  | {
      type: 'TTS_MODEL_PROGRESS';
      progress: TtsModelDownloadProgress;
      installed?: boolean;
    }
  | {
      type: 'JA_FURIGANA';
      text: string;
    }
  | {
      type: 'OFFSCREEN_JA_FURIGANA';
      target: 'offscreen';
      text: string;
    }
  | {
      type: 'GOOGLE_TRANSLATE';
      text: string;
      sourceLanguage: SourceLanguage;
      targetLanguage: LanguageCode;
    }
  | {
      type: 'GOOGLE_DETECT';
      text: string;
    }
  | {
      type: 'GOOGLE_TEST_CONNECTION';
      apiKey?: string;
    };

export type LocalListModelsResponse =
  | { ok: true; models: LocalModelInfo[] }
  | { ok: false; error: string };

export type LocalTestConnectionResponse = ConnectionTestResult;

export type SessionCacheGetResponse =
  | { ok: true; entry: SessionCacheEntry | null }
  | { ok: false; error: string };

export type SessionCacheSetResponse =
  | { ok: true }
  | { ok: false; error: string };

export type TtsModelStatusResponse =
  | {
      ok: true;
      installed: boolean;
      download: TtsModelDownloadProgress | null;
    }
  | { ok: false; error: string };

export type TtsModelActionResponse =
  | { ok: true; installed?: boolean }
  | { ok: false; error: string };

export type JaFuriganaResponse =
  | { ok: true; segments: FuriganaSegment[] }
  | { ok: false; error: string };

export type GoogleTranslateResponse =
  | {
      ok: true;
      text: string;
      detectedSourceLanguage?: LanguageCode | null;
      variant: GoogleTranslateVariant;
    }
  | {
      ok: false;
      error: string;
      variant?: GoogleTranslateVariant;
    };

export type GoogleDetectResponse =
  | {
      ok: true;
      language: LanguageCode | null;
      confidence: number;
      variant: GoogleTranslateVariant;
    }
  | {
      ok: false;
      error: string;
      variant?: GoogleTranslateVariant;
    };

export type GoogleTestConnectionResponse = GoogleConnectionTestResult;

export type LocalStreamClientMessage =
  | {
      type: 'start';
      payload: LocalChatCompletionRequest;
    }
  | {
      type: 'abort';
      requestId: string;
    };

export type LocalStreamServerMessage =
  | {
      type: 'thinking';
      requestId: string;
      active: boolean;
    }
  | {
      type: 'delta';
      requestId: string;
      text: string;
    }
  | {
      type: 'done';
      requestId: string;
      content: string;
    }
  | {
      type: 'error';
      requestId: string;
      error: string;
    };

export type TtsPortClientMessage =
  | {
      type: 'speak';
      requestId: string;
      text: string;
      language: TtsLanguageCode;
      speed: number;
      voice?: SupertonicVoiceId;
    }
  | {
      type: 'stop';
      requestId?: string;
    };

export type TtsPortServerMessage = {
  type: 'status';
  requestId: string;
  status: 'loading' | 'playing' | 'idle' | 'error';
  error?: string;
};
