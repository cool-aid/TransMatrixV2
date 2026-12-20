import {
  TTS_PORT,
  type TtsPortClientMessage,
  type TtsPortServerMessage,
} from '../messaging/protocol';
import { t } from '@/lib/i18n';
import {
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_VOICE,
  type SupertonicVoiceId,
  type TtsLanguageCode,
  isChromeTtsFallbackLanguage,
  isSupertonicLanguage,
  sanitizeSupertonicVoice,
} from './languages';

export type TtsPlaybackStatus = 'idle' | 'loading' | 'playing' | 'error';

export interface TtsState {
  targetKey: string | null;
  status: TtsPlaybackStatus;
  error?: string;
}

export interface TtsSpeakRequest {
  targetKey: string;
  text: string;
  language: TtsLanguageCode;
  speed?: number;
  voice?: SupertonicVoiceId;
}

export interface TtsClientDependencies {
  connectPort?: () => chrome.runtime.Port | null;
}

const IDLE_STATE: TtsState = {
  targetKey: null,
  status: 'idle',
};

function defaultConnectPort(): chrome.runtime.Port | null {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.connect === 'function') {
      return chrome.runtime.connect({ name: TTS_PORT });
    }
  } catch {
    // Ignore outside extension context.
  }
  return null;
}

/**
 * Content-script TTS coordinator.
 * Routes speech requests over `TTS_PORT` to the background service worker, which
 * dispatches Supertonic 3 languages to the singleton offscreen document and
 * Chinese (`zh`) to the Chrome Extension `chrome.tts` API.
 */
export class TtsClient {
  private readonly connectPort: () => chrome.runtime.Port | null;
  private port: chrome.runtime.Port | null = null;
  private state: TtsState = IDLE_STATE;
  private activeRequestId: string | null = null;
  private activeRequest: TtsSpeakRequest | null = null;
  private listeners = new Set<(state: TtsState) => void>();
  private requestCounter = 0;

  constructor(deps: TtsClientDependencies = {}) {
    this.connectPort = deps.connectPort ?? defaultConnectPort;
  }

  getState(): TtsState {
    return this.state;
  }

  subscribe(listener: (state: TtsState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: TtsState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  private ensurePort(): chrome.runtime.Port | null {
    if (this.port) return this.port;
    const port = this.connectPort();
    if (!port) return null;

    const handleMessage = (raw: unknown): void => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Partial<TtsPortServerMessage>;
      if (msg.type !== 'status' || typeof msg.requestId !== 'string') return;
      if (msg.requestId !== this.activeRequestId) return;

      const req = this.activeRequest;
      if (!req) return;

      if (msg.status === 'loading') {
        this.emit({ targetKey: req.targetKey, status: 'loading' });
      } else if (msg.status === 'playing') {
        this.emit({ targetKey: req.targetKey, status: 'playing' });
      } else if (msg.status === 'idle') {
        this.activeRequestId = null;
        this.activeRequest = null;
        this.emit(IDLE_STATE);
      } else if (msg.status === 'error') {
        this.activeRequestId = null;
        this.activeRequest = null;
        this.emit({
          targetKey: req.targetKey,
          status: 'error',
          error: msg.error ?? t('ttsSynthesisFailed'),
        });
      }
    };

    const handleDisconnect = (): void => {
      if (this.port === port) {
        this.port = null;
      }
      if (this.state.status === 'loading' || this.state.status === 'playing') {
        this.activeRequestId = null;
        this.activeRequest = null;
        this.emit(IDLE_STATE);
      }
    };

    port.onMessage.addListener(handleMessage);
    port.onDisconnect.addListener(handleDisconnect);
    this.port = port;
    return port;
  }

  private postToPort(msg: TtsPortClientMessage): boolean {
    const port = this.ensurePort();
    if (!port) return false;
    try {
      port.postMessage(msg);
      return true;
    } catch {
      this.port = null;
      return false;
    }
  }

  speak(request: TtsSpeakRequest): void {
    const trimmed = request.text.trim();
    if (!trimmed) return;
    const isSupertonic = isSupertonicLanguage(request.language);
    const isChromeTts = isChromeTtsFallbackLanguage(request.language);
    if (!isSupertonic && !isChromeTts) return;

    // Toggle off if the same target is already loading or playing.
    if (
      this.state.targetKey === request.targetKey &&
      (this.state.status === 'loading' || this.state.status === 'playing')
    ) {
      this.stop();
      return;
    }

    this.stop();

    const speed =
      typeof request.speed === 'number' && Number.isFinite(request.speed)
        ? Math.min(2.0, Math.max(0.5, request.speed))
        : DEFAULT_TTS_SPEED;
    const voice = request.voice ? sanitizeSupertonicVoice(request.voice) : DEFAULT_TTS_VOICE;

    const normalizedRequest: TtsSpeakRequest = {
      ...request,
      text: trimmed,
      speed,
      voice,
    };

    const prefix = isChromeTts ? 'chrome-tts' : 'supertonic';
    const requestId = `${prefix}-${++this.requestCounter}-${Date.now()}`;
    this.activeRequestId = requestId;
    this.activeRequest = normalizedRequest;
    this.emit({
      targetKey: normalizedRequest.targetKey,
      status: 'loading',
    });

    const sent = this.postToPort({
      type: 'speak',
      requestId,
      text: trimmed,
      language: normalizedRequest.language,
      speed,
      voice,
    });

    if (!sent) {
      this.activeRequestId = null;
      this.activeRequest = null;
      this.emit({
        targetKey: normalizedRequest.targetKey,
        status: 'error',
        error: isChromeTts
          ? t('ttsChromeUnavailable')
          : t('ttsSupertonicUnavailable'),
      });
    }
  }

  stop(): void {
    const prevRequestId = this.activeRequestId;
    this.activeRequestId = null;
    this.activeRequest = null;

    if (this.port && prevRequestId) {
      try {
        this.port.postMessage({
          type: 'stop',
          requestId: prevRequestId,
        } satisfies TtsPortClientMessage);
      } catch {
        this.port = null;
      }
    }

    if (this.state.status !== 'idle' || this.state.targetKey !== null) {
      this.emit(IDLE_STATE);
    }
  }

  dispose(): void {
    this.stop();
    if (this.port) {
      try {
        this.port.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.port = null;
    }
    this.listeners.clear();
  }
}
