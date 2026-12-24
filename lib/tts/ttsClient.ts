import { TTS_PORT, type TtsPortClientMessage, type TtsPortServerMessage } from '../messaging/protocol';
import { t } from '@/lib/i18n';
import {
  DEFAULT_TTS_SPEED, DEFAULT_TTS_VOICE, type SupertonicVoiceId, type TtsLanguageCode,
  isChromeTtsFallbackLanguage, isSupertonicLanguage, sanitizeSupertonicVoice,
} from './languages';

export type TtsPlaybackStatus = 'idle' | 'loading' | 'playing' | 'error';
export interface TtsState { targetKey: string | null; status: TtsPlaybackStatus; error?: string; }
export interface TtsSpeakRequest {
  targetKey: string; text: string; language: TtsLanguageCode; speed?: number; voice?: SupertonicVoiceId;
}
export interface TtsClientDependencies { connectPort?: () => chrome.runtime.Port | null; }

const IDLE_STATE: TtsState = { targetKey: null, status: 'idle' };

function defaultConnectPort(): chrome.runtime.Port | null {
  try {
    return typeof chrome !== 'undefined' && typeof chrome.runtime?.connect === 'function'
      ? chrome.runtime.connect({ name: TTS_PORT })
      : null;
  } catch { return null; }
}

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

  getState(): TtsState { return this.state; }
  subscribe(listener: (state: TtsState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(next: TtsState): void {
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }

  private clearActive(next: TtsState = IDLE_STATE): void {
    this.activeRequestId = null;
    this.activeRequest = null;
    this.emit(next);
  }

  private ensurePort(): chrome.runtime.Port | null {
    if (this.port) return this.port;
    const port = this.connectPort();
    if (!port) return null;

    port.onMessage.addListener((raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Partial<TtsPortServerMessage>;
      if (msg.type !== 'status' || msg.requestId !== this.activeRequestId || !this.activeRequest) return;
      const { targetKey } = this.activeRequest;
      if (msg.status === 'loading' || msg.status === 'playing') this.emit({ targetKey, status: msg.status });
      else if (msg.status === 'idle') this.clearActive();
      else if (msg.status === 'error') this.clearActive({ targetKey, status: 'error', error: msg.error ?? t('ttsSynthesisFailed') });
    });

    port.onDisconnect.addListener(() => {
      if (this.port === port) this.port = null;
      if (this.state.status === 'loading' || this.state.status === 'playing') this.clearActive();
    });
    return (this.port = port);
  }

  speak(request: TtsSpeakRequest): void {
    const trimmed = request.text.trim();
    const isChromeTts = isChromeTtsFallbackLanguage(request.language);
    if (!trimmed || (!isSupertonicLanguage(request.language) && !isChromeTts)) return;
    if (this.state.targetKey === request.targetKey && (this.state.status === 'loading' || this.state.status === 'playing')) {
      return this.stop();
    }

    this.stop();
    const speed = typeof request.speed === 'number' && Number.isFinite(request.speed)
      ? Math.min(2.0, Math.max(0.5, request.speed)) : DEFAULT_TTS_SPEED;
    const voice = request.voice ? sanitizeSupertonicVoice(request.voice) : DEFAULT_TTS_VOICE;
    const requestId = `${isChromeTts ? 'chrome-tts' : 'supertonic'}-${++this.requestCounter}-${Date.now()}`;

    this.activeRequestId = requestId;
    this.activeRequest = { ...request, text: trimmed, speed, voice };
    this.emit({ targetKey: request.targetKey, status: 'loading' });

    let sent = false;
    const port = this.ensurePort();
    if (port) {
      try {
        port.postMessage({ type: 'speak', requestId, text: trimmed, language: request.language, speed, voice } satisfies TtsPortClientMessage);
        sent = true;
      } catch { this.port = null; }
    }
    if (!sent) {
      this.clearActive({
        targetKey: request.targetKey, status: 'error',
        error: isChromeTts ? t('ttsChromeUnavailable') : t('ttsSupertonicUnavailable'),
      });
    }
  }

  stop(): void {
    const prevId = this.activeRequestId;
    this.activeRequestId = null;
    this.activeRequest = null;
    if (this.port && prevId) {
      try { this.port.postMessage({ type: 'stop', requestId: prevId } satisfies TtsPortClientMessage); } catch { this.port = null; }
    }
    if (this.state.status !== 'idle' || this.state.targetKey !== null) this.emit(IDLE_STATE);
  }

  dispose(): void {
    this.stop();
    try { this.port?.disconnect(); } catch { /* ignore */ }
    this.port = null;
    this.listeners.clear();
  }
}
