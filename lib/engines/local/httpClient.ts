import { LOCAL_CONNECT_TIMEOUT_MS } from '@/lib/constants';
import type { LocalChatCompletionRequest } from '@/lib/messaging/protocol';
import type { ConnectionTestResult, LocalModelInfo } from '@/lib/types';
import { createThinkingStreamParser, stripThinkingBlocks } from './thinkingParser';
import { assertLocalServerUrl } from './urlValidator';

interface OpenAIModelItem {
  id?: unknown;
  owned_by?: unknown;
}

interface OpenAIChatChoice {
  text?: unknown;
  delta?: {
    content?: unknown;
    reasoning_content?: unknown;
    reasoning?: unknown;
  };
}

interface OpenAIChatResponse {
  choices?: OpenAIChatChoice[];
  error?: { message?: unknown } | string;
}

export interface StreamLocalChatCallbacks {
  onThinking: (active: boolean) => void;
  onDelta: (text: string) => void;
  onDone: (content: string) => void;
  onError: (error: string) => void;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function buildCompletionBody(req: LocalChatCompletionRequest): string {
  if (req.rawPrompt !== undefined) {
    const body: Record<string, unknown> = {
      model: req.model,
      prompt: req.rawPrompt,
      stream: true,
    };
    if (req.stop && req.stop.length > 0) {
      body.stop = req.stop;
    }
    return JSON.stringify(body);
  }

  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages,
    stream: true,
  };
  if (req.responseFormat) {
    body.response_format = req.responseFormat;
  }
  return JSON.stringify(body);
}

/**
 * Selects the default model from loaded local models: prefers the first non-embedding
 * chat model, else the first model, else null.
 */
export function selectDefaultModel(models: LocalModelInfo[]): string | null {
  if (models.length === 0) return null;
  const preferred = models.find((m) => !m.id.toLowerCase().includes('embed'));
  return preferred?.id ?? models[0]?.id ?? null;
}

/**
 * Lists models available on the local OpenAI-compatible server (`GET <serverUrl>/models`).
 * Rejects HTTP redirects and enforces a pre-flight connection timeout so unreachable ports
 * fail promptly instead of stalling fallback.
 */
export async function listLocalModels(
  serverUrl: string,
  signal?: AbortSignal,
  timeoutMs = LOCAL_CONNECT_TIMEOUT_MS,
): Promise<LocalModelInfo[]> {
  const baseUrl = assertLocalServerUrl(serverUrl);

  const timeoutController = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          timeoutController.abort();
        }, timeoutMs)
      : null;

  const onCallerAbort = (): void => {
    timeoutController.abort();
  };
  if (signal) {
    if (signal.aborted) {
      if (timer !== null) clearTimeout(timer);
      throw new Error('Request aborted');
    }
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      redirect: 'error',
      signal: timeoutController.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new Error(`Local server connection timed out after ${timeoutMs}ms.`);
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onCallerAbort);
    }
  }

  if (!response.ok) {
    throw new Error(`Failed to list local models: HTTP ${response.status}`);
  }

  const data = (await response.json()) as { data?: OpenAIModelItem[] };
  if (!Array.isArray(data.data)) {
    return [];
  }

  const models: LocalModelInfo[] = [];
  for (const item of data.data) {
    if (typeof item?.id === 'string' && item.id.trim().length > 0) {
      const info: LocalModelInfo = { id: item.id };
      if (typeof item.owned_by === 'string' && item.owned_by.length > 0) {
        info.ownedBy = item.owned_by;
      }
      models.push(info);
    }
  }
  return models;
}

/**
 * Tests connectivity to the local server and resolves whether the preferred or default
 * model is currently loaded.
 */
export async function testLocalConnection(
  serverUrl: string,
  preferredModel?: string,
  signal?: AbortSignal,
): Promise<ConnectionTestResult> {
  try {
    const models = await listLocalModels(serverUrl, signal);
    const trimmedPreferred = preferredModel?.trim() ?? '';

    const selectedModel = trimmedPreferred
      ? (models.find((m) => m.id === trimmedPreferred)?.id ?? null)
      : selectDefaultModel(models);

    const modelLoaded = selectedModel !== null;

    if (!modelLoaded) {
      const error = trimmedPreferred
        ? `Model "${trimmedPreferred}" is not loaded on the local server.`
        : 'No models are currently loaded on the local server.';
      return {
        ok: false,
        reachable: true,
        models,
        selectedModel: null,
        modelLoaded: false,
        error,
      };
    }

    return {
      ok: true,
      reachable: true,
      models,
      selectedModel,
      modelLoaded: true,
    };
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      models: [],
      selectedModel: null,
      modelLoaded: false,
      error: extractErrorMessage(err),
    };
  }
}

