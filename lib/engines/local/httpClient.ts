import { LOCAL_CONNECT_TIMEOUT_MS } from '@/lib/constants';
import type { LocalChatCompletionRequest } from '@/lib/messaging/protocol';
import { assertLocalServerUrl } from '@/lib/settings';
import type { ConnectionTestResult, LocalModelInfo } from '@/lib/types';
import { isAbortError, raceWithSignal } from '../shared';
import { createThinkingStreamParser, stripThinkingBlocks } from './thinkingParser';

interface OpenAIModelItem { id?: unknown; owned_by?: unknown; }
interface OpenAIChatResponse {
  choices?: Array<{ text?: unknown; delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }>;
  error?: { message?: unknown } | string;
}
export interface StreamLocalChatCallbacks {
  onThinking: (active: boolean) => void;
  onDelta: (text: string) => void;
  onDone: (content: string) => void;
  onError: (error: string) => void;
}
interface Deferred { promise: Promise<void>; resolve: () => void; }

const readyModels = new Set<string>();
const loadingGates = new Map<string, Promise<void>>();
const inFlightHeaderWaits = new Map<string, Set<Promise<void>>>();

export function resetLocalModelLoadState(): void {
  readyModels.clear(); loadingGates.clear(); inFlightHeaderWaits.clear();
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  return { promise: new Promise<void>((res) => { resolve = res; }), resolve };
}

function formatHttpErrorDetail(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '';
  if (/^<!doctype\s+html\b|^<html\b/i.test(trimmed)) {
    const match = trimmed.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i) ?? trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return match?.[1]?.trim() ? `: ${match[1].trim()}` : '';
  }
  return `: ${trimmed}`;
}

function buildCompletionBody(req: LocalChatCompletionRequest, includeThinkingControls = true): string {
  if (req.rawPrompt !== undefined) {
    return JSON.stringify({ model: req.model, prompt: req.rawPrompt, stream: true, ...(req.stop?.length ? { stop: req.stop } : {}) });
  }
  return JSON.stringify({
    model: req.model, messages: req.messages, stream: true,
    ...(req.responseFormat ? { response_format: req.responseFormat } : {}),
    ...(req.disableThinking && includeThinkingControls
      ? { reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } }
      : {}),
  });
}

export const selectDefaultModel = (models: LocalModelInfo[]): string | null =>
  models.find((m) => !m.id.toLowerCase().includes('embed'))?.id ?? models[0]?.id ?? null;

