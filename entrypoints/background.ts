import { defineBackground } from 'wxt/utils/define-background';
import { SessionCache } from '@/lib/cache';
import { CONTEXT_MENU_ID } from '@/lib/constants';
import { initializeSettingsOnInstall } from '@/lib/settings';
import {
  listLocalModels,
  streamLocalChatCompletion,
  testLocalConnection,
} from '@/lib/engines/local';
import {
  LOCAL_STREAM_PORT,
  type LocalListModelsResponse,
  type LocalStreamClientMessage,
  type LocalStreamServerMessage,
  type LocalTestConnectionResponse,
  type RuntimeMessage,
  type SessionCacheGetResponse,
  type SessionCacheSetResponse,
} from '@/lib/messaging/protocol';

const CONTEXT_MENU_TITLE = 'Translate with TransMatrix';
const SESSION_CACHE_STORAGE_KEY = 'transmatrix_session_cache_v2';

const backgroundSessionCache = new SessionCache();
let sessionCacheHydrationPromise: Promise<void> | null = null;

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
 * Registers the "Translate with TransMatrix" selection context menu item safely.
 */
export function registerContextMenu(): void {
  if (!chrome.contextMenus?.create) return;
  try {
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: CONTEXT_MENU_TITLE,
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
    await initializeSettingsOnInstall(details.reason);
  } catch {
    // Ignore storage failures during install hook so context menu remains active.
  }
}

/**
 * Dispatches context menu selection clicks to the active tab's content script.
 */
export function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): void {
  if (info.menuItemId !== CONTEXT_MENU_ID) return;
  if (typeof info.selectionText !== 'string' || info.selectionText.trim().length === 0) return;
  if (typeof tab?.id !== 'number') return;

  const message: RuntimeMessage = {
    type: 'TRANSLATE_SELECTION',
    text: info.selectionText,
  };

  try {
    Promise.resolve(chrome.tabs.sendMessage(tab.id, message)).catch(() => undefined);
  } catch {
    // Ignore tabs where no content script is attached (e.g. chrome:// pages).
  }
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
        }
      })();
    }
  };

  const onDisconnect = (): void => {
    disconnected = true;
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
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
  });

  chrome.contextMenus.onClicked.addListener(handleContextMenuClick);
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.runtime.onConnect.addListener(handleStreamPort);
}

export default defineBackground(() => {
  setupBackground();
});
