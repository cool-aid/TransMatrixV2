import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertLocalServerUrl,
  createThinkingStreamParser,
  isLocalServerUrl,
  listLocalModels,
  listModelsViaBackground,
  LocalTranslator,
  selectDefaultModel,
  streamChatCompletionViaBackground,
  streamLocalChatCompletion,
  stripThinkingBlocks,
  testConnectionViaBackground,
  testLocalConnection,
} from './index';
import { LOCAL_STREAM_PORT, type LocalChatCompletionRequest } from '@/lib/messaging/protocol';

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('urlValidator', () => {
  it('accepts localhost and 127.0.0.1 over http/https and normalizes trailing slashes', () => {
    expect(assertLocalServerUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1');
    expect(assertLocalServerUrl('  http://localhost:1234/v1/  ')).toBe('http://localhost:1234/v1');
    expect(assertLocalServerUrl('https://127.0.0.1:8080/api///')).toBe('https://127.0.0.1:8080/api');
    expect(assertLocalServerUrl('http://LOCALHOST:1234/')).toBe('http://localhost:1234');
    expect(assertLocalServerUrl('http://localhost:1234/v1/@local')).toBe(
      'http://localhost:1234/v1/@local',
    );
    expect(isLocalServerUrl('http://127.0.0.1:1234/v1')).toBe(true);
  });

  it('rejects remote hosts, LAN IPs, 0.0.0.0, credentials, bad protocols, and malformed URLs', () => {
    const invalidUrls = [
      '',
      '   ',
      'not a url',
      'https://api.openai.com/v1',
      'http://localhost.evil.com:1234/v1',
      'http://192.168.1.50:1234/v1',
      'http://10.0.0.2:1234/v1',
      'http://0.0.0.0:1234/v1',
      'http://[::1]:1234/v1',
      'http://user:pass@localhost:1234/v1',
      'http://@localhost:1234/v1',
      'ftp://localhost:1234/v1',
      'file:///localhost/v1',
      'http://localhost:1234/v1?token=abc',
      'http://localhost:1234/v1#frag',
    ];

    for (const url of invalidUrls) {
      expect(isLocalServerUrl(url), `expected false for ${url}`).toBe(false);
      expect(() => assertLocalServerUrl(url), `expected throw for ${url}`).toThrow();
    }
  });
});

describe('thinkingParser', () => {
  it('strips closed, multiline, multiple, and unclosed <think> blocks cleanly', () => {
    expect(stripThinkingBlocks('<think>reasoning</think>\n\nBonjour')).toBe('Bonjour');
    expect(
      stripThinkingBlocks('Start <think>line 1\nline 2</think> middle <THINK>more</THINK> end'),
    ).toBe('Start  middle  end');
    expect(stripThinkingBlocks('Answer<think>unclosed reasoning\nstill going')).toBe('Answer');
    expect(stripThinkingBlocks('<think>only thinking')).toBe('');
  });

  it('handles inline <think> tags split across arbitrary chunk boundaries', () => {
    const thinkingEvents: boolean[] = [];
    const deltas: string[] = [];
    const parser = createThinkingStreamParser({
      onThinkingChange: (active) => thinkingEvents.push(active),
      onContentDelta: (delta) => deltas.push(delta),
    });

    parser.pushContent('Pre ');
    parser.pushContent('<th');
    parser.pushContent('ink>sec');
    parser.pushContent('ret reasoning</thi');
    parser.pushContent('nk>Post ');
    parser.pushContent('2 < 3');
    parser.flush();

    expect(thinkingEvents).toEqual([true, false]);
    expect(deltas.join('')).toBe('Pre Post 2 < 3');
  });

  it('handles reasoning_content deltas and ignores empty content chunks during reasoning', () => {
    const thinkingEvents: boolean[] = [];
    const deltas: string[] = [];
    const parser = createThinkingStreamParser({
      onThinkingChange: (active) => thinkingEvents.push(active),
      onContentDelta: (delta) => deltas.push(delta),
    });

    parser.pushReasoning('Step 1. ');
    parser.pushContent('');
    parser.pushReasoning('Step 2.');
    parser.pushContent('Final ');
    parser.pushContent('answer');
    parser.flush();

    expect(thinkingEvents).toEqual([true, false]);
    expect(deltas.join('')).toBe('Final answer');
  });

  it('never leaks unclosed <think> content on flush and resets thinking state', () => {
    const thinkingEvents: boolean[] = [];
    const deltas: string[] = [];
    const parser = createThinkingStreamParser({
      onThinkingChange: (active) => thinkingEvents.push(active),
      onContentDelta: (delta) => deltas.push(delta),
    });

    parser.pushContent('<think>partial thought </thi');
    parser.flush();

    expect(thinkingEvents).toEqual([true, false]);
    expect(deltas).toEqual([]);
  });

  it('does not swallow normal HTML-like or comparison brackets', () => {
    const deltas: string[] = [];
    const parser = createThinkingStreamParser({
      onThinkingChange: () => undefined,
      onContentDelta: (delta) => deltas.push(delta),
    });

    parser.pushContent('a < b and <div');
    parser.pushContent('>ok</div>');
    parser.flush();

    expect(deltas.join('')).toBe('a < b and <div>ok</div>');
  });
});

describe('httpClient', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('selects the first non-embedding model by default, else first model, else null', () => {
    expect(selectDefaultModel([])).toBeNull();
    expect(selectDefaultModel([{ id: 'llama-3.2' }, { id: 'mistral-7b' }])).toBe('llama-3.2');
    expect(
      selectDefaultModel([
        { id: 'text-embedding-nomic-embed-text-v1.5' },
        { id: 'qwen2.5-7b-instruct-uncensored' },
      ]),
    ).toBe('qwen2.5-7b-instruct-uncensored');
    expect(
      selectDefaultModel([{ id: 'text-embedding-nomic-embed-text-v1.5' }]),
    ).toBe('text-embedding-nomic-embed-text-v1.5');
  });

  it('lists local models and rejects remote URLs before calling fetch', async () => {
    await expect(listLocalModels('https://example.com/v1')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            { id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit', owned_by: 'lmstudio' },
            { id: 'gemma-3-4b' },
          ],
        }),
        { status: 200 },
      ),
    );

    const models = await listLocalModels('http://localhost:1234/v1/');
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:1234/v1/models', {
      method: 'GET',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    });
    expect(models).toEqual([
      { id: 'lmstudio-community/Qwen3.5-4B-MLX-4bit', ownedBy: 'lmstudio' },
      { id: 'gemma-3-4b' },
    ]);
  });

  it('tests local connection with preferred model, default model, and failure cases', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            { id: 'text-embedding-nomic-embed-text-v1.5' },
            { id: 'qwen2.5-7b-instruct-uncensored' },
          ],
        }),
        { status: 200 },
      ),
    );

    const defaultRes = await testLocalConnection('http://127.0.0.1:1234/v1');
    expect(defaultRes).toEqual({
      ok: true,
      reachable: true,
      models: [
        { id: 'text-embedding-nomic-embed-text-v1.5' },
        { id: 'qwen2.5-7b-instruct-uncensored' },
      ],
      selectedModel: 'qwen2.5-7b-instruct-uncensored',
      modelLoaded: true,
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'other-model' }] }), { status: 200 }),
    );

    const missingModelRes = await testLocalConnection('http://127.0.0.1:1234/v1', 'qwen3.5-4b');
    expect(missingModelRes.ok).toBe(false);
    expect(missingModelRes.reachable).toBe(true);
    expect(missingModelRes.modelLoaded).toBe(false);
    expect(missingModelRes.selectedModel).toBeNull();

    const invalidUrlRes = await testLocalConnection('http://192.168.1.5:1234/v1');
    expect(invalidUrlRes.ok).toBe(false);
    expect(invalidUrlRes.reachable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('streams SSE chunks with split <think> tags and reasoning deltas', async () => {
    const sseBody = createSseStream([
      'data: {"choices":[{"delta":{"reasoning_content":"First "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"nk>inner</thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"nk>Bon"}}]}\n',
      'data: {"choices":[{"delta":{"content":"jour"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);

    fetchMock.mockResolvedValueOnce(new Response(sseBody, { status: 200 }));

    const thinking: boolean[] = [];
    const deltas: string[] = [];
    const onDone = vi.fn();
    const onError = vi.fn();

    await streamLocalChatCompletion(
      {
        requestId: 'stream-1',
        serverUrl: 'http://localhost:1234/v1',
        model: 'qwen2.5-7b-instruct-uncensored',
        messages: [{ role: 'user', content: 'Hello' }],
      },
      {
        onThinking: (active) => thinking.push(active),
        onDelta: (text) => deltas.push(text),
        onDone,
        onError,
      },
    );

    expect(thinking).toEqual([true, false]);
    expect(deltas.join('')).toBe('Bonjour');
    expect(onDone).toHaveBeenCalledWith('Bonjour');
    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:1234/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
      }),
    );
  });

  it('times out hung pre-flight model discovery calls so fallback does not stall', async () => {
    fetchMock.mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    await expect(listLocalModels('http://localhost:1234/v1', undefined, 25)).rejects.toThrow(
      /timed out/i,
    );
  });

  it('reports abort errors cleanly during SSE streaming', async () => {
    const controller = new AbortController();
    controller.abort();

    const onError = vi.fn();
    const onDone = vi.fn();

    await streamLocalChatCompletion(
      {
        requestId: 'stream-abort',
        serverUrl: 'http://localhost:1234/v1',
        model: 'qwen2.5-7b-instruct-uncensored',
        messages: [{ role: 'user', content: 'Hello' }],
      },
      {
        onThinking: () => undefined,
        onDelta: () => undefined,
        onDone,
        onError,
      },
      controller.signal,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('Request aborted');
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('proxyClient & LocalTranslator', () => {
  function setupChromeProxyMock() {
    const portMessages: unknown[] = [];
    const messageListeners = new Set<(msg: unknown) => void>();
    const disconnectListeners = new Set<() => void>();

    const mockPort = {
      name: LOCAL_STREAM_PORT,
      postMessage: vi.fn((msg: unknown) => {
        portMessages.push(msg);
      }),
      disconnect: vi.fn(),
      onMessage: {
        addListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.add(fn)),
        removeListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.delete(fn)),
      },
      onDisconnect: {
        addListener: vi.fn((fn: () => void) => disconnectListeners.add(fn)),
        removeListener: vi.fn((fn: () => void) => disconnectListeners.delete(fn)),
      },
      emitMessage(msg: unknown) {
        for (const fn of [...messageListeners]) fn(msg);
      },
      emitDisconnect() {
        for (const fn of [...disconnectListeners]) fn();
      },
    };

    const sendMessage = vi.fn();
    const connect = vi.fn(() => mockPort);

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
        connect,
        lastError: undefined,
      },
    });

    return { mockPort, portMessages, sendMessage, connect, messageListeners, disconnectListeners };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('proxies listModels and testConnection via chrome.runtime.sendMessage', async () => {
    const { sendMessage } = setupChromeProxyMock();

    sendMessage.mockResolvedValueOnce({ ok: true, models: [{ id: 'qwen3.5-4b' }] });
    await expect(listModelsViaBackground('http://localhost:1234/v1/')).resolves.toEqual([
      { id: 'qwen3.5-4b' },
    ]);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'LOCAL_LIST_MODELS',
      serverUrl: 'http://localhost:1234/v1',
    });

    sendMessage.mockResolvedValueOnce({
      ok: true,
      reachable: true,
      models: [{ id: 'qwen3.5-4b' }],
      selectedModel: 'qwen3.5-4b',
      modelLoaded: true,
    });
    const conn = await testConnectionViaBackground('http://localhost:1234/v1', 'qwen3.5-4b');
    expect(conn.ok).toBe(true);
  });

  it('streams over LOCAL_STREAM_PORT, forwards abort, and cleans up listeners', async () => {
    const { mockPort, messageListeners, disconnectListeners } = setupChromeProxyMock();
    const controller = new AbortController();

    const promise = streamChatCompletionViaBackground(
      {
        requestId: 'r-abort',
        serverUrl: 'http://localhost:1234/v1',
        model: 'qwen2.5-7b-instruct-uncensored',
        messages: [{ role: 'user', content: 'Hi' }],
      },
      {},
      controller.signal,
    );

    expect(mockPort.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'start' }),
    );
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockPort.postMessage).toHaveBeenCalledWith({ type: 'abort', requestId: 'r-abort' });
    expect(mockPort.disconnect).toHaveBeenCalled();
    expect(messageListeners.size).toBe(0);
    expect(disconnectListeners.size).toBe(0);
  });

  it('LocalTranslator passes through same-language text and streams translations', async () => {
    const { mockPort, connect } = setupChromeProxyMock();

    const translator = new LocalTranslator({
      serverUrl: 'http://localhost:1234/v1',
      modelName: 'qwen2.5-7b-instruct-uncensored',
    });

    const passthrough = await translator.translate({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'en',
    });
    expect(passthrough).toBe('Hello');
    expect(connect).not.toHaveBeenCalled();

    const chunks: Array<[string, string]> = [];
    const thinkingStates: boolean[] = [];

    const translatePromise = translator.translate({
      text: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'fr',
      onThinking: (active) => thinkingStates.push(active),
      onChunk: (acc, delta) => chunks.push([acc, delta]),
    });

    const startCall = mockPort.postMessage.mock.calls[0]?.[0] as {
      type: string;
      payload: LocalChatCompletionRequest;
    };
    expect(startCall.type).toBe('start');
    expect(startCall.payload.messages[0]?.content).toContain('strictly as data');
    expect(startCall.payload.messages[1]?.content).toContain('<source_text>\nHello\n</source_text>');

    const requestId = startCall.payload.requestId;
    mockPort.emitMessage({ type: 'thinking', requestId, active: true });
    mockPort.emitMessage({ type: 'thinking', requestId, active: false });
    mockPort.emitMessage({ type: 'delta', requestId, text: 'Bon' });
    mockPort.emitMessage({ type: 'delta', requestId, text: 'jour' });
    mockPort.emitMessage({ type: 'done', requestId, content: 'Bonjour' });

    await expect(translatePromise).resolves.toBe('Bonjour');
    expect(thinkingStates).toEqual([true, false]);
    expect(chunks).toEqual([
      ['Bon', 'Bon'],
      ['Bonjour', 'jour'],
    ]);
  });

  it('LocalTranslator uses TranslateGemma raw /completions prompt format for translategemma models', async () => {
    const { mockPort } = setupChromeProxyMock();

    const translator = new LocalTranslator({
      serverUrl: 'http://localhost:1234/v1',
      modelName: 'translategemma-12b-it',
    });

    const translatePromise = translator.translate({
      text: 'Hello world',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });

    const startCall = mockPort.postMessage.mock.calls[0]?.[0] as {
      type: string;
      payload: LocalChatCompletionRequest;
    };
    expect(startCall.type).toBe('start');
    expect(startCall.payload.rawPrompt).toContain(
      '<start_of_turn>user\nYou are a professional English (en) to Chinese (zh-Hans) translator.',
    );
    expect(startCall.payload.rawPrompt).toContain('\n\n\nHello world<end_of_turn>\n<start_of_turn>model\n');
    expect(startCall.payload.stop).toEqual(['<end_of_turn>']);

    mockPort.emitMessage({
      type: 'done',
      requestId: startCall.payload.requestId,
      content: '你好世界',
    });

    await expect(translatePromise).resolves.toBe('你好世界');
  });
});
