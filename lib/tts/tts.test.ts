import { describe, expect, it, vi } from 'vitest';
import type { TtsPortClientMessage, TtsPortServerMessage } from '../messaging/protocol';
import {
  DEFAULT_TTS_VOICE,
  SUPERTONIC_LANGUAGES,
  SUPERTONIC_VOICES,
  detectSpeechLanguageHeuristic,
  isChromeTtsFallbackLanguage,
  isInstalledAudioLanguage,
  isSupertonicLanguage,
  isSupertonicVoice,
  sanitizeSupertonicVoice,
} from './languages';
import { sampleSupertonicNoisyLatent } from './supertonicEngine';
import {
  chunkSupertonicText,
  encodeSupertonicText,
  preprocessSupertonicText,
} from './supertonicText';
import { TtsClient } from './ttsClient';

function createMockPort() {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: TtsPortClientMessage[] = [];

  const port = {
    name: 'transmatrix-tts',
    postMessage: vi.fn((msg: TtsPortClientMessage) => {
      posted.push(msg);
    }),
    disconnect: vi.fn(),
    onMessage: {
      addListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.add(fn)),
      removeListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.delete(fn)),
    },
    onDisconnect: {
      addListener: vi.fn((fn: () => void) => disconnectListeners.add(fn)),
      removeListener: vi.fn((fn: () => void) => disconnectListeners.delete(fn)),
    },
    emitMessage(msg: TtsPortServerMessage) {
      for (const fn of messageListeners) fn(msg);
    },
    emitDisconnect() {
      for (const fn of disconnectListeners) fn();
    },
    posted,
  };

  return port;
}

describe('lib/tts/languages (Supertonic 3)', () => {
  it('exposes 9 supported Supertonic 3 languages, 10 preset voices, and enforces installed-only gating', () => {
    expect(SUPERTONIC_LANGUAGES.map((l) => l.code)).toEqual([
      'en',
      'ja',
      'ko',
      'fr',
      'de',
      'es',
      'it',
      'pt',
      'ru',
    ]);
    expect(SUPERTONIC_VOICES.map((v) => v.id)).toEqual([
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'M1',
      'M2',
      'M3',
      'M4',
      'M5',
    ]);

    expect(isSupertonicLanguage('en')).toBe(true);
    expect(isSupertonicLanguage('de')).toBe(true);
    expect(isSupertonicLanguage('ru')).toBe(true);
    expect(isSupertonicLanguage('zh')).toBe(false);
    expect(isSupertonicLanguage('zh-Hant')).toBe(false);
    expect(isSupertonicLanguage('th')).toBe(false);
    expect(isChromeTtsFallbackLanguage('zh')).toBe(true);
    expect(isChromeTtsFallbackLanguage('zh-Hant')).toBe(true);
    expect(isChromeTtsFallbackLanguage('th')).toBe(true);
    expect(isChromeTtsFallbackLanguage('en')).toBe(false);

    expect(isSupertonicVoice('F1')).toBe(true);
    expect(isSupertonicVoice('M3')).toBe(true);
    expect(isSupertonicVoice('X9')).toBe(false);
    expect(sanitizeSupertonicVoice('invalid')).toBe(DEFAULT_TTS_VOICE);
    expect(sanitizeSupertonicVoice('M2')).toBe('M2');

    // Supertonic languages require installed model; Chinese fails over to Chrome TTS API
    expect(isInstalledAudioLanguage('en', false)).toBe(false);
    expect(isInstalledAudioLanguage('ja', false)).toBe(false);
    expect(isInstalledAudioLanguage('zh', false)).toBe(true);
    expect(isInstalledAudioLanguage('zh-Hant', false)).toBe(true);
    expect(isInstalledAudioLanguage('th', false)).toBe(true);
    expect(isInstalledAudioLanguage('en', true)).toBe(true);
    expect(isInstalledAudioLanguage('ja', true)).toBe(true);
    expect(isInstalledAudioLanguage('de', true)).toBe(true);
    expect(isInstalledAudioLanguage('zh', true)).toBe(true);
  });

  it('detects speech language heuristically across scripts and European languages', () => {
    expect(detectSpeechLanguageHeuristic('Hello world')).toBe('en');
    expect(detectSpeechLanguageHeuristic('你好世界')).toBe('zh');
    expect(detectSpeechLanguageHeuristic('สวัสดีครับ')).toBe('th');
    expect(detectSpeechLanguageHeuristic('こんにちは世界')).toBe('ja');
    expect(detectSpeechLanguageHeuristic('안녕하세요')).toBe('ko');
    expect(detectSpeechLanguageHeuristic('Привет мир')).toBe('ru');
    expect(detectSpeechLanguageHeuristic('Bonjour, c’est très bien pour vous')).toBe('fr');
    expect(detectSpeechLanguageHeuristic('¡Hola! ¿Cómo está todo para los amigos?')).toBe('es');
    expect(detectSpeechLanguageHeuristic('Das ist eine große Straße für uns')).toBe('de');
    expect(detectSpeechLanguageHeuristic('Não sei como você está hoje')).toBe('pt');
    expect(detectSpeechLanguageHeuristic('Questo è molto bene per tutti')).toBe('it');
  });
});

