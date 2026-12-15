import { annotateJapaneseFurigana } from '@/lib/furigana/furigana';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import type { MeloLanguageCode } from '@/lib/tts/languages';
import { MeloOffscreenEngine } from '@/lib/tts/meloEngine';
import {
  type MeloDownloadProgress,
  deleteStoredMeloPackage,
  downloadAndInstallMeloPackage,
  listInstalledPackageCodesFromIdb,
} from '@/lib/tts/packageStore';

const engine = new MeloOffscreenEngine();
const activeDownloads = new Map<MeloLanguageCode, AbortController>();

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

function broadcastPackageProgress(
  progress: MeloDownloadProgress,
  installed?: MeloLanguageCode[],
): void {
  const message: RuntimeMessage = {
    type: 'TTS_PKG_PROGRESS',
    progress,
    ...(installed ? { installed } : {}),
  };
  try {
    void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined);
  } catch {
    // Ignore when no listeners are active.
  }
}

async function startPackageInstall(language: MeloLanguageCode): Promise<void> {
  if (activeDownloads.has(language)) {
    return;
  }

  const controller = new AbortController();
  activeDownloads.set(language, controller);

  try {
    await downloadAndInstallMeloPackage(
      language,
      (progress) => {
        if (progress.phase !== 'installed') {
          broadcastPackageProgress(progress);
        }
      },
      controller.signal,
    );

    const installed = await listInstalledPackageCodesFromIdb();
    broadcastPackageProgress(
      {
        code: language,
        phase: 'installed',
        loaded: 1,
        total: 1,
        ratio: 1,
      },
      installed,
    );
  } catch (err) {
    if (controller.signal.aborted) {
      broadcastPackageProgress({
        code: language,
        phase: 'cancelled',
        loaded: 0,
        total: 0,
        ratio: 0,
      });
    } else {
      const error = err instanceof Error ? err.message : String(err);
      broadcastPackageProgress({
        code: language,
        phase: 'error',
        loaded: 0,
        total: 0,
        ratio: 0,
        error,
      });
    }
  } finally {
    if (activeDownloads.get(language) === controller) {
      activeDownloads.delete(language);
    }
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
    const { requestId, text, language, speed } = msg;
    if (typeof text !== 'string' || !language || typeof speed !== 'number') {
      sendResponse({ ok: false, error: 'Invalid TTS speak payload.' });
      return false;
    }

    sendResponse({ ok: true });
    void engine.speak({ requestId, text, language, speed }, sendStatus);
    return false;
  }

  if (msg.type === 'OFFSCREEN_TTS_PKG_LIST') {
    void listInstalledPackageCodesFromIdb()
      .then((installed) => sendResponse({ ok: true, installed }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  }

  if (msg.type === 'OFFSCREEN_TTS_PKG_INSTALL' && msg.language) {
    sendResponse({ ok: true });
    void startPackageInstall(msg.language);
    return false;
  }

  if (msg.type === 'OFFSCREEN_TTS_PKG_CANCEL' && msg.language) {
    const controller = activeDownloads.get(msg.language);
    if (controller) {
      controller.abort();
      activeDownloads.delete(msg.language);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'OFFSCREEN_TTS_PKG_REMOVE' && msg.language) {
    const lang = msg.language;
    const controller = activeDownloads.get(lang);
    if (controller) {
      controller.abort();
      activeDownloads.delete(lang);
    }
    void (async () => {
      try {
        await engine.unloadLanguage(lang);
        await deleteStoredMeloPackage(lang);
        const installed = await listInstalledPackageCodesFromIdb();
        sendResponse({ ok: true, installed });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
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
