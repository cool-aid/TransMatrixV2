import { annotateJapaneseFurigana } from '@/lib/furigana/furigana';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import { SupertonicOffscreenEngine } from '@/lib/tts/supertonicEngine';

const engine = new SupertonicOffscreenEngine();

function sendStatus(requestId: string, status: 'loading' | 'playing' | 'idle' | 'error', error?: string): void {
  const message: RuntimeMessage = { type: 'OFFSCREEN_TTS_STATUS', target: 'background', requestId, status, ...(error ? { error } : {}) };
  try { void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined); } catch {}
}

function replyAsync(sendResponse: (res: unknown) => void, fn: () => Promise<unknown>): true {
  void Promise.resolve().then(fn).then(sendResponse, (err) =>
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  return true;
}

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!raw || typeof raw !== 'object') return false;
  const msg = raw as Partial<RuntimeMessage>;
  if (!('target' in msg) || msg.target !== 'offscreen') return false;

  switch (msg.type) {
    case 'OFFSCREEN_PING': sendResponse({ ok: true, ready: true }); return false;
    case 'OFFSCREEN_TTS_STOP': engine.stop(msg.requestId, sendStatus); sendResponse({ ok: true }); return false;
    case 'OFFSCREEN_TTS_SPEAK': {
      if (typeof msg.requestId !== 'string') return false;
      const { requestId, text, language, speed, voice } = msg;
      if (typeof text !== 'string' || !language || typeof speed !== 'number') {
        sendResponse({ ok: false, error: 'Invalid TTS speak payload.' });
        return false;
      }
      sendResponse({ ok: true });
      void engine.speak({ requestId, text, language, speed, voice }, sendStatus);
      return false;
    }
    case 'OFFSCREEN_TTS_MODEL_UNLOAD':
      return replyAsync(sendResponse, () => engine.unload().then(() => ({ ok: true })));
    case 'OFFSCREEN_JA_FURIGANA':
      return replyAsync(sendResponse, async () => ({ ok: true, segments: await annotateJapaneseFurigana(typeof msg.text === 'string' ? msg.text : '') }));
    default:
      return false;
  }
});
