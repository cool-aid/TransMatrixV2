import type { ConnectionTestResult, LocalModelInfo } from '../types';

export const LOCAL_STREAM_PORT = 'transmatrix-local-stream' as const;

export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LocalJsonSchemaFormat {
  type: 'json_schema';
  json_schema: {
    name: string;
    strict: boolean;
    schema: Record<string, unknown>;
  };
}

export interface LocalChatCompletionRequest {
  requestId: string;
  serverUrl: string;
  model: string;
  messages: LocalChatMessage[];
  enableThinking: boolean;
  responseFormat?: LocalJsonSchemaFormat;
}

export type RuntimeMessage =
  | {
      type: 'TRANSLATE_SELECTION';
      text: string;
    }
  | {
      type: 'LOCAL_LIST_MODELS';
      serverUrl: string;
    }
  | {
      type: 'LOCAL_TEST_CONNECTION';
      serverUrl: string;
      preferredModel?: string;
    }
  | {
      type: 'LOCAL_CHAT_COMPLETION';
      payload: LocalChatCompletionRequest;
    };

export type LocalListModelsResponse =
  | { ok: true; models: LocalModelInfo[] }
  | { ok: false; error: string };

export type LocalTestConnectionResponse = ConnectionTestResult;

export type LocalChatCompletionResponse =
  | { ok: true; content: string; thinking?: string }
  | { ok: false; error: string };

export type LocalStreamClientMessage =
  | {
      type: 'start';
      payload: LocalChatCompletionRequest;
    }
  | {
      type: 'abort';
      requestId: string;
    };

export type LocalStreamServerMessage =
  | {
      type: 'thinking';
      requestId: string;
      active: boolean;
    }
  | {
      type: 'delta';
      requestId: string;
      text: string;
    }
  | {
      type: 'done';
      requestId: string;
      content: string;
    }
  | {
      type: 'error';
      requestId: string;
      error: string;
    };
