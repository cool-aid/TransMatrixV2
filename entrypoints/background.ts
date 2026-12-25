import { defineBackground } from 'wxt/utils/define-background';
import { SessionCache } from '@/lib/cache';
import { CONTEXT_MENU_ID, PENDING_TRANSLATION_STORAGE_KEY } from '@/lib/constants';
import { listLocalModels, streamLocalChatCompletion, testLocalConnection } from '@/lib/engines/local';
import { resolveLocale, setActiveUiLanguage, translate } from '@/lib/i18n';
import {
  LOCAL_STREAM_PORT, TTS_PORT,
  type JaFuriganaResponse, type LocalStreamClientMessage, type LocalStreamServerMessage,
  type RuntimeMessage, type TtsPortClientMessage, type TtsPortServerMessage,
} from '@/lib/messaging/protocol';
import { initializeSettingsOnInstall, loadSettings, subscribeSettings } from '@/lib/settings';
import { isChromeTtsFallbackLanguage, isSupertonicLanguage } from '@/lib/tts/languages';
import {
  type TtsModelDownloadProgress, deleteStoredSupertonicModel, downloadAndInstallSupertonicModel,
  isSupertonicModelInstalledInIdb, loadTtsModelInstalled, saveTtsModelInstalled,
} from '@/lib/tts/packageStore';

const SESSION_CACHE_STORAGE_KEY = 'transmatrix_session_cache_v2';
const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const STANDALONE_TRANSLATOR_PATH = 'translator.html';

interface ActiveTtsSession {
  requestId: string;
  backend: 'supertonic' | 'chrome-tts';
  port: chrome.runtime.Port;
  postStatus: (msg: TtsPortServerMessage) => void;
}

const backgroundSessionCache = new SessionCache();
let sessionCacheHydrationPromise: Promise<void> | null = null;
let offscreenCreationPromise: Promise<void> | null = null;
let standaloneTranslatorWindow: { windowId: number; tabId: number } | null = null;
let activeTtsSession: ActiveTtsSession | null = null;
let activeModelDownload: TtsModelDownloadProgress | null = null;
let activeModelDownloadController: AbortController | null = null;

const getErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function fireAndForgetMessage(message: RuntimeMessage): void {
  try { void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined); } catch {}
}

function abortActiveDownload(): void {
  activeModelDownload = null;
  if (activeModelDownloadController) {
    activeModelDownloadController.abort();
    activeModelDownloadController = null;
  }
}

function startKeepalive(shouldContinue?: () => boolean): () => void {
  const timer = setInterval(() => {
    if (shouldContinue && !shouldContinue()) { clearInterval(timer); return; }
    try { chrome.runtime?.getPlatformInfo?.(() => undefined); } catch {}
  }, 20_000);
  return () => clearInterval(timer);
}

function safePost(port: chrome.runtime.Port, msg: LocalStreamServerMessage | TtsPortServerMessage): boolean {
  try { port.postMessage(msg); return true; } catch { return false; }
}

function replyAsync(
  sendResponse: (response: unknown) => void,
  fn: () => Promise<unknown>,
  onError: (err: unknown) => unknown = (err) => ({ ok: false, error: getErrorMessage(err) }),
): true {
  void Promise.resolve().then(fn).then(sendResponse, (err) => sendResponse(onError(err)));
  return true;
}

export function resetStandaloneTranslatorState(): void { standaloneTranslatorWindow = null; }
export function resetBackgroundSessionCache(): void {
  backgroundSessionCache.clear();
  sessionCacheHydrationPromise = null;
}
export function resetTtsBackgroundState(): void {
  activeTtsSession = null;
  offscreenCreationPromise = null;
  abortActiveDownload();
}

function broadcastModelProgress(progress: TtsModelDownloadProgress, installed?: boolean): void {
  fireAndForgetMessage({ type: 'TTS_MODEL_PROGRESS', progress, ...(installed !== undefined ? { installed } : {}) });
}

