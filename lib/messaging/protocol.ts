import type { SessionCacheEntry, SessionCacheEntryInput } from '../cache';
import type { FuriganaSegment } from '../furigana/types';
import type { MeloLanguageCode } from '../tts/languages';
import type { MeloDownloadProgress } from '../tts/packageStore';
import type { ConnectionTestResult, LocalModelInfo } from '../types';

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
      language: MeloLanguageCode;
      speed: number;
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
      type: 'TTS_PKG_LIST';
    }
  | {
      type: 'TTS_PKG_INSTALL';
      language: MeloLanguageCode;
    }
  | {
      type: 'TTS_PKG_CANCEL';
      language: MeloLanguageCode;
    }
  | {
      type: 'TTS_PKG_REMOVE';
      language: MeloLanguageCode;
    }
  | {
      type: 'OFFSCREEN_TTS_PKG_INSTALL';
      target: 'offscreen';
      language: MeloLanguageCode;
    }
  | {
      type: 'OFFSCREEN_TTS_PKG_CANCEL';
      target: 'offscreen';
      language: MeloLanguageCode;
    }
  | {
      type: 'OFFSCREEN_TTS_PKG_REMOVE';
      target: 'offscreen';
      language: MeloLanguageCode;
    }
  | {
      type: 'OFFSCREEN_TTS_PKG_LIST';
      target: 'offscreen';
    }
  | {
      type: 'TTS_PKG_PROGRESS';
      progress: MeloDownloadProgress;
      installed?: MeloLanguageCode[];
    }
  | {
      type: 'JA_FURIGANA';
      text: string;
    }
  | {
      type: 'OFFSCREEN_JA_FURIGANA';
      target: 'offscreen';
      text: string;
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

export type TtsPkgListResponse =
  | {
      ok: true;
      installed: MeloLanguageCode[];
      downloads: Partial<Record<MeloLanguageCode, MeloDownloadProgress>>;
    }
  | { ok: false; error: string };

export type TtsPkgActionResponse =
  | { ok: true; installed?: MeloLanguageCode[] }
  | { ok: false; error: string };

export type JaFuriganaResponse =
  | { ok: true; segments: FuriganaSegment[] }
  | { ok: false; error: string };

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
      language: MeloLanguageCode;
      speed: number;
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
