import { describe, expect, it, vi } from 'vitest';
import type { TtsPortClientMessage, TtsPortServerMessage } from '../messaging/protocol';
import {
  MELO_LANGUAGES,
  detectSpeechLanguageHeuristic,
  isInstalledAudioLanguage,
  isMeloLanguage,
  sanitizeInstalledMeloLanguages,
} from './languages';
import {
  intersperse,
  katakanaToMeloPhones,
  parseLexiconText,
  parseTokensText,
  splitTextIntoSentences,
  textToMeloSequence,
} from './meloG2p';
import { TtsClient } from './ttsClient';

const SAMPLE_TOKENS = [
  '_ 0',
  'a 19',
  'aa 21',
  'ae 22',
  'ah 23',
  'ao 27',
  'b 30',
  'ch 33',
  'd 34',
  'e 37',
  'eh 39',
  'f 45',
  'g 46',
  'h 48',
  'hh 49',
  'i 51',
  'ih 59',
  'j 66',
  'k 68',
  'l 70',
  'm 71',
  'n 73',
  'o 76',
  'ow 80',
  'p 82',
  'r 85',
  's 87',
  'sh 88',
  't 89',
  'u 93',
  'w 108',
  'y 110',
  'z 111',
  'N 11',
  'Q 13',
  'a: 20',
  'o: 77',
  'ɑ 122',
  'ɛ 127',
  'ɡ 129',
  'ɲ 138',
  'ʒ 150',
  'ᄀ 160',
  'ᄂ 162',
  'ᄃ 163',
  'ᄅ 165',
  'ᄆ 166',
  'ᄇ 167',
  'ᄉ 169',
  'ᄋ 171',
  'ᄌ 172',
  'ᄒ 178',
  'ᅡ 179',
  'ᅥ 183',
  'ᅦ 184',
  'ᅧ 185',
  'ᅩ 187',
  'ᅮ 192',
  'ᅳ 197',
  'ᅵ 199',
  'ᆨ 200',
  'ᆫ 201',
  'ᆮ 202',
  'ᆯ 203',
  'ᆷ 204',
  'ᆸ 205',
  'ᆼ 206',
  '! 208',
  '? 209',
  ', 211',
  '. 212',
].join('\n');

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

describe('lib/tts/languages', () => {
  it('exposes 6 MeloTTS language packages and enforces installed-only gating', () => {
    expect(MELO_LANGUAGES.map((l) => l.code)).toEqual(['en', 'zh', 'ja', 'ko', 'fr', 'es']);
    expect(isMeloLanguage('en')).toBe(true);
    expect(isMeloLanguage('ko')).toBe(true);
    expect(isMeloLanguage('de')).toBe(false);

    // Only installed languages have audio capability
    expect(isInstalledAudioLanguage('en', [])).toBe(false);
    expect(isInstalledAudioLanguage('en', ['ja', 'ko'])).toBe(false);
    expect(isInstalledAudioLanguage('ja', ['ja', 'ko'])).toBe(true);
    expect(isInstalledAudioLanguage('ko', ['ja', 'ko'])).toBe(true);
    expect(isInstalledAudioLanguage('de', ['en', 'zh', 'ja', 'ko', 'fr', 'es'])).toBe(false);

    expect(sanitizeInstalledMeloLanguages(['en', 'invalid', 'en', 'ko', 'de'])).toEqual([
      'en',
      'ko',
    ]);
  });

  it('detects speech language heuristically across scripts and Romance languages', () => {
    expect(detectSpeechLanguageHeuristic('Hello world')).toBe('en');
    expect(detectSpeechLanguageHeuristic('你好世界')).toBe('zh');
    expect(detectSpeechLanguageHeuristic('こんにちは世界')).toBe('ja');
    expect(detectSpeechLanguageHeuristic('안녕하세요')).toBe('ko');
    expect(detectSpeechLanguageHeuristic('Bonjour, c’est très bien pour vous')).toBe('fr');
    expect(detectSpeechLanguageHeuristic('¡Hola! ¿Cómo está todo para los amigos?')).toBe('es');
  });
});

