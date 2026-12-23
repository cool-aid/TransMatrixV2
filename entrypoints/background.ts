import { defineBackground } from 'wxt/utils/define-background';
import { SessionCache } from '@/lib/cache';
import { CONTEXT_MENU_ID } from '@/lib/constants';
import { resolveLocale, setActiveUiLanguage, translate } from '@/lib/i18n';
import { initializeSettingsOnInstall, loadSettings, subscribeSettings } from '@/lib/settings';
import {
  listLocalModels,
  streamLocalChatCompletion,
  testLocalConnection,
} from '@/lib/engines/local';
import {
  LOCAL_STREAM_PORT,
  TTS_PORT,
  type JaFuriganaResponse,
  type LocalListModelsResponse,
  type LocalStreamClientMessage,
  type LocalStreamServerMessage,
  type LocalTestConnectionResponse,
  type RuntimeMessage,
  type SessionCacheGetResponse,
  type SessionCacheSetResponse,
  type TtsModelActionResponse,
  type TtsModelStatusResponse,
  type TtsPortClientMessage,
  type TtsPortServerMessage,
} from '@/lib/messaging/protocol';
import {
  isChromeTtsFallbackLanguage,
  isSupertonicLanguage,
} from '@/lib/tts/languages';
import {
  type TtsModelDownloadProgress,
  deleteStoredSupertonicModel,
  downloadAndInstallSupertonicModel,
  isSupertonicModelInstalledInIdb,
  loadTtsModelInstalled,
  saveTtsModelInstalled,
} from '@/lib/tts/packageStore';

const SESSION_CACHE_STORAGE_KEY = 'transmatrix_session_cache_v2';
const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const STANDALONE_TRANSLATOR_PATH = 'translator.html';
const PENDING_TRANSLATION_STORAGE_KEY = 'transmatrix_pending_translation_v1';

const backgroundSessionCache = new SessionCache();
let sessionCacheHydrationPromise: Promise<void> | null = null;
let offscreenCreationPromise: Promise<void> | null = null;
let standaloneTranslatorWindow: { windowId: number; tabId: number } | null = null;

/**
 * Resets tracked standalone translator popup window state (for tests).
 */
export function resetStandaloneTranslatorState(): void {
  standaloneTranslatorWindow = null;
}

interface ActiveTtsSession {
  requestId: string;
  backend: 'supertonic' | 'chrome-tts';
  port: chrome.runtime.Port;
  postStatus: (msg: TtsPortServerMessage) => void;
}

let activeTtsSession: ActiveTtsSession | null = null;
let activeModelDownload: TtsModelDownloadProgress | null = null;
let activeModelDownloadController: AbortController | null = null;

/**
 * Resets background TTS state (for tests).
 */
export function resetTtsBackgroundState(): void {
  activeTtsSession = null;
  offscreenCreationPromise = null;
  activeModelDownload = null;
  if (activeModelDownloadController) {
    activeModelDownloadController.abort();
    activeModelDownloadController = null;
  }
}

function broadcastModelProgress(
  progress: TtsModelDownloadProgress,
  installed?: boolean,
): void {
  const message: RuntimeMessage = {
    type: 'TTS_MODEL_PROGRESS',
    progress,
    ...(installed !== undefined ? { installed } : {}),
  };
  try {
    void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined);
  } catch {
    // Ignore when popup is closed.
  }
}