export async function listLocalModels(
  serverUrl: string, signal?: AbortSignal, timeoutMs = LOCAL_CONNECT_TIMEOUT_MS,
): Promise<LocalModelInfo[]> {
  const baseUrl = assertLocalServerUrl(serverUrl);
  if (signal?.aborted) throw new Error('Request aborted');

  const controller = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null;
  const onAbort = (): void => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/models`, { method: 'GET', redirect: 'error', signal: controller.signal });
  } catch (err) {
    if (timedOut) throw new Error(`Local server connection timed out after ${timeoutMs}ms.`);
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  if (!response.ok) throw new Error(`Failed to list local models: HTTP ${response.status}`);
  const data = (await response.json()) as { data?: OpenAIModelItem[] };
  if (!Array.isArray(data.data)) return [];
  return data.data.flatMap((item) =>
    typeof item?.id === 'string' && item.id.trim()
      ? [{ id: item.id, ...(typeof item.owned_by === 'string' && item.owned_by ? { ownedBy: item.owned_by } : {}) }]
      : [],
  );
}

export async function testLocalConnection(
  serverUrl: string, preferredModel?: string, signal?: AbortSignal,
): Promise<ConnectionTestResult> {
  try {
    const models = await listLocalModels(serverUrl, signal);
    const trimmed = preferredModel?.trim() ?? '';
    const selectedModel = trimmed ? (models.find((m) => m.id === trimmed)?.id ?? null) : selectDefaultModel(models);
    if (selectedModel) return { ok: true, reachable: true, models, selectedModel, modelLoaded: true };
    return {
      ok: false, reachable: true, models, selectedModel: null, modelLoaded: false,
      error: trimmed ? `Model "${trimmed}" is not loaded on the local server.` : 'No models are currently loaded on the local server.',
    };
  } catch (err) {
    return {
      ok: false, reachable: false, models: [], selectedModel: null, modelLoaded: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function streamLocalChatCompletion(
  req: LocalChatCompletionRequest, callbacks: StreamLocalChatCallbacks, signal?: AbortSignal,
): Promise<void> {
  const baseUrl = assertLocalServerUrl(req.serverUrl);
  if (signal?.aborted) return callbacks.onError('Request aborted');

  let settled = false;
  const failOnce = (msg: string): void => { if (!settled) { settled = true; callbacks.onError(msg); } };
  const cancelBody = (res: Response): Promise<unknown> => res.body?.cancel().catch(() => {}) ?? Promise.resolve();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const modelKey = `${baseUrl}\0${req.model}`;
  let ownedGate: Deferred | null = null;

  const releaseOwnedGate = (): void => {
    if (!ownedGate) return;
    const gate = ownedGate;
    ownedGate = null;
    if (loadingGates.get(modelKey) === gate.promise) loadingGates.delete(modelKey);
    gate.resolve();
  };

  try {
    while (!readyModels.has(modelKey)) {
      const existingGate = loadingGates.get(modelKey);
      if (existingGate) {
        await raceWithSignal(existingGate, signal, 'Request aborted');
        if (signal?.aborted) return failOnce('Request aborted');
        continue;
      }
      ownedGate = createDeferred();
      loadingGates.set(modelKey, ownedGate.promise);
      break;
    }

    const endpoint = req.rawPrompt !== undefined ? `${baseUrl}/completions` : `${baseUrl}/chat/completions`;
    const postStream = (includeThinkingControls: boolean): Promise<Response> =>
      fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        redirect: 'error', body: buildCompletionBody(req, includeThinkingControls), signal,
      });

    const fetchHeaders = async (): Promise<Response> => {
      const headerWait = createDeferred();
      let waits = inFlightHeaderWaits.get(modelKey);
      if (!waits) inFlightHeaderWaits.set(modelKey, (waits = new Set()));
      waits.add(headerWait.promise);
      try {
        let res = await postStream(true);
        if (req.rawPrompt === undefined && req.disableThinking && (res.status === 400 || res.status === 422) && !signal?.aborted) {
          await cancelBody(res);
          res = await postStream(false);
        }
        if (res.ok) readyModels.add(modelKey);
        return res;
      } finally {
        waits.delete(headerWait.promise);
        if (waits.size === 0 && inFlightHeaderWaits.get(modelKey) === waits) inFlightHeaderWaits.delete(modelKey);
        headerWait.resolve();
        releaseOwnedGate();
      }
    };

    let response = await fetchHeaders();
    if ((response.status === 500 || response.status === 503) && !signal?.aborted) {
      readyModels.delete(modelKey);
      const pending = [...(inFlightHeaderWaits.get(modelKey) ?? []), ...(loadingGates.has(modelKey) ? [loadingGates.get(modelKey)!] : [])];
      if (pending.length > 0) {
        await raceWithSignal(Promise.all(pending).then(() => undefined), signal, 'Request aborted');
        if (signal?.aborted) { await cancelBody(response); return failOnce('Request aborted'); }
        if (readyModels.has(modelKey)) { await cancelBody(response); response = await fetchHeaders(); }
      }
    }

    if (!response.ok) return failOnce(`Local chat stream failed: HTTP ${response.status}${formatHttpErrorDetail(await response.text().catch(() => ''))}`);
    if (!response.body) return failOnce('Local server returned an empty stream body.');

    let accumulated = '';
    let reasoningAccumulated = '';
    const parser = createThinkingStreamParser({
      onThinkingChange: (active) => { if (!settled) callbacks.onThinking(active); },
      onContentDelta: (delta) => { if (!settled && delta) { accumulated += delta; callbacks.onDelta(delta); } },
    });

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let streamDone = false;

    const processLine = (rawLine: string): void => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload) return;
      if (payload === '[DONE]') { streamDone = true; return; }
      let parsed: OpenAIChatResponse;
      try { parsed = JSON.parse(payload) as OpenAIChatResponse; } catch { return; }
      if (parsed.error) {
        failOnce(typeof parsed.error === 'string' ? parsed.error : typeof parsed.error.message === 'string' ? parsed.error.message : 'Local server stream error');
        streamDone = true;
        return;
      }
      const choice = parsed.choices?.[0];
      if (!choice) return;
      if (typeof choice.text === 'string' && choice.text) return parser.pushContent(choice.text);
      const delta = choice.delta;
      if (!delta) return;
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : '';
      if (reasoning) { reasoningAccumulated += reasoning; parser.pushReasoning(reasoning); }
      if (typeof delta.content === 'string' && delta.content) parser.pushContent(delta.content);
    };

    while (!streamDone) {
      if (signal?.aborted) { await reader.cancel().catch(() => {}); return failOnce('Request aborted'); }
      const { done, value } = await reader.read();
      if (done) { lineBuffer += decoder.decode(); break; }
      lineBuffer += decoder.decode(value, { stream: true });
      for (let nl = lineBuffer.indexOf('\n'); nl !== -1 && !streamDone; nl = lineBuffer.indexOf('\n')) {
        processLine(lineBuffer.slice(0, nl));
        lineBuffer = lineBuffer.slice(nl + 1);
      }
    }

    if (!streamDone && lineBuffer.trim()) processLine(lineBuffer);
    if (settled) return;
    if (signal?.aborted) return failOnce('Request aborted');

    parser.flush();
    settled = true;
    const cleaned = stripThinkingBlocks(accumulated);
    const finalText = cleaned.trim().length > 0
      ? cleaned
      : reasoningAccumulated.trim().length > 0 && (Boolean(req.responseFormat) || /\{[\s\S]*\}/.test(reasoningAccumulated))
        ? reasoningAccumulated.trim()
        : cleaned;
    callbacks.onDone(finalText);
  } catch (err) {
    failOnce(signal?.aborted || isAbortError(err) ? 'Request aborted' : err instanceof Error ? err.message : String(err));
  } finally {
    releaseOwnedGate();
    try { reader?.releaseLock(); } catch { /* ignore */ }
  }
}