describe('lib/tts/meloG2p', () => {
  const tokens = parseTokensText(SAMPLE_TOKENS);

  it('parses tokens, lexicon, sentence splitting, and interspersing', () => {
    expect(tokens.get('_')).toBe(0);
    expect(tokens.get('hh')).toBe(49);
    expect(tokens.get('.')).toBe(212);

    const lex = parseLexiconText('hello hh ah l ow 7 7 7 9\n你好 n i h ao 3 3 3 3\n');
    expect(lex.get('hello')).toEqual({ phones: ['hh', 'ah', 'l', 'ow'], tones: [7, 7, 7, 9] });
    expect(lex.get('你好')).toEqual({ phones: ['n', 'i', 'h', 'ao'], tones: [3, 3, 3, 3] });

    expect(intersperse([10, 20], 0)).toEqual([0, 10, 0, 20, 0]);
    expect(splitTextIntoSentences('Hello world. How are you?')).toEqual([
      'Hello world.',
      'How are you?',
    ]);
    expect(katakanaToMeloPhones('コンニチハ')).toEqual(['k', 'o', 'N', 'n', 'i', 'ch', 'i', 'h', 'a']);
  });

  it('generates interspersed tokenIds and tones for English, Chinese, Japanese, Korean, French, and Spanish', async () => {
    const enLex = parseLexiconText('hello hh ah l ow 7 7 7 9\nworld w er l d 7 9 7 7\n');
    const enSeq = await textToMeloSequence('Hello!', {
      language: 'en',
      metadata: {
        language: 'English',
        language_code: 'en_newest',
        add_blank: 1,
        n_speakers: 1,
        sample_rate: 44100,
        speaker_id: 0,
        lang_id: 2,
        tone_start: 7,
      },
      tokens,
      lexicon: enLex,
    });
    // [0, hh, 0, ah, 0, l, 0, ow, 0, !, 0]
    expect(enSeq.tokenIds).toEqual([0, 49, 0, 23, 0, 70, 0, 80, 0, 208, 0]);
    expect(enSeq.tones).toEqual([0, 7, 0, 7, 0, 7, 0, 9, 0, 0, 0]);

    const zhLex = parseLexiconText('你好 n i h ao 3 3 3 3\n');
    const zhSeq = await textToMeloSequence('你好！', {
      language: 'zh',
      metadata: {
        language: 'Chinese',
        language_code: 'zh',
        add_blank: 1,
        n_speakers: 1,
        sample_rate: 44100,
        speaker_id: 1,
        lang_id: 3,
        tone_start: 0,
      },
      tokens,
      lexicon: zhLex,
    });
    expect(zhSeq.tokenIds.length).toBeGreaterThan(5);
    expect(zhSeq.tones).toContain(3);

    const koSeq = await textToMeloSequence('안녕', {
      language: 'ko',
      metadata: {
        language: 'Korean',
        language_code: 'ko',
        add_blank: 1,
        n_speakers: 1,
        sample_rate: 44100,
        speaker_id: 0,
        lang_id: 4,
        tone_start: 11,
      },
      tokens,
      lexicon: new Map(),
    });
    // 안 = ᄋ ᅡ ᆫ, 녕 = ᄂ ᅧ ᆼ (6 jamo -> 13 interspersed tokens)
    expect(koSeq.tokenIds.length).toBe(13);
    expect(koSeq.tones.filter((t) => t === 11).length).toBe(6);

    const jaSeq = await textToMeloSequence('こんにちは', {
      language: 'ja',
      metadata: {
        language: 'Japanese',
        language_code: 'ja',
        add_blank: 1,
        n_speakers: 1,
        sample_rate: 44100,
        speaker_id: 0,
        lang_id: 1,
        tone_start: 6,
      },
      tokens,
      lexicon: new Map(),
    });
    expect(jaSeq.tokenIds.length).toBeGreaterThan(5);
    expect(jaSeq.tones).toContain(6);

    const frLex = parseLexiconText('bonjour b o n ʒ u r 0 0 0 0 0 0\n');
    const frSeq = await textToMeloSequence('bonjour', {
      language: 'fr',
      metadata: {
        language: 'French',
        language_code: 'fr',
        add_blank: 1,
        n_speakers: 1,
        sample_rate: 44100,
        speaker_id: 0,
        lang_id: 6,
        tone_start: 13,
      },
      tokens,
      lexicon: frLex,
    });
    expect(frSeq.tokenIds.length).toBe(13);
    expect(frSeq.tones).toContain(13);

    const esLex = parseLexiconText('hola o l a 0 0 0\n');
    const esSeq = await textToMeloSequence('hola', {
      language: 'es',
      metadata: {
        language: 'Spanish',
        language_code: 'es',
        add_blank: 1,
        n_speakers: 1,
        sample_rate: 44100,
        speaker_id: 0,
        lang_id: 5,
        tone_start: 12,
      },
      tokens,
      lexicon: esLex,
    });
    expect(esSeq.tokenIds.length).toBe(7);
    expect(esSeq.tones).toContain(12);
  });
});

describe('TtsClient (MeloTTS)', () => {
  it('routes speech over TTS_PORT, relays loading/playing/idle, and toggles off on second click', () => {
    const port = createMockPort();
    const client = new TtsClient({
      connectPort: () => port as unknown as chrome.runtime.Port,
    });

    const states: string[] = [];
    client.subscribe((s) => states.push(`${s.targetKey}:${s.status}`));

    client.speak({
      targetKey: 'source',
      text: 'Hello MeloTTS',
      language: 'en',
      speed: 1.15,
    });

    expect(port.posted).toHaveLength(1);
    const speakMsg = port.posted[0]!;
    expect(speakMsg.type).toBe('speak');
    if (speakMsg.type === 'speak') {
      expect(speakMsg.language).toBe('en');
      expect(speakMsg.speed).toBe(1.15);
      port.emitMessage({ type: 'status', requestId: speakMsg.requestId, status: 'playing' });
    }

    expect(client.getState()).toEqual({ targetKey: 'source', status: 'playing' });

    // Second click on same target toggles stop
    client.speak({
      targetKey: 'source',
      text: 'Hello MeloTTS',
      language: 'en',
      speed: 1.15,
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
        error: 'Package not installed',
      });
    }

    expect(client.getState()).toEqual({
      targetKey: 'ko',
      status: 'error',
      error: 'Package not installed',
    });
  });
});
