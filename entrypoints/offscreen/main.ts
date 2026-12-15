import { annotateJapaneseFurigana } from '@/lib/furigana/furigana';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import { SupertonicOffscreenEngine } from '@/lib/tts/supertonicEngine';

const engine = new SupertonicOffscreenEngine();

function sendStatus(
  requestId: string,
  status: 'loading' | 'playing' | 'idle' | 'error',
  error?: string,
): void {
  const message: RuntimeMessage = {
    type: 'OFFSCREEN_TTS_STATUS',
    target: 'background',
    requestId,
    status,
    ...(error ? { error } : {}),
  };

  try {
    void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined);
  } catch {
    // Ignore if background listener is temporarily unavailable.
  }
}

chrome.runtime.onMessage.addListener((rawMessage: unknown, _sender, sendResponse) => {
  if (!rawMessage || typeof rawMessage !== 'object') {
    return false;
  }

  const msg = rawMessage as Partial<RuntimeMessage>;
  if (!('target' in msg) || msg.target !== 'offscreen') {
    return false;
  }

  if (msg.type === 'OFFSCREEN_PING') {
    sendResponse({ ok: true, ready: true });
    return false;
  }

  if (msg.type === 'OFFSCREEN_TTS_STOP') {
    engine.stop(msg.requestId, sendStatus);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'OFFSCREEN_TTS_SPEAK' && typeof msg.requestId === 'string') {
    const { requestId, text, language, speed, voice } = msg;
    if (typeof text !== 'string' || !language || typeof speed !== 'number') {
      sendResponse({ ok: false, error: 'Invalid TTS speak payload.' });
      return false;
    }

    sendResponse({ ok: true });
    void engine.speak({ requestId, text, language, speed, voice }, sendStatus);
    return false;
  }

  if (msg.type === 'OFFSCREEN_TTS_MODEL_UNLOAD') {
    void engine
      .unload()
      .then(() => sendResponse({ ok: true }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  }

  if (msg.type === 'OFFSCREEN_JA_FURIGANA') {
    const text = typeof msg.text === 'string' ? msg.text : '';
    void annotateJapaneseFurigana(text)
      .then((segments) => sendResponse({ ok: true, segments }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  }

  return false;
});
