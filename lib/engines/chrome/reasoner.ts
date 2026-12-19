import {
  ALIGNMENT_JSON_SCHEMA,
  GRAMMAR_JSON_SCHEMA,
  buildAlignmentMessages,
  buildGrammarMessages,
  buildMatchPhraseJsonSchema,
  buildMatchPhraseMessages,
  buildVerifiedAlignment,
  buildVerifiedPhraseMatch,
  parseAndValidateAlignmentPayload,
  parseAndValidateGrammarPayload,
  parseAndValidateMatchPhrasePayload,
  type AlignmentPromptMessage,
} from '../../alignment';
import type {
  AlignRequest,
  AlignmentResult,
  DownloadProgress,
  ExplainGrammarRequest,
  GrammarExplanation,
  MatchPhraseRequest,
  Reasoner,
} from '../../types';
import { createDownloadMonitor, getBuiltInAiBrand, isUsableAvailability } from './shared';
import { getChromeLanguageModelApi, type ChromeLanguageModelSession } from './types';

export class ChromeReasoner implements Reasoner {
  readonly engine = 'chrome' as const;
  get modelName(): string {
    return getBuiltInAiBrand().languageModelName;
  }

  async isAvailable(): Promise<boolean> {
    const api = getChromeLanguageModelApi();
    if (!api || typeof api.availability !== 'function') {
      return false;
    }
    try {
      const status = await api.availability();
      return isUsableAvailability(status);
    } catch {
      return false;
    }
  }

  private async runStructuredPrompt(
    messages: AlignmentPromptMessage[],
    responseConstraint: Record<string, unknown>,
    options?: {
      signal?: AbortSignal;
      onProgress?: (progress: DownloadProgress) => void;
    },
  ): Promise<string | null> {
    if (options?.signal?.aborted) {
      return null;
    }

    const api = getChromeLanguageModelApi();
    if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
      return null;
    }

    let session: ChromeLanguageModelSession | undefined;
    try {
      const status = await api.availability();
      if (!isUsableAvailability(status) || options?.signal?.aborted) {
        return null;
      }

      const initialPrompts = messages.filter((m) => m.role === 'system');
      const userPrompt = messages
        .filter((m) => m.role !== 'system')
        .map((m) => m.content)
        .join('\n\n');

      const monitor =
        status === 'available'
          ? undefined
          : createDownloadMonitor('language-model', options?.onProgress);
      const baseCreateOptions = {
        ...(initialPrompts.length > 0 ? { initialPrompts } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(monitor ? { monitor } : {}),
      };

      try {
        session = await api.create({
          ...baseCreateOptions,
          temperature: 0,
          topK: 1,
        });
      } catch (createError) {
        if (options?.signal?.aborted) {
          return null;
        }
        // Fallback when a browser's LanguageModel.create rejects explicit sampling params.
        session = await api.create(baseCreateOptions);
        void createError;
      }

      if (options?.signal?.aborted) {
        return null;
      }

      return await session.prompt(userPrompt, {
        responseConstraint,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    } catch {
      // Never throw from ChromeReasoner so translation continues uninterrupted.
      return null;
    } finally {
      session?.destroy?.();
    }
  }

  async align(request: AlignRequest): Promise<AlignmentResult | null> {
    if (!request.sourceText.trim() || request.targets.length === 0) {
      return null;
    }

    const messages = buildAlignmentMessages(request);
    const rawOutput = await this.runStructuredPrompt(messages, ALIGNMENT_JSON_SCHEMA, {
      signal: request.signal,
      onProgress: request.onProgress,
    });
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

  async matchPhrase(request: MatchPhraseRequest): Promise<AlignmentResult | null> {
    const otherRows = request.rows.filter((row) => row.rowKey !== request.selectedRowKey);
    if (!request.selectedText.trim() || otherRows.length === 0 || request.signal?.aborted) {
      return null;
    }

    const messages = buildMatchPhraseMessages(request);
    const schema = buildMatchPhraseJsonSchema(otherRows.map((row) => row.rowKey));
    const rawOutput = await this.runStructuredPrompt(messages, schema, {
      signal: request.signal,
      onProgress: request.onProgress,
    });
    if (rawOutput === null) {
      return null;
    }

    try {
      const rawMatches = parseAndValidateMatchPhrasePayload(rawOutput);
      const rowTexts: Record<string, string> = {};
      for (const row of request.rows) {
        rowTexts[row.rowKey] = row.text;
      }
      return buildVerifiedPhraseMatch(
        {
          rowKey: request.selectedRowKey,
          start: request.selectedStart,
          end: request.selectedEnd,
          text: request.selectedText,
        },
        rawMatches,
        rowTexts,
      );
    } catch {
      return null;
    }
  }

  async explainGrammar(request: ExplainGrammarRequest): Promise<GrammarExplanation | null> {
    if (!request.sourceText.trim()) {
      return null;
    }

    const messages = buildGrammarMessages(request);
    const rawOutput = await this.runStructuredPrompt(messages, GRAMMAR_JSON_SCHEMA, {
      signal: request.signal,
      onProgress: request.onProgress,
    });
    if (rawOutput === null) {
      return null;
    }

    try {
      const validated = parseAndValidateGrammarPayload(rawOutput);
      return {
        sourceLanguage: request.sourceLanguage,
        explanationLanguage: request.explanationLanguage,
        points: validated.points,
      };
    } catch {
      return null;
    }
  }
}
