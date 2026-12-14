import {
  GRAMMAR_JSON_SCHEMA,
  buildAlignmentJsonSchema,
  buildAlignmentMessages,
  buildGrammarMessages,
  buildVerifiedAlignment,
  parseAndValidateAlignmentPayload,
  parseAndValidateGrammarPayload,
} from '@/lib/alignment';
import type { LocalChatMessage, LocalJsonSchemaFormat } from '@/lib/messaging/protocol';
import type {
  AlignRequest,
  AlignmentResult,
  ExplainGrammarRequest,
  GrammarExplanation,
  Reasoner,
  ThinkingMode,
} from '@/lib/types';
import { streamChatCompletionViaBackground, testConnectionViaBackground } from './proxyClient';
import { stripThinkingBlocks } from './thinkingParser';
import { shouldEnableThinking } from './translator';

export interface LocalReasonerOptions {
  serverUrl: string;
  modelName: string;
  thinkingMode: ThinkingMode;
}

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tm-reason-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Reasoner implementation backed by a local OpenAI-compatible server via the background proxy.
 */
export class LocalReasoner implements Reasoner {
  readonly engine = 'local' as const;
  readonly modelName: string;
  private readonly serverUrl: string;
  private readonly thinkingMode: ThinkingMode;

  constructor(options: LocalReasonerOptions) {
    this.serverUrl = options.serverUrl;
    this.modelName = options.modelName;
    this.thinkingMode = options.thinkingMode;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const result = await testConnectionViaBackground(this.serverUrl, this.modelName);
      return Boolean(result.ok && result.reachable && result.modelLoaded);
    } catch {
      return false;
    }
  }

  private async runStructuredStream(
    messages: LocalChatMessage[],
    responseFormat: LocalJsonSchemaFormat | undefined,
    enableThinking: boolean,
    options?: {
      signal?: AbortSignal;
      onThinking?: (isThinking: boolean) => void;
    },
  ): Promise<string | null> {
    if (options?.signal?.aborted) {
      return null;
    }

    let accumulated = '';
    try {
      const finalContent = await streamChatCompletionViaBackground(
        {
          requestId: createRequestId(),
          serverUrl: this.serverUrl,
          model: this.modelName,
          messages,
          enableThinking,
          ...(responseFormat ? { responseFormat } : {}),
        },
        {
          onThinking: (active) => {
            options?.onThinking?.(active);
          },
          onDelta: (delta) => {
            accumulated += delta;
          },
        },
        options?.signal,
      );

      if (options?.signal?.aborted) {
        return null;
      }

      const cleaned = stripThinkingBlocks(finalContent || accumulated);
      return cleaned.length > 0 ? cleaned : null;
    } catch {
      return null;
    }
  }

  async align(request: AlignRequest): Promise<AlignmentResult | null> {
    if (!request.sourceText.trim() || request.targets.length === 0 || request.signal?.aborted) {
      return null;
    }

    const messages = buildAlignmentMessages(request);
    const schema = buildAlignmentJsonSchema(request.targets.map((target) => target.language));
    const enableThinking = shouldEnableThinking(this.thinkingMode, 'align');

    const rawOutput = await this.runStructuredStream(
      messages,
      enableThinking
        ? undefined
        : {
            type: 'json_schema',
            json_schema: {
              name: 'phrase_alignment',
              strict: true,
              schema,
            },
          },
      enableThinking,
      {
        signal: request.signal,
        onThinking: request.onThinking,
      },
    );

    if (rawOutput === null) {
      return null;
    }

    try {
      const groups = parseAndValidateAlignmentPayload(rawOutput);
      const rowTexts: Record<string, string> = {
        source: request.sourceText,
      };
      for (const target of request.targets) {
        rowTexts[target.language] = target.text;
      }
      return buildVerifiedAlignment(groups, rowTexts);
    } catch {
      return null;
    }
  }

  async explainGrammar(request: ExplainGrammarRequest): Promise<GrammarExplanation | null> {
    if (!request.targetText.trim() || request.signal?.aborted) {
      return null;
    }

    const messages = buildGrammarMessages(request);
    const enableThinking = shouldEnableThinking(this.thinkingMode, 'grammar');

    const rawOutput = await this.runStructuredStream(
      messages,
      enableThinking
        ? undefined
        : {
            type: 'json_schema',
            json_schema: {
              name: 'grammar_explanation',
              strict: true,
              schema: GRAMMAR_JSON_SCHEMA,
            },
          },
      enableThinking,
      {
        signal: request.signal,
        onThinking: request.onThinking,
      },
    );

    if (rawOutput === null) {
      return null;
    }

    try {
      const validated = parseAndValidateGrammarPayload(rawOutput);
      return {
        targetLanguage: request.targetLanguage,
        explanationLanguage: request.explanationLanguage,
        points: validated.points,
      };
    } catch {
      return null;
    }
  }
}