describe('lib/tts/supertonicText', () => {
  it('preprocesses text with NFKD, emoji removal, punctuation cleanup, and language tags', () => {
    const out = preprocessSupertonicText('Hello — world 😀 , e.g., test@site', 'en');
    expect(out).toBe('<en>Hello - world, for example, test at site.</en>');

    expect(preprocessSupertonicText('こんにちは！', 'ja')).toBe('<ja>こんにちは!</ja>');
    expect(preprocessSupertonicText('안녕하세요', 'ko')).toBe(
      `<ko>${'안녕하세요'.normalize('NFKD')}.</ko>`,
    );
  });

  it('encodes preprocessed text into int64 text_ids and float32 text_mask via unicode indexer', () => {
    const indexer = new Array<number>(256).fill(-1);
    for (let c = 32; c < 127; c += 1) {
      indexer[c] = c;
    }

    const encoded = encodeSupertonicText('Hi', 'en', indexer);
    // '<en>Hi.</en>' -> 12 chars
    expect(encoded.length).toBe(12);
    expect(encoded.textIds.length).toBe(12);
    expect(encoded.textMask.length).toBe(12);
    expect(encoded.textIds[0]).toBe(BigInt('<'.charCodeAt(0)));
    expect(Array.from(encoded.textMask).every((v) => v === 1.0)).toBe(true);
  });

  it('chunks long paragraphs cleanly while preserving sentence boundaries', () => {
    const enChunks = chunkSupertonicText(
      'Dr. Smith went home. How are you?\n\nSecond paragraph here!',
      'en',
    );
    expect(enChunks).toEqual(['Dr. Smith went home. How are you?', 'Second paragraph here!']);

    const jaLong = '今日はとても良い天気です。'.repeat(15);
    const jaChunks = chunkSupertonicText(jaLong, 'ja');
    expect(jaChunks.length).toBeGreaterThan(1);
    for (const chunk of jaChunks) {
      expect(chunk.length).toBeLessThanOrEqual(120);
    }
  });

  it('samples noisy latent tensor with expected Supertonic 3 dimensions', () => {
    const { xtData, xtShape, latentMaskData, latentMaskShape } = sampleSupertonicNoisyLatent(
      1.0,
      44100,
      512,
      6,
      24,
    );
    // chunkSize = 3072, latentLen = ceil(44100 / 3072) = 15, latentChannels = 24 * 6 = 144
    expect(xtShape).toEqual([1, 144, 15]);
    expect(xtData.length).toBe(144 * 15);
    expect(latentMaskShape).toEqual([1, 1, 15]);
    expect(Array.from(latentMaskData).every((v) => v === 1.0)).toBe(true);
  });
});