async function runBackgroundModelInstall(): Promise<void> {
  if (activeModelDownloadController) {
    return;
  }

  const controller = new AbortController();
  activeModelDownloadController = controller;

  // Periodic Chrome API heartbeat prevents MV3 service worker idle termination
  // during long downloads even if network chunks pause briefly.
  const keepaliveTimer = setInterval(() => {
    try {
      chrome.runtime?.getPlatformInfo?.(() => undefined);
    } catch {
      // Ignore outside Chrome runtime.
    }
  }, 20_000);

  try {
    await downloadAndInstallSupertonicModel(
      (progress) => {
        if (progress.phase !== 'installed') {
          activeModelDownload = progress;
          broadcastModelProgress(progress);
        }
      },
      controller.signal,
    );

    const installed = await isSupertonicModelInstalledInIdb();
    activeModelDownload = null;
    await saveTtsModelInstalled(installed).catch(() => undefined);
    broadcastModelProgress(
      {
        phase: 'installed',
        loaded: 1,
        total: 1,
        ratio: 1,
      },
      installed,
    );
  } catch (err) {
    activeModelDownload = null;
    if (controller.signal.aborted) {
      broadcastModelProgress({
        phase: 'cancelled',
        loaded: 0,
        total: 0,
        ratio: 0,
      });
    } else {
      const error = err instanceof Error ? err.message : String(err);
      broadcastModelProgress({
        phase: 'error',
        loaded: 0,
        total: 0,
        ratio: 0,
        error,
      });
    }
  } finally {
    clearInterval(keepaliveTimer);
    if (activeModelDownloadController === controller) {
      activeModelDownloadController = null;
    }
  }
}

/**
 * Ensures the singleton offscreen document for Supertonic 3 audio playback and model storage exists.
 * Serializes concurrent creation calls to prevent Chrome's single-offscreen-document error.
 */
export async function ensureOffscreenDocument(): Promise<void> {
  if (!chrome.offscreen?.createDocument) {
    throw new Error('Offscreen API is unavailable in this browser.');
  }

  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);

  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) {
      return;
    }
  }

  if (offscreenCreationPromise) {
    return offscreenCreationPromise;
  }

  offscreenCreationPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ['AUDIO_PLAYBACK' as chrome.offscreen.Reason],
        justification: 'Run Supertonic 3 text-to-speech synthesis, audio playback, and model storage.',
      });
    } catch (err) {
      const msg = getErrorMessage(err);
      // Ignore harmless race if an offscreen document already exists.
      if (!/only a single offscreen document/i.test(msg)) {
        throw err;
      }
    } finally {
      offscreenCreationPromise = null;
    }
  })();

  return offscreenCreationPromise;
}

const OFFSCREEN_READY_MAX_ATTEMPTS = 40;
const OFFSCREEN_READY_DELAY_MS = 50;

/**
 * Ensures the offscreen document is created AND its module script has registered
 * its `chrome.runtime.onMessage` listener, then delivers `message` and returns its response.
 * Prevents the MV3 race where `createDocument()` resolves before `<script type="module">` runs.
 */
async function sendToOffscreen<T extends { ok?: boolean }>(message: RuntimeMessage): Promise<T> {
  await ensureOffscreenDocument();

  let lastError: unknown;
  for (let attempt = 0; attempt < OFFSCREEN_READY_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = (await chrome.runtime.sendMessage(message)) as T | undefined;
      if (response && typeof response === 'object' && 'ok' in response) {
        return response;
      }
      lastError = new Error('Offscreen audio engine did not acknowledge the message.');
    } catch (err) {
      lastError = err;
    }

    if (attempt < OFFSCREEN_READY_MAX_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, OFFSCREEN_READY_DELAY_MS));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Offscreen audio engine failed to initialize.');
}

/**
 * Clears the background in-memory session cache and resets hydration state (for tests).
 */
export function resetBackgroundSessionCache(): void {
  backgroundSessionCache.clear();
  sessionCacheHydrationPromise = null;
}

async function ensureSessionCacheHydrated(): Promise<void> {
  if (sessionCacheHydrationPromise) {
    return sessionCacheHydrationPromise;
  }

  sessionCacheHydrationPromise = (async () => {
    try {
      const sessionStorage = chrome.storage?.session;
      if (!sessionStorage?.get) {
        return;
      }
      const stored = await sessionStorage.get(SESSION_CACHE_STORAGE_KEY);
      const rawSnapshot = stored?.[SESSION_CACHE_STORAGE_KEY];
      if (rawSnapshot !== undefined) {
        backgroundSessionCache.loadSnapshot(rawSnapshot);
      }
    } catch {
      // Ignore chrome.storage.session errors; in-memory SessionCache still operates.
    }
  })();

  return sessionCacheHydrationPromise;
}

