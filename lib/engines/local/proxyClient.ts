import {
  LOCAL_STREAM_PORT, type LocalChatCompletionRequest, type LocalListModelsResponse,
  type LocalStreamClientMessage, type LocalStreamServerMessage,
  type LocalTestConnectionResponse, type RuntimeMessage,
} from '@/lib/messaging/protocol';
import { assertLocalServerUrl } from '@/lib/settings';
import type { ConnectionTestResult, LocalModelInfo } from '@/lib/types';
import { createAbortError } from '../shared';

export interface StreamProxyCallbacks {
  onThinking?: (active: boolean) => void;
  onDelta?: (text: string) => void;
  onDone?: (content: string) => void;
  onError?: (error: string) => void;
}

const sendRuntime = <T>(msg: RuntimeMessage): Promise<T> => chrome.runtime.sendMessage(msg) as Promise<T>;
const safe = (fn: () => void): void => { try { fn(); } catch { /* ignore */ } };

export async function listModelsViaBackground(serverUrl: string): Promise<LocalModelInfo[]> {
  const res = await sendRuntime<LocalListModelsResponse>({
    type: 'LOCAL_LIST_MODELS', serverUrl: assertLocalServerUrl(serverUrl),
  });
  if (!res?.ok) throw new Error(res?.error ?? 'Failed to list local models.');
  return res.models;
}

export async function testConnectionViaBackground(serverUrl: string, preferredModel?: string): Promise<ConnectionTestResult> {
  const fail = (error: string): ConnectionTestResult => ({
    ok: false, reachable: false, models: [], selectedModel: null, modelLoaded: false, error,
  });
  try {
    const trimmed = preferredModel?.trim();
    const res = await sendRuntime<LocalTestConnectionResponse>({
      type: 'LOCAL_TEST_CONNECTION',
      serverUrl: assertLocalServerUrl(serverUrl),
      ...(trimmed ? { preferredModel: trimmed } : {}),
    });
    return res ?? fail('No response from background service worker.');
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

export function streamChatCompletionViaBackground(
  req: LocalChatCompletionRequest, callbacks: StreamProxyCallbacks, signal?: AbortSignal,
): Promise<string> {
  const normalizedUrl = assertLocalServerUrl(req.serverUrl);
  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<string>((resolve, reject) => {
    const port = chrome.runtime.connect({ name: LOCAL_STREAM_PORT });
    let settled = false;
    const cleanup = (): void => {
      safe(() => port.onMessage.removeListener(onMessage));
      safe(() => port.onDisconnect.removeListener(onDisconnect));
      signal?.removeEventListener('abort', onAbort);
      safe(() => port.disconnect());
    };
    const settleError = (errMsg: string, err: Error = new Error(errMsg)): void => {
      if (settled) return;
      settled = true; cleanup(); callbacks.onError?.(errMsg); reject(err);
    };

    const onMessage = (rawMsg: unknown): void => {
      const msg = rawMsg as LocalStreamServerMessage | undefined;
      if (!msg || msg.requestId !== req.requestId || settled) return;
      if (msg.type === 'thinking') callbacks.onThinking?.(msg.active);
      else if (msg.type === 'delta') callbacks.onDelta?.(msg.text);
      else if (msg.type === 'done') { settled = true; cleanup(); callbacks.onDone?.(msg.content); resolve(msg.content); }
      else if (msg.type === 'error') settleError(msg.error);
    };
    const onDisconnect = (): void => {
      let lastError: string | undefined;
      safe(() => { lastError = chrome.runtime?.lastError?.message; });
      settleError(lastError ?? 'Background stream port disconnected.');
    };
    const onAbort = (): void => {
      safe(() => port.postMessage({ type: 'abort', requestId: req.requestId } satisfies LocalStreamClientMessage));
      settleError('Request aborted', createAbortError());
    };

    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    signal?.addEventListener('abort', onAbort, { once: true });
    port.postMessage({ type: 'start', payload: { ...req, serverUrl: normalizedUrl } } satisfies LocalStreamClientMessage);
  });
}