async function runBackgroundModelInstall(): Promise<void> {
  if (activeModelDownloadController) return;
  const controller = new AbortController();
  activeModelDownloadController = controller;
  const stopKeepalive = startKeepalive();
  try {
    await downloadAndInstallSupertonicModel((progress) => {
      if (progress.phase !== 'installed') {
        activeModelDownload = progress;
        broadcastModelProgress(progress);
      }
    }, controller.signal);
    const installed = await isSupertonicModelInstalledInIdb();
    activeModelDownload = null;
    await saveTtsModelInstalled(installed).catch(() => undefined);
    broadcastModelProgress({ phase: 'installed', loaded: 1, total: 1, ratio: 1 }, installed);
  } catch (err) {
    activeModelDownload = null;
    broadcastModelProgress(
      controller.signal.aborted
        ? { phase: 'cancelled', loaded: 0, total: 0, ratio: 0 }
        : { phase: 'error', loaded: 0, total: 0, ratio: 0, error: getErrorMessage(err) },
    );
  } finally {
    stopKeepalive();
    if (activeModelDownloadController === controller) activeModelDownloadController = null;
  }
}

export async function ensureOffscreenDocument(): Promise<void> {
  if (!chrome.offscreen?.createDocument) throw new Error('Offscreen API is unavailable in this browser.');
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) return;
  }
  if (offscreenCreationPromise) return offscreenCreationPromise;
  offscreenCreationPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ['AUDIO_PLAYBACK' as chrome.offscreen.Reason],
        justification: 'Run Supertonic 3 text-to-speech synthesis, audio playback, and model storage.',
      });
    } catch (err) {
      if (!/only a single offscreen document/i.test(getErrorMessage(err))) throw err;
    } finally {
      offscreenCreationPromise = null;
    }
  })();
  return offscreenCreationPromise;
}

async function sendToOffscreen<T extends { ok?: boolean }>(message: RuntimeMessage): Promise<T> {
  await ensureOffscreenDocument();
  let lastError: unknown;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = (await chrome.runtime.sendMessage(message)) as T | undefined;
      if (response && typeof response === 'object' && 'ok' in response) return response;
      lastError = new Error('Offscreen audio engine did not acknowledge the message.');
    } catch (err) {
      lastError = err;
    }
    if (attempt < 39) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw lastError instanceof Error ? lastError : new Error('Offscreen audio engine failed to initialize.');
}

async function ensureSessionCacheHydrated(): Promise<void> {
  if (sessionCacheHydrationPromise) return sessionCacheHydrationPromise;
  sessionCacheHydrationPromise = (async () => {
    try {
      const stored = await chrome.storage?.session?.get?.(SESSION_CACHE_STORAGE_KEY);
      if (stored?.[SESSION_CACHE_STORAGE_KEY] !== undefined) backgroundSessionCache.loadSnapshot(stored[SESSION_CACHE_STORAGE_KEY]);
    } catch {}
  })();
  return sessionCacheHydrationPromise;
}

function mirrorSessionCacheToStorage(): void {
  try {
    const sessionStorage = chrome.storage?.session;
    if (!sessionStorage?.set) return;
    void Promise.resolve(sessionStorage.set({ [SESSION_CACHE_STORAGE_KEY]: backgroundSessionCache.entriesSnapshot() })).catch(() => undefined);
  } catch {}
}

export function updateContextMenuTitle(uiLanguage?: unknown): void {
  const locale = setActiveUiLanguage(uiLanguage);
  if (!chrome.contextMenus?.update) return;
  try {
    chrome.contextMenus.update(CONTEXT_MENU_ID, { title: translate(locale, 'contextMenuTranslate') }, () => {
      void chrome.runtime?.lastError;
    });
  } catch {}
}

async function refreshContextMenuTitleFromStorage(): Promise<void> {
  try { updateContextMenuTitle((await loadSettings()).uiLanguage); } catch {}
}

export function registerContextMenu(uiLanguage?: unknown): void {
  const locale = uiLanguage !== undefined ? resolveLocale(uiLanguage) : resolveLocale('auto');
  if (!chrome.contextMenus?.create) return;
  try {
    chrome.contextMenus.create(
      { id: CONTEXT_MENU_ID, title: translate(locale, 'contextMenuTranslate'), contexts: ['selection'] },
      () => { void chrome.runtime?.lastError; },
    );
  } catch {}
}

