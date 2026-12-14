import { MAX_SELECTION_LENGTH } from '../constants';
import type { LanguageCode, SourceLanguage } from '../types';

export interface TruncatedSelection {
  text: string;
  wasTruncated: boolean;
  originalLength: number;
}

export interface SessionCacheKeyParams {
  text: string;
  sourceLanguage: SourceLanguage;
  targetLanguages: readonly LanguageCode[];
  engineKey: string;
}

/**
 * Normalizes line endings (`\r\n` / `\r` -> `\n`) and trims surrounding whitespace.
 */
export function normalizeSelectionText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

/**
 * Normalizes and trims selection text, capping it at MAX_SELECTION_LENGTH (2000 characters)
 * without splitting a trailing UTF-16 surrogate pair.
 */
export function truncateSelection(text: string): TruncatedSelection {
  const normalized = normalizeSelectionText(text);
  const originalLength = normalized.length;

  if (originalLength <= MAX_SELECTION_LENGTH) {
    return {
      text: normalized,
      wasTruncated: false,
      originalLength,
    };
  }

  let end = MAX_SELECTION_LENGTH;
  const lastCodeUnit = normalized.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }

  return {
    text: normalized.slice(0, end),
    wasTruncated: true,
    originalLength,
  };
}

/**
 * Builds a deterministic, collision-free session cache key from normalized text,
 * source language, ordered target languages, and engine key.
 */
export function buildSessionCacheKey(params: SessionCacheKeyParams): string {
  const normalizedText = normalizeSelectionText(params.text);
  return JSON.stringify([
    params.engineKey,
    params.sourceLanguage,
    [...params.targetLanguages],
    normalizedText,
  ]);
}
