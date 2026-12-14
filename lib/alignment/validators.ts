import type { AlignedPhrase, GrammarExample, GrammarPoint } from '../types';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrapMarkdownJsonFence(input: string): string {
  const match = input.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i);
  return match?.[1] !== undefined ? match[1].trim() : input;
}

function extractEmbeddedJsonObject(input: string): string | null {
  const fenceMatches = [...input.matchAll(/```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```/gi)];
  for (let i = fenceMatches.length - 1; i >= 0; i -= 1) {
    const candidate = fenceMatches[i]?.[1]?.trim();
    if (candidate && candidate.startsWith('{')) {
      return candidate;
    }
  }

  let lastObject: string | null = null;
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        lastObject = input.slice(start, i + 1);
        start = -1;
      }
    }
  }
  return lastObject;
}

function parseJsonInput(raw: unknown, context: string): unknown {
  if (typeof raw === 'string') {
    const trimmed = unwrapMarkdownJsonFence(raw.trim());
    if (trimmed.length === 0) {
      throw new Error(`Invalid ${context} payload: empty JSON string`);
    }
    try {
      return JSON.parse(trimmed) as unknown;
    } catch (error) {
      const extracted = extractEmbeddedJsonObject(trimmed);
      if (extracted) {
        try {
          return JSON.parse(extracted) as unknown;
        } catch {
          // Fall through to original parse error.
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid ${context} payload: malformed JSON (${message})`);
    }
  }
  return raw;
}

/**
 * Strictly parses and validates an alignment payload (`{ groups: AlignedPhrase[] }`).
 * Throws an Error on malformed JSON, missing fields, wrong types, duplicate groupIds, or empty/invalid arrays.
 */
export function parseAndValidateAlignmentPayload(raw: unknown): AlignedPhrase[] {
  const parsed = parseJsonInput(raw, 'alignment');
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid alignment payload: root must be a JSON object');
  }

  const { groups } = parsed;
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new Error('Invalid alignment payload: "groups" must be a non-empty array');
  }

  const seenGroupIds = new Set<number>();
  const validated: AlignedPhrase[] = [];

  for (let i = 0; i < groups.length; i += 1) {
    const item = groups[i];
    if (!isPlainRecord(item)) {
      throw new Error(`Invalid alignment payload: groups[${i}] must be an object`);
    }

    const { groupId, phrases } = item;
    if (typeof groupId !== 'number' || !Number.isInteger(groupId) || groupId < 1) {
      throw new Error(
        `Invalid alignment payload: groups[${i}].groupId must be a positive integer`,
      );
    }
    if (seenGroupIds.has(groupId)) {
      throw new Error(`Invalid alignment payload: duplicate groupId ${groupId}`);
    }
    seenGroupIds.add(groupId);

    if (!isPlainRecord(phrases)) {
      throw new Error(`Invalid alignment payload: groups[${i}].phrases must be an object`);
    }

    const entries = Object.entries(phrases);
    if (entries.length === 0) {
      throw new Error(
        `Invalid alignment payload: groups[${i}].phrases must contain at least one entry`,
      );
    }

    const normalizedPhrases: Record<string, string> = {};
    for (const [key, value] of entries) {
      if (key.trim().length === 0) {
        throw new Error(`Invalid alignment payload: groups[${i}].phrases has an empty key`);
      }
      if (typeof value !== 'string') {
        throw new Error(
          `Invalid alignment payload: groups[${i}].phrases["${key}"] must be a string`,
        );
      }
      if (value.trim().length === 0) {
        if (key === 'source') {
          throw new Error(
            `Invalid alignment payload: groups[${i}].phrases["source"] must be a non-empty string`,
          );
        }
        // Allow empty target phrases (e.g., when a language has no equivalent for an article)
        // by omitting them so other languages in the group still verify.
        continue;
      }
      normalizedPhrases[key] = value;
    }

    if (typeof normalizedPhrases.source !== 'string') {
      throw new Error(
        `Invalid alignment payload: groups[${i}].phrases must include "source"`,
      );
    }

    validated.push({
      groupId,
      phrases: normalizedPhrases,
    });
  }

  return validated;
}

/**
 * Strictly parses and validates an on-demand single-phrase match payload (`{ matches: Record<string, string> }`).
 * Empty strings are omitted so unmatched rows quietly skip highlighting.
 */
export function parseAndValidateMatchPhrasePayload(raw: unknown): Record<string, string> {
  const parsed = parseJsonInput(raw, 'phrase match');
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid phrase match payload: root must be a JSON object');
  }

  const { matches } = parsed;
  if (!isPlainRecord(matches)) {
    throw new Error('Invalid phrase match payload: "matches" must be an object');
  }

  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(matches)) {
    if (key.trim().length === 0) {
      throw new Error('Invalid phrase match payload: matches has an empty key');
    }
    if (typeof value !== 'string') {
      throw new Error(`Invalid phrase match payload: matches["${key}"] must be a string`);
    }
    if (value.trim().length > 0) {
      normalized[key] = value;
    }
  }

  return normalized;
}

/**
 * Strictly parses and validates a grammar explanation payload (`{ points: GrammarPoint[] }`).
 * Throws an Error on malformed JSON, missing fields, wrong types, or empty/invalid arrays.
 */
export function parseAndValidateGrammarPayload(raw: unknown): { points: GrammarPoint[] } {
  const parsed = parseJsonInput(raw, 'grammar');
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid grammar payload: root must be a JSON object');
  }

  const { points } = parsed;
  if (!Array.isArray(points) || points.length === 0) {
    throw new Error('Invalid grammar payload: "points" must be a non-empty array');
  }

  const validatedPoints: GrammarPoint[] = [];

  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    if (!isPlainRecord(point)) {
      throw new Error(`Invalid grammar payload: points[${i}] must be an object`);
    }

    const { title, explanation, examples } = point;
    if (typeof title !== 'string' || title.trim().length === 0) {
      throw new Error(`Invalid grammar payload: points[${i}].title must be a non-empty string`);
    }
    if (typeof explanation !== 'string' || explanation.trim().length === 0) {
      throw new Error(
        `Invalid grammar payload: points[${i}].explanation must be a non-empty string`,
      );
    }
    if (!Array.isArray(examples) || examples.length < 2 || examples.length > 3) {
      throw new Error(
        `Invalid grammar payload: points[${i}].examples must contain 2 to 3 examples`,
      );
    }

    const validatedExamples: GrammarExample[] = [];
    for (let j = 0; j < examples.length; j += 1) {
      const example = examples[j];
      if (!isPlainRecord(example)) {
        throw new Error(
          `Invalid grammar payload: points[${i}].examples[${j}] must be an object`,
        );
      }

      const { sentence, translation } = example;
      if (typeof sentence !== 'string' || sentence.trim().length === 0) {
        throw new Error(
          `Invalid grammar payload: points[${i}].examples[${j}].sentence must be a non-empty string`,
        );
      }

      if (translation !== undefined && translation !== null) {
        if (typeof translation !== 'string' || translation.trim().length === 0) {
          throw new Error(
            `Invalid grammar payload: points[${i}].examples[${j}].translation must be a non-empty string when provided`,
          );
        }
        validatedExamples.push({
          sentence: sentence.trim(),
          translation: translation.trim(),
        });
      } else {
        validatedExamples.push({
          sentence: sentence.trim(),
        });
      }
    }

    validatedPoints.push({
      title: title.trim(),
      explanation: explanation.trim(),
      examples: validatedExamples,
    });
  }

  return { points: validatedPoints };
}