describe('TtsClient (Supertonic 3)', () => {
  it('routes speech over TTS_PORT with voice & speed, relays loading/playing/idle, and toggles off on second click', () => {
    const port = createMockPort();
    const client = new TtsClient({
      connectPort: () => port as unknown as chrome.runtime.Port,
    });

    const states: string[] = [];
    client.subscribe((s) => states.push(`${s.targetKey}:${s.status}`));

    client.speak({
      targetKey: 'source',
      text: 'Hello Supertonic 3',
      language: 'en',
      speed: 1.15,
      voice: 'M2',
    });

    expect(port.posted).toHaveLength(1);
    const speakMsg = port.posted[0]!;
    expect(speakMsg.type).toBe('speak');
    if (speakMsg.type === 'speak') {
      expect(speakMsg.language).toBe('en');
      expect(speakMsg.speed).toBe(1.15);
      expect(speakMsg.voice).toBe('M2');
      port.emitMessage({ type: 'status', requestId: speakMsg.requestId, status: 'playing' });
    }

    expect(client.getState()).toEqual({ targetKey: 'source', status: 'playing' });

    // Second click on same target toggles stop
    client.speak({
      targetKey: 'source',
      text: 'Hello Supertonic 3',
      language: 'en',
      speed: 1.15,
      voice: 'M2',
    });
    expect(port.posted[1]?.type).toBe('stop');
    expect(client.getState()).toEqual({ targetKey: null, status: 'idle' });
    expect(states).toEqual(['source:loading', 'source:playing', 'null:idle']);
  });

  it('surfaces error status cleanly without falling back to Web Speech API', () => {
    const port = createMockPort();
    const client = new TtsClient({
      connectPort: () => port as unknown as chrome.runtime.Port,
    });

    client.speak({
      targetKey: 'ko',
      text: '안녕하세요',
      language: 'ko',
      speed: 1.0,
    });

    const speakMsg = port.posted[0]!;
    if (speakMsg.type === 'speak') {
      port.emitMessage({
        type: 'status',
        requestId: speakMsg.requestId,
        status: 'error',
        error: 'Model not installed',
      });
    }

    expect(client.getState()).toEqual({
      targetKey: 'ko',
      status: 'error',
      error: 'Model not installed',
    });
  });

  it('routes Chinese (zh) over TTS_PORT for Chrome TTS failover and toggles stop on second click', () => {
    const port = createMockPort();
    const client = new TtsClient({
      connectPort: () => port as unknown as chrome.runtime.Port,
    });

    const states: string[] = [];
    client.subscribe((s) => states.push(`${s.targetKey}:${s.status}`));

    client.speak({
      targetKey: 'zh',
      text: '你好世界',
      language: 'zh',
      speed: 1.25,
    });

    expect(port.posted).toHaveLength(1);
    const speakMsg = port.posted[0]!;
    expect(speakMsg.type).toBe('speak');
    if (speakMsg.type === 'speak') {
      expect(speakMsg.requestId).toMatch(/^chrome-tts-/);
      expect(speakMsg.language).toBe('zh');
      expect(speakMsg.text).toBe('你好世界');
      expect(speakMsg.speed).toBe(1.25);
      port.emitMessage({ type: 'status', requestId: speakMsg.requestId, status: 'playing' });
    }

    expect(client.getState()).toEqual({ targetKey: 'zh', status: 'playing' });

    // Second click on same target toggles stop
    client.speak({
      targetKey: 'zh',
      text: '你好世界',
      language: 'zh',
      speed: 1.25,
    });
    expect(port.posted[1]?.type).toBe('stop');
    expect(client.getState()).toEqual({ targetKey: null, status: 'idle' });
    expect(states).toEqual(['zh:loading', 'zh:playing', 'null:idle']);
  });

  it('reports error cleanly when TTS_PORT is unavailable for Chinese', () => {
    const client = new TtsClient({
      connectPort: () => null,
    });

    client.speak({
      targetKey: 'zh',
      text: '你好',
      language: 'zh',
    });

    expect(client.getState()).toEqual({
      targetKey: 'zh',
      status: 'error',
      error: 'Chrome TTS engine is unavailable.',
    });
  });
});