/**
 * Streams an SSE chat completion request from the local server, routing reasoning tokens
 * and `<think>...</think>` blocks through the streaming thinking parser.
 */
export async function streamLocalChatCompletion(
  req: LocalChatCompletionRequest,
  callbacks: StreamLocalChatCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const baseUrl = assertLocalServerUrl(req.serverUrl);

  if (signal?.aborted) {
    callbacks.onError('Request aborted');
    return;
  }

  let settled = false;
  const failOnce = (message: string): void => {
    if (settled) return;
    settled = true;
    callbacks.onError(message);
  };

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    const endpoint =
      req.rawPrompt !== undefined ? `${baseUrl}/completions` : `${baseUrl}/chat/completions`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      body: buildCompletionBody(req),
      signal,
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      const detail = bodyText.trim() ? `: ${bodyText.trim()}` : '';
      failOnce(`Local chat stream failed: HTTP ${response.status}${detail}`);
      return;
    }

    if (!response.body) {
      failOnce('Local server returned an empty stream body.');
      return;
    }

    let accumulated = '';
    let reasoningAccumulated = '';
    const parser = createThinkingStreamParser({
      onThinkingChange: (active) => {
        if (!settled) callbacks.onThinking(active);
      },
      onContentDelta: (delta) => {
        if (settled || !delta) return;
        accumulated += delta;
        callbacks.onDelta(delta);
      },
    });

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let streamDone = false;

    const processLine = (rawLine: string): void => {
      const line = rawLine.replace(/\r$/, '');
      if (!line || line.startsWith(':')) return;
      if (!line.startsWith('data:')) return;

      const payload = line.slice(5).trim();
      if (!payload) return;
      if (payload === '[DONE]') {
        streamDone = true;
        return;
      }

      let parsed: OpenAIChatResponse;
      try {
        parsed = JSON.parse(payload) as OpenAIChatResponse;
      } catch {
        return;
      }

      if (parsed.error) {
        const msg =
          typeof parsed.error === 'string'
            ? parsed.error
            : typeof parsed.error.message === 'string'
              ? parsed.error.message
              : 'Local server stream error';
        failOnce(msg);
        streamDone = true;
        return;
      }

      const choice = parsed.choices?.[0];
      if (!choice) return;

      if (typeof choice.text === 'string' && choice.text.length > 0) {
        parser.pushContent(choice.text);
        return;
      }

      const delta = choice.delta;
      if (!delta) return;

      const reasoning =
        typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : '';

      if (reasoning.length > 0) {
        reasoningAccumulated += reasoning;
        parser.pushReasoning(reasoning);
      }

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        parser.pushContent(delta.content);
      }
    };

    while (!streamDone) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        failOnce('Request aborted');
        return;
      }

      const { done, value } = await reader.read();
      if (done) {
        lineBuffer += decoder.decode();
        break;
      }

      lineBuffer += decoder.decode(value, { stream: true });
      let newlineIndex = lineBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = lineBuffer.slice(0, newlineIndex);
        lineBuffer = lineBuffer.slice(newlineIndex + 1);
        processLine(line);
        if (streamDone) break;
        newlineIndex = lineBuffer.indexOf('\n');
      }
    }

    if (!streamDone && lineBuffer.trim().length > 0) {
      processLine(lineBuffer);
    }

    if (settled) {
      return;
    }

    if (signal?.aborted) {
      failOnce('Request aborted');
      return;
    }

    parser.flush();
    settled = true;
    const cleanedContent = stripThinkingBlocks(accumulated);
    // Some local servers (e.g. LM Studio MLX with json_schema) stream structured JSON
    // into delta.reasoning_content while leaving delta.content empty.
    const finalText =
      cleanedContent.trim().length > 0
        ? cleanedContent
        : reasoningAccumulated.trim().length > 0 &&
            (Boolean(req.responseFormat) || /\{[\s\S]*\}/.test(reasoningAccumulated))
          ? reasoningAccumulated.trim()
          : cleanedContent;
    callbacks.onDone(finalText);
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      failOnce('Request aborted');
      return;
    }
    failOnce(extractErrorMessage(err));
  } finally {
    if (reader) {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if already released/cancelled.
      }
    }
  }
}
