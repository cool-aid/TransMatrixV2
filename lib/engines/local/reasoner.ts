import type { LocalChatMessage } from '@/lib/messaging/protocol';
import type {
  AlignRequest, AlignmentResult, ExplainGrammarRequest,
  GrammarExplanation, MatchPhraseRequest, Reasoner,
} from '@/lib/types';
import { createRequestId, runAlign, runExplainGrammar, runMatchPhrase, type StructuredPromptFn } from '../shared';
import { streamChatCompletionViaBackground, testConnectionViaBackground } from './proxyClient';
import { stripThinkingBlocks } from './thinkingParser';

export interface LocalReasonerOptions { serverUrl: string; modelName: string; }

export class LocalReasoner implements Reasoner {
  readonly engine = 'local' as const;
  readonly modelName: string;
  private readonly serverUrl: string;

  constructor(options: LocalReasonerOptions) {
    this.serverUrl = options.serverUrl;
    this.modelName = options.modelName;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const r = await testConnectionViaBackground(this.serverUrl, this.modelName);
      return Boolean(r.ok && r.reachable && r.modelLoaded);
    } catch { return false; }
  }

  private promptFn(req: { signal?: AbortSignal; onThinking?: (t: boolean) => void }): StructuredPromptFn {
    return async (messages: LocalChatMessage[], name, schema) => {
      if (req.signal?.aborted) return null;
      let accumulated = '';
      try {
        const finalContent = await streamChatCompletionViaBackground(
          {
            requestId: createRequestId('tm-reason'), serverUrl: this.serverUrl, model: this.modelName, messages,
            responseFormat: { type: 'json_schema', json_schema: { name, strict: true, schema } },
          },
          { onThinking: (active) => req.onThinking?.(active), onDelta: (d) => { accumulated += d; } },
          req.signal,
        );
        if (req.signal?.aborted) return null;
        const cleaned = stripThinkingBlocks(finalContent || accumulated);
        return cleaned.length > 0 ? cleaned : null;
      } catch { return null; }
    };
  }

  align(req: AlignRequest): Promise<AlignmentResult | null> { return runAlign(req, this.promptFn(req), true); }
  matchPhrase(req: MatchPhraseRequest): Promise<AlignmentResult | null> { return runMatchPhrase(req, this.promptFn(req)); }
  explainGrammar(req: ExplainGrammarRequest): Promise<GrammarExplanation | null> { return runExplainGrammar(req, this.promptFn(req)); }
}
