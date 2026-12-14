import {
  LOCAL_STREAM_PORT,
  type LocalChatCompletionRequest,
  type LocalChatCompletionResponse,
  type LocalListModelsResponse,
  type LocalStreamClientMessage,
  type LocalStreamServerMessage,
  type LocalTestConnectionResponse,
  type RuntimeMessage,
} from '@/lib/messaging/protocol';
import type { ConnectionTestResult, LocalModelInfo } from '@/lib/types';
import { assertLocalServerUrl } from './urlValidator';

export interface StreamProxyCallbacks {
  onThinking?: (active: boolean) => void;
  onDelta?: (text: string) => void;
  onDone?: (content: string) => void;
  onError?: (error: string) => void;
}

function createAbortError(message = 'The operation was aborted.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function sendRuntimeMessage<TResponse>(message: RuntimeMessage): Promise<TResponse> {
  return chrome.runtime.sendMessage(message) as Promise<TResponse>;
}

/**
 * Requests the background worker to list models on the local server.
 */
export async function listModelsViaBackground(serverUrl: string): Promise<LocalModelInfo[]> {
  const normalizedUrl = assertLocalServerUrl(serverUrl);
  const response = await sendRuntimeMessage<LocalListModelsResponse>({
    type: 'LOCAL_LIST_MODELS',
    serverUrl: normalizedUrl,
  });

  if (!response?.ok) {
    throw new Error(response?.error ?? 'Failed to list local models.');
  }
  return response.models;
}

/**
 * Requests the background worker to test connectivity and model availability on the local server.
 */
export async function testConnectionViaBackground(
  serverUrl: string,
  preferredModel?: string,
): Promise<ConnectionTestResult> {
  try {
    const normalizedUrl = assertLocalServerUrl(serverUrl);
    const trimmedPreferred = preferredModel?.trim();
    const response = await sendRuntimeMessage<LocalTestConnectionResponse>({
      type: 'LOCAL_TEST_CONNECTION',
      serverUrl: normalizedUrl,
      ...(trimmedPreferred ? { preferredModel: trimmedPreferred } : {}),
    });

    if (!response) {
      return {
        ok: false,
        reachable: false,
        models: [],
        selectedModel: null,
        modelLoaded: false,
        error: 'No response from background service worker.',
      };
    }
    return response;
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      models: [],
      selectedModel: null,
      modelLoaded: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Executes a non-streaming local chat completion through the background service worker.
 */
export async function chatCompletionViaBackground(
  req: LocalChatCompletionRequest,
): Promise<{ content: string; thinking?: string }> {
  const normalizedUrl = assertLocalServerUrl(req.serverUrl);
  const response = await sendRuntimeMessage<LocalChatCompletionResponse>({
    type: 'LOCAL_CHAT_COMPLETION',
    payload: {
      ...req,
      serverUrl: normalizedUrl,
    },
  });

  if (!response?.ok) {
    throw new Error(response?.error ?? 'Local chat completion failed.');
  }

  return response.thinking
    ? { content: response.content, thinking: response.thinking }
    : { content: response.content };
}

/**
 * Streams a local chat completion over a dedicated `chrome.runtime.Port` through the
 * background service worker, forwarding `AbortSignal` cancellations and cleaning up listeners.
 */
export function streamChatCompletionViaBackground(
  req: LocalChatCompletionRequest,
  callbacks: StreamProxyCallbacks,
  signal?: AbortSignal,
): Promise<string> {
  const normalizedUrl = assertLocalServerUrl(req.serverUrl);

  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<string>((resolve, reject) => {
    const port = chrome.runtime.connect({ name: LOCAL_STREAM_PORT });
    let settled = false;

    const cleanup = (): void => {
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      signal?.removeEventListener('abort', onAbort);
      try {
        port.disconnect();
      } catch {
        // Ignore disconnect errors if port is already closed.
      }
    };

    const onMessage = (rawMsg: unknown): void => {
      const msg = rawMsg as LocalStreamServerMessage | undefined;
      if (!msg || msg.requestId !== req.requestId || settled) return;

      switch (msg.type) {
        case 'thinking':
          callbacks.onThinking?.(msg.active);
          break;
        case 'delta':
          callbacks.onDelta?.(msg.text);
          break;
        case 'done':
          settled = true;
          cleanup();
          callbacks.onDone?.(msg.content);
          resolve(msg.content);
          break;
        case 'error':
          settled = true;
          cleanup();
          callbacks.onError?.(msg.error);
          reject(new Error(msg.error));
          break;
      }
    };

    const onDisconnect = (): void => {
      if (settled) return;
      settled = true;
      const errMsg = chrome.runtime.lastError?.message ?? 'Background stream port disconnected.';
      cleanup();
      callbacks.onError?.(errMsg);
      reject(new Error(errMsg));
    };

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      const abortMsg: LocalStreamClientMessage = {
        type: 'abort',
        requestId: req.requestId,
      };
      try {
        port.postMessage(abortMsg);
      } catch {
        // Ignore if port already disconnected.
      }
      cleanup();
      callbacks.onError?.('Request aborted');
      reject(createAbortError());
    };

    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    signal?.addEventListener('abort', onAbort, { once: true });

    const startMsg: LocalStreamClientMessage = {
      type: 'start',
      payload: {
        ...req,
        serverUrl: normalizedUrl,
      },
    };
    port.postMessage(startMsg);
  });
}
