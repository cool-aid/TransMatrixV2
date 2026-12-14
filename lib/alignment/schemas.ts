import { SUPPORTED_LANGUAGE_CODES } from '../constants';
import type { LanguageCode } from '../types';

/**
 * JSON Schema for multi-language phrase alignment output.
 * Compatible with both Chrome Prompt API `responseConstraint` and OpenAI `response_format: json_schema`.
 */
export const ALIGNMENT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'Aligned phrase groups across the source text ("source") and each target language code. Segment Chinese (zh) and Japanese (ja) by semantic meaning rather than spaces, and copy each phrase verbatim from its row text.',
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          groupId: {
            type: 'integer',
            minimum: 1,
            description: 'Sequential 1-based identifier linking matching phrases across rows.',
          },
          phrases: {
            type: 'object',
            description:
              'Map from "source" and each target language code to the exact verbatim phrase substring in that row. Segment Chinese and Japanese phrases by meaning rather than spaces.',
            properties: {
              source: { type: 'string' },
            },
            required: ['source'],
            additionalProperties: { type: 'string' },
          },
        },
        required: ['groupId', 'phrases'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
};

/**
 * Builds a compact JSON Schema for on-demand single-phrase matching across the other rows.
 * Only requests matching substrings for the non-selected rows to minimize tokens and latency.
 */
export function buildMatchPhraseJsonSchema(
  otherRowKeys: readonly string[],
): Record<string, unknown> {
  const uniqueKeys = Array.from(new Set(otherRowKeys)).filter((key) => key.trim().length > 0);
  const matchProperties: Record<string, unknown> = {};
  for (const key of uniqueKeys) {
    matchProperties[key] = { type: 'string' };
  }

  return {
    type: 'object',
    description:
      'Exact corresponding verbatim phrase substring in each of the other language rows for the selected phrase.',
    properties: {
      matches: {
        type: 'object',
        properties: matchProperties,
        required: uniqueKeys,
        additionalProperties: false,
      },
    },
    required: ['matches'],
    additionalProperties: false,
  };
}

/**
 * Builds an alignment JSON Schema specialized to exact target language keys
 * (helpful for strict OpenAI-compatible servers that require enumerated properties).
 */
export function buildAlignmentJsonSchema(
  targetLanguages: readonly LanguageCode[],
): Record<string, unknown> {
  const uniqueTargets = Array.from(new Set(targetLanguages)).filter((code) =>
    SUPPORTED_LANGUAGE_CODES.includes(code),
  );
  const phraseProperties: Record<string, unknown> = {
    source: { type: 'string' },
  };
  for (const code of uniqueTargets) {
    phraseProperties[code] = { type: 'string' };
  }

  return {
    type: 'object',
    description: ALIGNMENT_JSON_SCHEMA.description,
    properties: {
      groups: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            groupId: { type: 'integer', minimum: 1 },
            phrases: {
              type: 'object',
              properties: phraseProperties,
              required: ['source', ...uniqueTargets],
              additionalProperties: false,
            },
          },
          required: ['groupId', 'phrases'],
          additionalProperties: false,
        },
      },
    },
    required: ['groups'],
    additionalProperties: false,
  };
}

/**
 * JSON Schema for grammar explanation output (2-3 examples per grammar point).
 * Compatible with both Chrome Prompt API `responseConstraint` and OpenAI `response_format: json_schema`.
 */
export const GRAMMAR_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'Key grammar points observed in the original text, each with an explanation and 2-3 example sentences.',
  properties: {
    points: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          explanation: { type: 'string' },
          examples: {
            type: 'array',
            minItems: 2,
            maxItems: 3,
            items: {
              type: 'object',
              properties: {
                sentence: { type: 'string' },
                translation: { type: 'string' },
              },
              required: ['sentence'],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'explanation', 'examples'],
        additionalProperties: false,
      },
    },
  },
  required: ['points'],
  additionalProperties: false,
};
