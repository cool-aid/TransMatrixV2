import type { AlignmentPromptMessage } from '../../alignment';
import type {
  AlignRequest, AlignmentResult, DownloadProgress,
  ExplainGrammarRequest, GrammarExplanation, MatchPhraseRequest, Reasoner,
} from '../../types';
import { runAlign, runExplainGrammar, runMatchPhrase, type StructuredPromptFn } from '../shared';
import { createDownloadMonitor, getBuiltInAiBrand, isUsableAvailability } from './shared';
import type { ChromeLanguageModelSession } from './types';

export class ChromeReasoner implements Reasoner {
  readonly engine = 'chrome' as const;
  get modelName(): string { return getBuiltInAiBrand().languageModelName; }

  async isAvailable(): Promise<boolean> {
    const api = globalThis.LanguageModel;
    if (!api || typeof api.availability !== 'function') return false;
    try { return isUsableAvailability(await api.availability()); } catch { return false; }
  }

  private promptFn(req: { signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void }): StructuredPromptFn {
    return async (messages: AlignmentPromptMessage[], _name, responseConstraint) => {
      const api = globalThis.LanguageModel;
      if (req.signal?.aborted || !api || typeof api.availability !== 'function' || typeof api.create !== 'function') return null;
      let session: ChromeLanguageModelSession | undefined;
      try {
        const status = await api.availability();
        if (!isUsableAvailability(status) || req.signal?.aborted) return null;

        const initialPrompts = messages.filter((m) => m.role === 'system');
        const userPrompt = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n');
        const monitor = status === 'available' ? undefined : createDownloadMonitor('language-model', req.onProgress);
        const baseOpts = {
          ...(initialPrompts.length > 0 ? { initialPrompts } : {}),
          ...(req.signal ? { signal: req.signal } : {}),
          ...(monitor ? { monitor } : {}),
        };
        try { session = await api.create({ ...baseOpts, temperature: 0, topK: 1 }); }
        catch {
          if (req.signal?.aborted) return null;
          session = await api.create(baseOpts);
        }
        if (req.signal?.aborted) return null;
        return await session.prompt(userPrompt, { responseConstraint, ...(req.signal ? { signal: req.signal } : {}) });
      } catch { return null; }
      finally { session?.destroy?.(); }
    };
  }

  align(req: AlignRequest): Promise<AlignmentResult | null> { return runAlign(req, this.promptFn(req), false); }
  matchPhrase(req: MatchPhraseRequest): Promise<AlignmentResult | null> { return runMatchPhrase(req, this.promptFn(req)); }
  explainGrammar(req: ExplainGrammarRequest): Promise<GrammarExplanation | null> { return runExplainGrammar(req, this.promptFn(req)); }
}