function mirrorSessionCacheToStorage(): void {
  try {
    const sessionStorage = chrome.storage?.session;
    if (!sessionStorage?.set) {
      return;
    }
    void Promise.resolve(
      sessionStorage.set({
        [SESSION_CACHE_STORAGE_KEY]: backgroundSessionCache.entriesSnapshot(),
      }),
    ).catch(() => undefined);
  } catch {
    // Ignore chrome.storage.session write errors.
  }
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Updates the selection context menu title to match `uiLanguage` (or the browser UI language).
 */
export function updateContextMenuTitle(uiLanguage?: unknown): void {
  const locale = setActiveUiLanguage(uiLanguage);
  if (!chrome.contextMenus?.update) return;
  try {
    chrome.contextMenus.update(
      CONTEXT_MENU_ID,
      { title: translate(locale, 'contextMenuTranslate') },
      () => {
        void chrome.runtime?.lastError;
      },
    );
  } catch {
    // Ignore errors when the menu has not been created yet or in restricted environments.
  }
}

async function refreshContextMenuTitleFromStorage(): Promise<void> {
  try {
    const settings = await loadSettings();
    updateContextMenuTitle(settings.uiLanguage);
  } catch {
    // Keep the browser-locale fallback title if storage read fails.
  }
}

/**
 * Registers the localized "Translate with TransMatrix" selection context menu item safely.
 */
export function registerContextMenu(uiLanguage?: unknown): void {
  const locale = uiLanguage !== undefined ? resolveLocale(uiLanguage) : resolveLocale('auto');
  if (!chrome.contextMenus?.create) return;
  try {
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: translate(locale, 'contextMenuTranslate'),
        contexts: ['selection'],
      },
      () => {
        // Consume duplicate-id runtime.lastError on service worker restart.
        void chrome.runtime?.lastError;
      },
    );
  } catch {
    // Ignore errors in restricted browser environments.
  }
}

/**
 * Handles extension install/update lifecycle events.
 * Delegates to `initializeSettingsOnInstall` for default seeding and v1->v2 migration.
 */
export async function handleInstalled(
  details: chrome.runtime.InstalledDetails,
): Promise<void> {
  registerContextMenu();

  try {
    const settings = await initializeSettingsOnInstall(details.reason);
    const resolved = resolveLocale(settings.uiLanguage);
    setActiveUiLanguage(settings.uiLanguage);
    if (resolved !== resolveLocale('auto')) {
      updateContextMenuTitle(settings.uiLanguage);
    }
  } catch {
    // Ignore storage failures during install hook so context menu remains active.
  }
}

async function openStandaloneTranslator(text: string): Promise<void> {
  const message: RuntimeMessage = {
    type: 'TRANSLATE_SELECTION',
    text,
  };

  try {
    await chrome.storage?.session?.set?.({
      [PENDING_TRANSLATION_STORAGE_KEY]: text,
    });
  } catch {
    // Ignore session storage errors; URL query param still carries short selections.
  }

  if (standaloneTranslatorWindow && chrome.tabs?.sendMessage && chrome.windows?.update) {
    try {
      await chrome.tabs.sendMessage(standaloneTranslatorWindow.tabId, message);
      await chrome.windows.update(standaloneTranslatorWindow.windowId, { focused: true });
      return;
    } catch {
      standaloneTranslatorWindow = null;
    }
  }

  if (!chrome.windows?.create || !chrome.runtime?.getURL) {
    return;
  }

  try {
    const baseUrl = chrome.runtime.getURL(STANDALONE_TRANSLATOR_PATH);
    const url =
      text.length <= 1500 ? `${baseUrl}?text=${encodeURIComponent(text)}` : baseUrl;
    const created = await chrome.windows.create({
      url,
      type: 'popup',
      width: 460,
      height: 560,
      focused: true,
    });
    const windowId = created?.id;
    const tabId = created?.tabs?.[0]?.id;
    if (typeof windowId === 'number' && typeof tabId === 'number') {
      standaloneTranslatorWindow = { windowId, tabId };
    }
  } catch {
    // Ignore popup creation failures in restricted browser environments.
  }
}