export async function handleInstalled(details: chrome.runtime.InstalledDetails): Promise<void> {
  registerContextMenu();
  try {
    const settings = await initializeSettingsOnInstall(details.reason);
    const resolved = resolveLocale(settings.uiLanguage);
    setActiveUiLanguage(settings.uiLanguage);
    if (resolved !== resolveLocale('auto')) updateContextMenuTitle(settings.uiLanguage);
  } catch {}
}

async function openStandaloneTranslator(text: string): Promise<void> {
  const message: RuntimeMessage = { type: 'TRANSLATE_SELECTION', text };
  try { await chrome.storage?.session?.set?.({ [PENDING_TRANSLATION_STORAGE_KEY]: text }); } catch {}

  if (standaloneTranslatorWindow && chrome.tabs?.sendMessage && chrome.windows?.update) {
    try {
      await chrome.tabs.sendMessage(standaloneTranslatorWindow.tabId, message);
      await chrome.windows.update(standaloneTranslatorWindow.windowId, { focused: true });
      return;
    } catch {
      standaloneTranslatorWindow = null;
    }
  }
  if (!chrome.windows?.create || !chrome.runtime?.getURL) return;
  try {
    const baseUrl = chrome.runtime.getURL(STANDALONE_TRANSLATOR_PATH);
    const url = text.length <= 1500 ? `${baseUrl}?text=${encodeURIComponent(text)}` : baseUrl;
    const created = await chrome.windows.create({ url, type: 'popup', width: 460, height: 560, focused: true });
    const windowId = created?.id;
    const tabId = created?.tabs?.[0]?.id;
    if (typeof windowId === 'number' && typeof tabId === 'number') standaloneTranslatorWindow = { windowId, tabId };
  } catch {}
}

async function sendSelectionToTab(tabId: number, message: RuntimeMessage, frameId?: number): Promise<boolean> {
  if (!chrome.tabs?.sendMessage) return false;
  try {
    await (typeof frameId === 'number' ? chrome.tabs.sendMessage(tabId, message, { frameId }) : chrome.tabs.sendMessage(tabId, message));
    return true;
  } catch {
    if (typeof frameId === 'number' && frameId !== 0) {
      try { await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }); return true; } catch { return false; }
    }
    return false;
  }
}

