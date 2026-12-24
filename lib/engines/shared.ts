import {
  ALIGNMENT_JSON_SCHEMA, GRAMMAR_JSON_SCHEMA, buildAlignmentJsonSchema,
  buildAlignmentMessages, buildGrammarMessages, buildMatchPhraseJsonSchema,
  buildMatchPhraseMessages, buildVerifiedAlignment, buildVerifiedPhraseMatch,
  parseAndValidateAlignmentPayload, parseAndValidateGrammarPayload,
  parseAndValidateMatchPhrasePayload, type AlignmentPromptMessage,
} from '@/lib/alignment';
import type {
  AlignRequest, AlignmentResult, ExplainGrammarRequest,
  GrammarExplanation, MatchPhraseRequest,
} from '@/lib/types';

export function createAbortError(message = 'The operation was aborted.'): Error {
  return typeof DOMException !== 'undefined'
    ? new DOMException(message, 'AbortError')
    : Object.assign(new Error(message), { name: 'AbortError' });
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError();
}

export const isAbortError = (error: unknown): boolean =>
  (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';

export function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal, msg?: string): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError(msg));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(createAbortError(msg));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

export const createRequestId = (prefix = 'tm'): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export type StructuredPromptFn = (
  messages: AlignmentPromptMessage[],
  schemaName: string,
  schema: Record<string, unknown>,
) => Promise<string | null>;

async function runParsed<T>(
  promptFn: StructuredPromptFn,
  messages: AlignmentPromptMessage[],
  schemaName: string,
  schema: Record<string, unknown>,
  parse: (raw: string) => T,
): Promise<T | null> {
  const raw = await promptFn(messages, schemaName, schema);
  if (raw === null) return null;
  try { return parse(raw); } catch { return null; }
}

export function runAlign(
  req: AlignRequest,
  promptFn: StructuredPromptFn,
  dynamicSchema: boolean,
): Promise<AlignmentResult | null> {
  if (!req.sourceText.trim() || req.targets.length === 0 || req.signal?.aborted) return Promise.resolve(null);
  const schema = dynamicSchema ? buildAlignmentJsonSchema(req.targets.map((t) => t.language)) : ALIGNMENT_JSON_SCHEMA;
  return runParsed(promptFn, buildAlignmentMessages(req), 'phrase_alignment', schema, (raw) => {
    const rowTexts: Record<string, string> = { source: req.sourceText };
    for (const target of req.targets) rowTexts[target.language] = target.text;
    return buildVerifiedAlignment(parseAndValidateAlignmentPayload(raw), rowTexts);
  });
}

export function runMatchPhrase(
  req: MatchPhraseRequest,
  promptFn: StructuredPromptFn,
): Promise<AlignmentResult | null> {
  const otherRows = req.rows.filter((r) => r.rowKey !== req.selectedRowKey);
  if (!req.selectedText.trim() || otherRows.length === 0 || req.signal?.aborted) return Promise.resolve(null);
  const schema = buildMatchPhraseJsonSchema(otherRows.map((r) => r.rowKey));
  return runParsed(promptFn, buildMatchPhraseMessages(req), 'phrase_match', schema, (raw) =>
    buildVerifiedPhraseMatch(
      { rowKey: req.selectedRowKey, start: req.selectedStart, end: req.selectedEnd, text: req.selectedText },
      parseAndValidateMatchPhrasePayload(raw),
      Object.fromEntries(req.rows.map((r) => [r.rowKey, r.text])),
    ),
  );
}

export function runExplainGrammar(
  req: ExplainGrammarRequest,
  promptFn: StructuredPromptFn,
): Promise<GrammarExplanation | null> {
  if (!req.sourceText.trim() || req.signal?.aborted) return Promise.resolve(null);
  return runParsed(promptFn, buildGrammarMessages(req), 'grammar_explanation', GRAMMAR_JSON_SCHEMA, (raw) => ({
    sourceLanguage: req.sourceLanguage,
    explanationLanguage: req.explanationLanguage,
    points: parseAndValidateGrammarPayload(raw).points,
  }));
}