async function sendSelectionToTab(
  tabId: number,
  message: RuntimeMessage,
  frameId?: number,
): Promise<boolean> {
  if (!chrome.tabs?.sendMessage) {
    return false;
  }

  try {
    if (typeof frameId === 'number') {
      await chrome.tabs.sendMessage(tabId, message, { frameId });
    } else {
      await chrome.tabs.sendMessage(tabId, message);
    }
    return true;
  } catch {
    // When selection came from an embedded frame without a content script (such as
    // Chrome's built-in PDFium viewer iframe), fall back to the top-level document (frameId 0).
    if (typeof frameId === 'number' && frameId !== 0) {
      try {
        await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

/**
 * Dispatches context menu selection clicks to the active tab's content script,
 * falling back to the top frame (for Chrome's built-in PDF viewer) and finally
 * to a standalone TransMatrix popup window (for local `file://` PDFs or restricted pages).
 */
export function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): void {
  if (info.menuItemId !== CONTEXT_MENU_ID) return;
  if (typeof info.selectionText !== 'string' || info.selectionText.trim().length === 0) return;

  const text = info.selectionText;
  const message: RuntimeMessage = {
    type: 'TRANSLATE_SELECTION',
    text,
  };

  if (typeof tab?.id !== 'number') {
    void openStandaloneTranslator(text);
    return;
  }

  void sendSelectionToTab(tab.id, message, info.frameId).then((delivered) => {
    if (!delivered) {
      return openStandaloneTranslator(text);
    }
    return undefined;
  });
}

/**
 * Handles one-shot runtime messages from popup and content scripts for local server calls.
 * Returns `true` when sending an asynchronous response.
 */
export function handleRuntimeMessage(
  message: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
): boolean {
  if (!message || typeof message !== 'object' || !('type' in message)) {
    return false;
  }

  const msg = message as RuntimeMessage;

  switch (msg.type) {
    case 'LOCAL_LIST_MODELS': {
      void listLocalModels(msg.serverUrl)
        .then((models): LocalListModelsResponse => ({ ok: true, models }))
        .catch((err): LocalListModelsResponse => ({ ok: false, error: getErrorMessage(err) }))
        .then(sendResponse);
      return true;
    }

    case 'LOCAL_TEST_CONNECTION': {
      void testLocalConnection(msg.serverUrl, msg.preferredModel)
        .catch(
          (err): LocalTestConnectionResponse => ({
            ok: false,
            reachable: false,
            models: [],
            selectedModel: null,
            modelLoaded: false,
            error: getErrorMessage(err),
          }),
        )
        .then(sendResponse);
      return true;
    }

    case 'SESSION_CACHE_GET': {
      void ensureSessionCacheHydrated()
        .then((): SessionCacheGetResponse => {
          const entry =
            typeof msg.key === 'string' && msg.key.length > 0
              ? (backgroundSessionCache.get(msg.key) ?? null)
              : null;
          return { ok: true, entry };
        })
        .catch((err): SessionCacheGetResponse => ({ ok: false, error: getErrorMessage(err) }))
        .then(sendResponse);
      return true;
    }

    case 'SESSION_CACHE_SET': {
      void ensureSessionCacheHydrated()
        .then((): SessionCacheSetResponse => {
          if (typeof msg.key === 'string' && msg.key.length > 0 && msg.entry) {
            backgroundSessionCache.set(msg.key, msg.entry);
            mirrorSessionCacheToStorage();
          }
          return { ok: true };
        })
        .catch((err): SessionCacheSetResponse => ({ ok: false, error: getErrorMessage(err) }))
        .then(sendResponse);
      return true;
    }

    case 'OFFSCREEN_TTS_STATUS': {
      if (msg.target === 'background' && activeTtsSession?.requestId === msg.requestId) {
        activeTtsSession.postStatus({
          type: 'status',
          requestId: msg.requestId,
          status: msg.status,
          ...(msg.error ? { error: msg.error } : {}),
        });
        if (msg.status === 'idle' || msg.status === 'error') {
          activeTtsSession = null;
        }
      }
      return false;
    }

    case 'TTS_MODEL_STATUS': {
      void (async (): Promise<TtsModelStatusResponse> => {
        try {
          const installed = await loadTtsModelInstalled();
          return { ok: true, installed, download: activeModelDownload };
        } catch (err) {
          return { ok: false, error: getErrorMessage(err) };
        }
      })().then(sendResponse);
      return true;
    }

    case 'TTS_MODEL_INSTALL': {
      if (!activeModelDownloadController) {
        activeModelDownload = {
          phase: 'downloading',
          loaded: 0,
          total: 0,
          ratio: 0,
          currentFile: 'Starting download',
        };
        void runBackgroundModelInstall();
      }
      sendResponse({ ok: true } satisfies TtsModelActionResponse);
      return false;
    }

    case 'TTS_MODEL_CANCEL': {
      activeModelDownload = null;
      if (activeModelDownloadController) {
        activeModelDownloadController.abort();
        activeModelDownloadController = null;
      }
      sendResponse({ ok: true } satisfies TtsModelActionResponse);
      return false;
    }

    case 'TTS_MODEL_REMOVE': {
      activeModelDownload = null;
      if (activeModelDownloadController) {
        activeModelDownloadController.abort();
        activeModelDownloadController = null;
      }
      void (async (): Promise<TtsModelActionResponse> => {
        try {
          try {
            await chrome.runtime.sendMessage({
              type: 'OFFSCREEN_TTS_MODEL_UNLOAD',
              target: 'offscreen',
            } satisfies RuntimeMessage);
          } catch {
            // Offscreen document may not be open; safe to ignore.
          }
          await deleteStoredSupertonicModel();
          const installed = await isSupertonicModelInstalledInIdb();
          await saveTtsModelInstalled(installed);
          return { ok: true, installed };
        } catch (err) {
          return { ok: false, error: getErrorMessage(err) };
        }
      })().then(sendResponse);
      return true;
    }

    case 'JA_FURIGANA': {
      const { text } = msg;
      void (async (): Promise<JaFuriganaResponse> => {
        try {
          if (typeof text !== 'string' || text.length === 0) {
            return { ok: true, segments: [] };
          }
          const response = await sendToOffscreen<JaFuriganaResponse>({
            type: 'OFFSCREEN_JA_FURIGANA',
            target: 'offscreen',
            text,
          });
          if (!response.ok) {
            return { ok: false, error: response.error ?? 'Failed to generate Japanese furigana.' };
          }
          return { ok: true, segments: response.segments };
        } catch (err) {
          return { ok: false, error: getErrorMessage(err) };
        }
      })().then(sendResponse);
      return true;
    }

    default:
      return false;
  }
}

/**
 * Handles streaming `LOCAL_STREAM_PORT` connections with per-requestId AbortControllers.
 */
export function handleStreamPort(port: chrome.runtime.Port): void {
  if (port.name !== LOCAL_STREAM_PORT) return;

  const controllers = new Map<string, AbortController>();
  let disconnected = false;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

  // Periodic Chrome API heartbeat prevents MV3 service worker 30s idle termination
  // during long local model prefill or thinking phases (e.g. grammar explanations).
  const ensureKeepalive = (): void => {
    if (keepaliveTimer !== null || controllers.size === 0 || disconnected) return;
    keepaliveTimer = setInterval(() => {
      if (controllers.size === 0 || disconnected) {
        stopKeepalive();
        return;
      }
      try {
        chrome.runtime?.getPlatformInfo?.(() => undefined);
      } catch {
        // Ignore outside Chrome runtime.
      }
    }, 20_000);
  };

  const stopKeepalive = (): void => {
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  };

  const safePost = (msg: LocalStreamServerMessage): void => {
    if (disconnected) return;
    try {
      port.postMessage(msg);
    } catch {
      disconnected = true;
    }
  };

  const onMessage = (rawMsg: unknown): void => {
    if (!rawMsg || typeof rawMsg !== 'object' || !('type' in rawMsg)) return;
    const msg = rawMsg as LocalStreamClientMessage;

    if (msg.type === 'abort') {
      const controller = controllers.get(msg.requestId);
      if (controller) {
        controller.abort();
        controllers.delete(msg.requestId);
      }
      if (controllers.size === 0) {
        stopKeepalive();
      }
      return;
    }

    if (msg.type === 'start') {
      const { payload } = msg;
      const { requestId } = payload;

      const previous = controllers.get(requestId);
      if (previous) {
        previous.abort();
      }

      const controller = new AbortController();
      controllers.set(requestId, controller);
      ensureKeepalive();

      void (async () => {
        try {
          await streamLocalChatCompletion(
            payload,
            {
              onThinking: (active) => {
                safePost({ type: 'thinking', requestId, active });
              },
              onDelta: (text) => {
                safePost({ type: 'delta', requestId, text });
              },
              onDone: (content) => {
                safePost({ type: 'done', requestId, content });
              },
              onError: (error) => {
                safePost({ type: 'error', requestId, error });
              },
            },
            controller.signal,
          );
        } catch (err) {
          safePost({ type: 'error', requestId, error: getErrorMessage(err) });
        } finally {
          if (controllers.get(requestId) === controller) {
            controllers.delete(requestId);
          }
          if (controllers.size === 0) {
            stopKeepalive();
          }
        }
      })();
    }
  };

  const onDisconnect = (): void => {
    disconnected = true;
    stopKeepalive();
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
  };

  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(onDisconnect);
}

const PREFERRED_FEMALE_ZH_VOICE_RE =
  /ting-?ting|google\s*普通话|xiaoxiao|xiaoyi|huihui|yaoyao|lili|mei-?jia|sin-?ji|yating|hanhan|hsiaochen|hsiaoyu|female|女/i;

const TOP_FEMALE_ZH_VOICE_RE = /ting-?ting|google\s*普通话|xiaoxiao/i;

const NON_PREFERRED_ZH_VOICE_RE =
  /\b(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|kangkang|yunxi|yunjian|yunyang|zhiwei|danny|male)\b|男/i;

export function pickChineseChromeTtsVoice(
  voices: chrome.tts.TtsVoice[],
): chrome.tts.TtsVoice | null {
  if (!voices.length) return null;
  const normalize = (lang?: string) => (lang ?? '').toLowerCase().replace(/_/g, '-');
  const chineseVoices = voices.filter((v) => normalize(v.lang).startsWith('zh'));
  if (!chineseVoices.length) return null;

  let bestVoice: chrome.tts.TtsVoice | null = null;
  let bestScore = -Infinity;

  for (const voice of chineseVoices) {
    const lang = normalize(voice.lang);
    const name = voice.voiceName ?? '';
    const gender = (voice as { gender?: string }).gender?.toLowerCase();
    let score = 0;

    if (lang === 'zh-cn' || lang.startsWith('zh-cn') || lang.startsWith('zh-hans')) {
      score += 30;
    } else {
      score += 10;
    }

    if (gender === 'female') {
      score += 80;
    } else if (gender === 'male') {
      score -= 100;
    }

    if (PREFERRED_FEMALE_ZH_VOICE_RE.test(name)) {
      score += 100;
      if (TOP_FEMALE_ZH_VOICE_RE.test(name)) {
        score += 20;
      }
    } else if (NON_PREFERRED_ZH_VOICE_RE.test(name)) {
      score -= 100;
    }

    if (score > bestScore) {
      bestScore = score;
      bestVoice = voice;
    }
  }

  return bestVoice;
}

async function getChromeTtsVoices(): Promise<chrome.tts.TtsVoice[]> {
  try {
    if (typeof chrome.tts?.getVoices !== 'function') {
      return [];
    }
    const voices = await chrome.tts.getVoices();
    return Array.isArray(voices) ? voices : [];
  } catch {
    return [];
  }
}

function stopChromeTts(): void {
  try {
    chrome.tts?.stop?.();
  } catch {
    // Ignore if chrome.tts is unavailable.
  }
}

/**
 * Handles `TTS_PORT` connections from content scripts, coordinating the singleton
 * offscreen Supertonic 3 document and `chrome.tts` fallback so only one utterance
 * plays across all tabs.
 */
export function handleTtsPort(port: chrome.runtime.Port): void {
  if (port.name !== TTS_PORT) return;

  let disconnected = false;

  const safePost = (msg: TtsPortServerMessage): void => {
    if (disconnected) return;
    try {
      port.postMessage(msg);
    } catch {
      disconnected = true;
    }
  };

  const sendStopToOffscreen = (requestId?: string): void => {
    const stopMessage: RuntimeMessage = {
      type: 'OFFSCREEN_TTS_STOP',
      target: 'offscreen',
      ...(requestId ? { requestId } : {}),
    };
    try {
      void Promise.resolve(chrome.runtime.sendMessage(stopMessage)).catch(() => undefined);
    } catch {
      // Ignore if offscreen document is not open.
    }
  };

  const stopSessionBackend = (session: ActiveTtsSession): void => {
    if (session.backend === 'chrome-tts') {
      stopChromeTts();
    } else {
      sendStopToOffscreen(session.requestId);
    }
  };

  const onMessage = (rawMsg: unknown): void => {
    if (!rawMsg || typeof rawMsg !== 'object' || !('type' in rawMsg)) return;
    const msg = rawMsg as TtsPortClientMessage;

    if (msg.type === 'stop') {
      if (
        activeTtsSession &&
        activeTtsSession.port === port &&
        (!msg.requestId || activeTtsSession.requestId === msg.requestId)
      ) {
        const stopped = activeTtsSession;
        activeTtsSession = null;
        stopSessionBackend(stopped);
      }
      return;
    }

    if (msg.type === 'speak') {
      const { requestId, text, language, speed, voice } = msg;
      const isChromeTts = isChromeTtsFallbackLanguage(language);

      if (!isChromeTts && !isSupertonicLanguage(language)) {
        safePost({
          type: 'status',
          requestId,
          status: 'error',
          error: `Unsupported TTS language: ${String(language)}`,
        });
        return;
      }

      const backend: ActiveTtsSession['backend'] = isChromeTts ? 'chrome-tts' : 'supertonic';

      if (activeTtsSession && activeTtsSession.requestId !== requestId) {
        const previous = activeTtsSession;
        activeTtsSession = null;
        if (previous.backend === 'chrome-tts' || previous.backend !== backend) {
          stopSessionBackend(previous);
        }
        previous.postStatus({
          type: 'status',
          requestId: previous.requestId,
          status: 'idle',
        });
      }

      const session: ActiveTtsSession = {
        requestId,
        backend,
        port,
        postStatus: safePost,
      };
      activeTtsSession = session;

      if (backend === 'chrome-tts') {
        void (async () => {
          try {
            if (disconnected || activeTtsSession !== session) {
              return;
            }
            if (typeof chrome.tts?.speak !== 'function') {
              activeTtsSession = null;
              safePost({
                type: 'status',
                requestId,
                status: 'error',
                error: 'Chrome TTS API is unavailable.',
              });
              return;
            }

            const voices = await getChromeTtsVoices();
            if (disconnected || activeTtsSession !== session) {
              return;
            }

            const zhVoice = pickChineseChromeTtsVoice(voices);
            const options: chrome.tts.TtsOptions = {
              lang: zhVoice?.lang || 'zh-CN',
              rate: speed,
              enqueue: false,
              desiredEventTypes: ['start', 'end', 'interrupted', 'cancelled', 'error'],
              onEvent: (event: chrome.tts.TtsEvent) => {
                if (activeTtsSession !== session) return;
                if (event.type === 'start') {
                  safePost({ type: 'status', requestId, status: 'playing' });
                } else if (
                  event.type === 'end' ||
                  event.type === 'interrupted' ||
                  event.type === 'cancelled'
                ) {
                  activeTtsSession = null;
                  safePost({ type: 'status', requestId, status: 'idle' });
                } else if (event.type === 'error') {
                  activeTtsSession = null;
                  safePost({
                    type: 'status',
                    requestId,
                    status: 'error',
                    error: event.errorMessage || 'Chrome TTS playback failed.',
                  });
                }
              },
            };
            if (zhVoice?.voiceName) {
              options.voiceName = zhVoice.voiceName;
            }

            await chrome.tts.speak(text, options);
          } catch (err) {
            if (activeTtsSession === session) {
              activeTtsSession = null;
              safePost({
                type: 'status',
                requestId,
                status: 'error',
                error: getErrorMessage(err),
              });
            }
          }
        })();
        return;
      }

      if (!isSupertonicLanguage(language)) {
        return;
      }

      void (async () => {
        try {
          if (disconnected || activeTtsSession !== session) {
            return;
          }
          const speakMessage: RuntimeMessage = {
            type: 'OFFSCREEN_TTS_SPEAK',
            target: 'offscreen',
            requestId,
            text,
            language,
            speed,
            ...(voice ? { voice } : {}),
          };
          const response = await sendToOffscreen<{ ok?: boolean; error?: string }>(speakMessage);
          if (response.ok === false && activeTtsSession === session) {
            activeTtsSession = null;
            safePost({
              type: 'status',
              requestId,
              status: 'error',
              error: response.error ?? 'Audio synthesis failed.',
            });
          }
        } catch (err) {
          if (activeTtsSession === session) {
            activeTtsSession = null;
            safePost({
              type: 'status',
              requestId,
              status: 'error',
              error: getErrorMessage(err),
            });
          }
        }
      })();
    }
  };

  const onDisconnect = (): void => {
    disconnected = true;
    if (activeTtsSession?.port === port) {
      const stopped = activeTtsSession;
      activeTtsSession = null;
      stopSessionBackend(stopped);
    }
  };

  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(onDisconnect);
}

/**
 * Registers all background service worker event listeners.
 */
export function setupBackground(): void {
  chrome.runtime.onInstalled.addListener((details) => {
    void handleInstalled(details);
  });

  chrome.runtime.onStartup?.addListener(() => {
    registerContextMenu();
    void refreshContextMenuTitleFromStorage();
  });

  if (typeof chrome.storage?.onChanged?.addListener === 'function') {
    subscribeSettings((updated) => {
      updateContextMenuTitle(updated.uiLanguage);
    });
  }

  void refreshContextMenuTitleFromStorage();

  chrome.contextMenus.onClicked.addListener(handleContextMenuClick);
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.runtime.onConnect.addListener((port) => {
    handleStreamPort(port);
    handleTtsPort(port);
  });
}

export default defineBackground(() => {
  setupBackground();
});