export function handleContextMenuClick(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void {
  if (info.menuItemId !== CONTEXT_MENU_ID) return;
  if (typeof info.selectionText !== 'string' || info.selectionText.trim().length === 0) return;
  const text = info.selectionText;
  const message: RuntimeMessage = { type: 'TRANSLATE_SELECTION', text };
  if (typeof tab?.id !== 'number') { void openStandaloneTranslator(text); return; }
  void sendSelectionToTab(tab.id, message, info.frameId).then((delivered) => (delivered ? undefined : openStandaloneTranslator(text)));
}

export function handleRuntimeMessage(
  message: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
): boolean {
  if (!message || typeof message !== 'object' || !('type' in message)) return false;
  const msg = message as RuntimeMessage;

  switch (msg.type) {
    case 'LOCAL_LIST_MODELS':
      return replyAsync(sendResponse, async () => ({ ok: true, models: await listLocalModels(msg.serverUrl) }));
    case 'LOCAL_TEST_CONNECTION':
      return replyAsync(
        sendResponse,
        () => testLocalConnection(msg.serverUrl, msg.preferredModel),
        (err) => ({ ok: false, reachable: false, models: [], selectedModel: null, modelLoaded: false, error: getErrorMessage(err) }),
      );
    case 'SESSION_CACHE_GET':
      return replyAsync(sendResponse, async () => {
        await ensureSessionCacheHydrated();
        return { ok: true, entry: typeof msg.key === 'string' && msg.key.length > 0 ? (backgroundSessionCache.get(msg.key) ?? null) : null };
      });
    case 'SESSION_CACHE_SET':
      return replyAsync(sendResponse, async () => {
        await ensureSessionCacheHydrated();
        if (typeof msg.key === 'string' && msg.key.length > 0 && msg.entry) {
          backgroundSessionCache.set(msg.key, msg.entry);
          mirrorSessionCacheToStorage();
        }
        return { ok: true };
      });
    case 'OFFSCREEN_TTS_STATUS':
      if (msg.target === 'background' && activeTtsSession?.requestId === msg.requestId) {
        activeTtsSession.postStatus({ type: 'status', requestId: msg.requestId, status: msg.status, ...(msg.error ? { error: msg.error } : {}) });
        if (msg.status === 'idle' || msg.status === 'error') activeTtsSession = null;
      }
      return false;
    case 'TTS_MODEL_STATUS':
      return replyAsync(sendResponse, async () => ({ ok: true, installed: await loadTtsModelInstalled(), download: activeModelDownload }));
    case 'TTS_MODEL_INSTALL':
      if (!activeModelDownloadController) {
        activeModelDownload = { phase: 'downloading', loaded: 0, total: 0, ratio: 0, currentFile: 'Starting download' };
        void runBackgroundModelInstall();
      }
      sendResponse({ ok: true });
      return false;
    case 'TTS_MODEL_CANCEL':
      abortActiveDownload();
      sendResponse({ ok: true });
      return false;
    case 'TTS_MODEL_REMOVE':
      abortActiveDownload();
      return replyAsync(sendResponse, async () => {
        try { await chrome.runtime.sendMessage({ type: 'OFFSCREEN_TTS_MODEL_UNLOAD', target: 'offscreen' } satisfies RuntimeMessage); } catch {}
        await deleteStoredSupertonicModel();
        const installed = await isSupertonicModelInstalledInIdb();
        await saveTtsModelInstalled(installed);
        return { ok: true, installed };
      });
    case 'JA_FURIGANA':
      return replyAsync(sendResponse, async () => {
        if (typeof msg.text !== 'string' || msg.text.length === 0) return { ok: true, segments: [] };
        const response = await sendToOffscreen<JaFuriganaResponse>({ type: 'OFFSCREEN_JA_FURIGANA', target: 'offscreen', text: msg.text });
        return response.ok
          ? { ok: true, segments: response.segments }
          : { ok: false, error: response.error ?? 'Failed to generate Japanese furigana.' };
      });
    default:
      return false;
  }
}

export function handleStreamPort(port: chrome.runtime.Port): void {
  if (port.name !== LOCAL_STREAM_PORT) return;
  const controllers = new Map<string, AbortController>();
  let disconnected = false;
  let stopKeepalive: (() => void) | null = null;

  const clearKeepalive = (): void => { stopKeepalive?.(); stopKeepalive = null; };
  const ensureKeepalive = (): void => {
    if (stopKeepalive || controllers.size === 0 || disconnected) return;
    stopKeepalive = startKeepalive(() => (controllers.size > 0 && !disconnected ? true : ((stopKeepalive = null), false)));
  };
  const post = (msg: LocalStreamServerMessage): void => {
    if (!disconnected && !safePost(port, msg)) disconnected = true;
  };

  port.onMessage.addListener((rawMsg: unknown) => {
    if (!rawMsg || typeof rawMsg !== 'object' || !('type' in rawMsg)) return;
    const msg = rawMsg as LocalStreamClientMessage;
    if (msg.type === 'abort') {
      controllers.get(msg.requestId)?.abort();
      controllers.delete(msg.requestId);
      if (controllers.size === 0) clearKeepalive();
      return;
    }
    if (msg.type !== 'start') return;
    const { payload } = msg;
    const { requestId } = payload;
    controllers.get(requestId)?.abort();
    const controller = new AbortController();
    controllers.set(requestId, controller);
    ensureKeepalive();
    void (async () => {
      try {
        await streamLocalChatCompletion(
          payload,
          {
            onThinking: (active) => post({ type: 'thinking', requestId, active }),
            onDelta: (text) => post({ type: 'delta', requestId, text }),
            onDone: (content) => post({ type: 'done', requestId, content }),
            onError: (error) => post({ type: 'error', requestId, error }),
          },
          controller.signal,
        );
      } catch (err) {
        post({ type: 'error', requestId, error: getErrorMessage(err) });
      } finally {
        if (controllers.get(requestId) === controller) controllers.delete(requestId);
        if (controllers.size === 0) clearKeepalive();
      }
    })();
  });

  port.onDisconnect.addListener(() => {
    disconnected = true;
    clearKeepalive();
    for (const controller of controllers.values()) controller.abort();
    controllers.clear();
  });
}

const PREFERRED_FEMALE_ZH_VOICE_RE =
  /ting-?ting|google\s*普通话|xiaoxiao|xiaoyi|huihui|yaoyao|lili|mei-?jia|sin-?ji|yating|hanhan|hsiaochen|hsiaoyu|female|女/i;
const TOP_FEMALE_ZH_VOICE_RE = /ting-?ting|google\s*普通话|xiaoxiao/i;
const TOP_FEMALE_ZH_HANT_VOICE_RE = /mei-?jia|hsiaochen|hsiaoyu|yating|sin-?ji/i;
const NON_PREFERRED_ZH_VOICE_RE =
  /\b(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|kangkang|yunxi|yunjian|yunyang|zhiwei|danny|male)\b|男/i;

export function pickChineseChromeTtsVoice(
  voices: chrome.tts.TtsVoice[],
  traditional = false,
): chrome.tts.TtsVoice | null {
  const normalize = (lang?: string) => (lang ?? '').toLowerCase().replace(/_/g, '-');
  let bestVoice: chrome.tts.TtsVoice | null = null;
  let bestScore = -Infinity;
  for (const voice of voices) {
    const lang = normalize(voice.lang);
    if (!lang.startsWith('zh')) continue;
    const name = voice.voiceName ?? '';
    const gender = (voice as { gender?: string }).gender?.toLowerCase();
    const isTraditionalLang =
      lang === 'zh-tw' || lang.startsWith('zh-tw-') ||
      lang === 'zh-hk' || lang.startsWith('zh-hk-') ||
      lang === 'zh-mo' || lang.startsWith('zh-mo-') ||
      lang.startsWith('zh-hant');
    const isSimplifiedLang = lang === 'zh-cn' || lang.startsWith('zh-cn-') || lang.startsWith('zh-hans');
    let score = traditional
      ? (isTraditionalLang ? 40 : isSimplifiedLang ? 10 : 20)
      : (isSimplifiedLang ? 30 : 10);
    if (gender === 'female') score += 80;
    else if (gender === 'male') score -= 100;
    if (PREFERRED_FEMALE_ZH_VOICE_RE.test(name)) {
      const topRe = traditional ? TOP_FEMALE_ZH_HANT_VOICE_RE : TOP_FEMALE_ZH_VOICE_RE;
      score += topRe.test(name) ? 120 : 100;
    } else if (NON_PREFERRED_ZH_VOICE_RE.test(name)) score -= 100;
    if (score > bestScore) { bestScore = score; bestVoice = voice; }
  }
  return bestVoice;
}

function stopSessionBackend(session: ActiveTtsSession): void {
  if (session.backend === 'chrome-tts') { try { chrome.tts?.stop?.(); } catch {} return; }
  fireAndForgetMessage({ type: 'OFFSCREEN_TTS_STOP', target: 'offscreen', requestId: session.requestId });
}

export function handleTtsPort(port: chrome.runtime.Port): void {
  if (port.name !== TTS_PORT) return;
  let disconnected = false;
  const post = (msg: TtsPortServerMessage): void => {
    if (!disconnected && !safePost(port, msg)) disconnected = true;
  };
  const failSession = (session: ActiveTtsSession, error: string): void => {
    if (activeTtsSession !== session) return;
    activeTtsSession = null;
    session.postStatus({ type: 'status', requestId: session.requestId, status: 'error', error });
  };
  const stopOwnedSession = (requestId?: string): void => {
    if (activeTtsSession?.port === port && (!requestId || activeTtsSession.requestId === requestId)) {
      const stopped = activeTtsSession;
      activeTtsSession = null;
      stopSessionBackend(stopped);
    }
  };

  port.onMessage.addListener((rawMsg: unknown) => {
    if (!rawMsg || typeof rawMsg !== 'object' || !('type' in rawMsg)) return;
    const msg = rawMsg as TtsPortClientMessage;
    if (msg.type === 'stop') { stopOwnedSession(msg.requestId); return; }
    if (msg.type !== 'speak') return;

    const { requestId, text, language, speed, voice } = msg;
    const isChromeTts = isChromeTtsFallbackLanguage(language);
    if (!isChromeTts && !isSupertonicLanguage(language)) {
      post({ type: 'status', requestId, status: 'error', error: `Unsupported TTS language: ${String(language)}` });
      return;
    }

    const backend: ActiveTtsSession['backend'] = isChromeTts ? 'chrome-tts' : 'supertonic';
    if (activeTtsSession && activeTtsSession.requestId !== requestId) {
      const previous = activeTtsSession;
      activeTtsSession = null;
      if (previous.backend === 'chrome-tts' || previous.backend !== backend) stopSessionBackend(previous);
      previous.postStatus({ type: 'status', requestId: previous.requestId, status: 'idle' });
    }

    const session: ActiveTtsSession = { requestId, backend, port, postStatus: post };
    activeTtsSession = session;

    if (isChromeTts) {
      void (async () => {
        try {
          if (disconnected || activeTtsSession !== session) return;
          if (typeof chrome.tts?.speak !== 'function') { failSession(session, 'Chrome TTS API is unavailable.'); return; }
          let voices: chrome.tts.TtsVoice[] = [];
          try {
            const raw = typeof chrome.tts?.getVoices === 'function' ? await chrome.tts.getVoices() : [];
            voices = Array.isArray(raw) ? raw : [];
          } catch {}
          if (disconnected || activeTtsSession !== session) return;
          const preferredVoice =
            language === 'th'
              ? voices.find((v) => (v.lang ?? '').toLowerCase().replace(/_/g, '-') === 'th-th') ??
                voices.find((v) => (v.lang ?? '').toLowerCase().startsWith('th')) ??
                null
              : pickChineseChromeTtsVoice(voices, language === 'zh-Hant');
          const defaultLang = language === 'th' ? 'th-TH' : language === 'zh-Hant' ? 'zh-TW' : 'zh-CN';
          await chrome.tts.speak(text, {
            lang: preferredVoice?.lang || defaultLang,
            rate: speed,
            enqueue: false,
            desiredEventTypes: ['start', 'end', 'interrupted', 'cancelled', 'error'],
            ...(preferredVoice?.voiceName ? { voiceName: preferredVoice.voiceName } : {}),
            onEvent: (event: chrome.tts.TtsEvent) => {
              if (activeTtsSession !== session) return;
              if (event.type === 'start') post({ type: 'status', requestId, status: 'playing' });
              else if (event.type === 'end' || event.type === 'interrupted' || event.type === 'cancelled') {
                activeTtsSession = null;
                post({ type: 'status', requestId, status: 'idle' });
              } else if (event.type === 'error') {
                failSession(session, event.errorMessage || 'Chrome TTS playback failed.');
              }
            },
          });
        } catch (err) {
          failSession(session, getErrorMessage(err));
        }
      })();
      return;
    }

    void (async () => {
      try {
        if (disconnected || activeTtsSession !== session) return;
        const response = await sendToOffscreen<{ ok?: boolean; error?: string }>({
          type: 'OFFSCREEN_TTS_SPEAK', target: 'offscreen', requestId, text, language, speed, ...(voice ? { voice } : {}),
        });
        if (response.ok === false) failSession(session, response.error ?? 'Audio synthesis failed.');
      } catch (err) {
        failSession(session, getErrorMessage(err));
      }
    })();
  });

  port.onDisconnect.addListener(() => { disconnected = true; stopOwnedSession(); });
}

export function setupBackground(): void {
  chrome.runtime.onInstalled.addListener((details) => { void handleInstalled(details); });
  chrome.runtime.onStartup?.addListener(() => { registerContextMenu(); void refreshContextMenuTitleFromStorage(); });
  if (typeof chrome.storage?.onChanged?.addListener === 'function') {
    subscribeSettings((updated) => updateContextMenuTitle(updated.uiLanguage));
  }
  void refreshContextMenuTitleFromStorage();
  chrome.contextMenus.onClicked.addListener(handleContextMenuClick);
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.runtime.onConnect.addListener((port) => { handleStreamPort(port); handleTtsPort(port); });
}

export default defineBackground(() => { setupBackground(); });
