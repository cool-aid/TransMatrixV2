import type {
  AlignedPhrase,
  AlignmentResult,
  VerifiedRowAlignment,
  VerifiedSpan,
} from '../types';

interface CandidateSpan {
  start: number;
  end: number;
  boundaryScore: number;
}

const ASCII_WORD_CHAR = /[A-Za-z0-9]/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isBoundaryAligned(rowText: string, start: number, end: number): boolean {
  const firstChar = rowText[start];
  const lastChar = rowText[end - 1];
  const prevChar = start > 0 ? rowText[start - 1] : undefined;
  const nextChar = end < rowText.length ? rowText[end] : undefined;

  const leftOk =
    !firstChar ||
    !ASCII_WORD_CHAR.test(firstChar) ||
    !prevChar ||
    !ASCII_WORD_CHAR.test(prevChar);
  const rightOk =
    !lastChar ||
    !ASCII_WORD_CHAR.test(lastChar) ||
    !nextChar ||
    !ASCII_WORD_CHAR.test(nextChar);

  return leftOk && rightOk;
}

function findExactOccurrences(rowText: string, needle: string): CandidateSpan[] {
  if (needle.length === 0) {
    return [];
  }

  const matches: CandidateSpan[] = [];
  let searchFrom = 0;

  while (searchFrom <= rowText.length - needle.length) {
    const index = rowText.indexOf(needle, searchFrom);
    if (index === -1) {
      break;
    }
    const end = index + needle.length;
    matches.push({
      start: index,
      end,
      boundaryScore: isBoundaryAligned(rowText, index, end) ? 1 : 0,
    });
    searchFrom = index + 1;
  }

  return matches;
}

function findTolerantWhitespaceOccurrences(rowText: string, phraseText: string): CandidateSpan[] {
  const trimmed = phraseText.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const tokens = trimmed.split(/\s+/);
  if (tokens.length <= 1) {
    return [];
  }

  const pattern = tokens.map(escapeRegExp).join('\\s+');
  const regex = new RegExp(pattern, 'g');
  const matches: CandidateSpan[] = [];

  for (let match = regex.exec(rowText); match !== null; match = regex.exec(rowText)) {
    const matchedText = match[0];
    if (matchedText.length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const end = start + matchedText.length;
    matches.push({
      start,
      end,
      boundaryScore: isBoundaryAligned(rowText, start, end) ? 1 : 0,
    });
    // Advance by 1 char after start to avoid missing overlapping candidate windows.
    regex.lastIndex = start + 1;
  }

  return matches;
}

function findPhraseCandidates(rowText: string, phraseText: string): CandidateSpan[] {
  const exact = findExactOccurrences(rowText, phraseText);
  if (exact.length > 0) {
    return exact;
  }

  const trimmed = phraseText.trim();
  if (trimmed.length === 0) {
    return [];
  }

  if (trimmed !== phraseText) {
    const trimmedExact = findExactOccurrences(rowText, trimmed);
    if (trimmedExact.length > 0) {
      return trimmedExact;
    }
  }

  return findTolerantWhitespaceOccurrences(rowText, trimmed);
}

function spansOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function tryOrderedMatch(
  rowText: string,
  phrases: ReadonlyArray<{ groupId: number; text: string }>,
  candidatesByIndex: readonly CandidateSpan[][],
): VerifiedSpan[] | null {
  let cursor = 0;
  const spans: VerifiedSpan[] = [];

  for (let i = 0; i < phrases.length; i += 1) {
    const phrase = phrases[i];
    const candidates = candidatesByIndex[i];
    if (!phrase || !candidates || candidates.length === 0) {
      return null;
    }

    const forwardMatches = candidates.filter((c) => c.start >= cursor);
    if (forwardMatches.length === 0) {
      return null;
    }

    // Prefer earliest match; if two start at the same spot (impossible for identical needle), prefer boundary-aligned.
    // Wait: if "the" matches inside "there" at index 0 before standalone "the" at index 9, check if remaining phrases still fit!
    // Try boundary-aligned forward match first only if a non-boundary match would still let cursor advance,
    // actually picking the earliest boundary-aligned forward match when available avoids stealing parts of later words.
    const boundaryForward = forwardMatches.find((c) => c.boundaryScore === 1);
    const chosen = boundaryForward ?? forwardMatches[0];
    if (!chosen) {
      return null;
    }

    spans.push({
      groupId: phrase.groupId,
      start: chosen.start,
      end: chosen.end,
      text: rowText.slice(chosen.start, chosen.end),
    });
    cursor = chosen.end;
  }

  return spans;
}

function tryReorderedNonOverlappingMatch(
  rowText: string,
  phrases: ReadonlyArray<{ groupId: number; text: string }>,
  candidatesByIndex: readonly CandidateSpan[][],
): VerifiedSpan[] | null {
  // Order by fewest candidates first, then longer phrase length first, then original index.
  const indices = phrases.map((_, idx) => idx);
  indices.sort((a, b) => {
    const lenDiff = (candidatesByIndex[a]?.length ?? 0) - (candidatesByIndex[b]?.length ?? 0);
    if (lenDiff !== 0) {
      return lenDiff;
    }
    const textLenDiff = (phrases[b]?.text.length ?? 0) - (phrases[a]?.text.length ?? 0);
    if (textLenDiff !== 0) {
      return textLenDiff;
    }
    return a - b;
  });

  // Sort each phrase's candidates to prefer boundary-aligned matches, then earliest offset.
  const sortedCandidates = candidatesByIndex.map((list) =>
    [...list].sort((a, b) => {
      if (b.boundaryScore !== a.boundaryScore) {
        return b.boundaryScore - a.boundaryScore;
      }
      return a.start - b.start;
    }),
  );

  const chosen: Array<VerifiedSpan | undefined> = new Array(phrases.length);
  const placed: Array<{ start: number; end: number }> = [];
  let steps = 0;
  const maxSteps = 2000;

  function backtrack(orderPos: number): boolean {
    if (orderPos === indices.length) {
      return true;
    }
    if (steps >= maxSteps) {
      return false;
    }

    const phraseIndex = indices[orderPos];
    if (phraseIndex === undefined) {
      return false;
    }
    const phrase = phrases[phraseIndex];
    const candidates = sortedCandidates[phraseIndex];
    if (!phrase || !candidates) {
      return false;
    }

    for (const candidate of candidates) {
      steps += 1;
      if (steps > maxSteps) {
        return false;
      }
      if (placed.some((existing) => spansOverlap(existing, candidate))) {
        continue;
      }

      const span: VerifiedSpan = {
        groupId: phrase.groupId,
        start: candidate.start,
        end: candidate.end,
        text: rowText.slice(candidate.start, candidate.end),
      };
      chosen[phraseIndex] = span;
      placed.push(candidate);

      if (backtrack(orderPos + 1)) {
        return true;
      }

      placed.pop();
      chosen[phraseIndex] = undefined;
    }

    return false;
  }

  if (!backtrack(0)) {
    return null;
  }

  const result: VerifiedSpan[] = [];
  for (const item of chosen) {
    if (!item) {
      return null;
    }
    result.push(item);
  }
  return result;
}

/**
 * Verifies every phrase against `rowText`, returning exact non-overlapping character spans
 * sorted by `start` offset. Supports exact matching, tolerant whitespace matching, CJK
 * space-less matching, and cross-language phrase reordering (e.g., SVO <-> SOV).
 * Returns `null` if any phrase is missing, empty, or cannot be placed without overlapping.
 */
export function verifyRowAlignment(
  rowText: string,
  phrases: Array<{ groupId: number; text: string }>,
  rowKey = 'source',
): VerifiedRowAlignment | null {
  if (typeof rowText !== 'string' || rowText.length === 0) {
    return null;
  }
  if (!Array.isArray(phrases) || phrases.length === 0) {
    return null;
  }

  const candidatesByIndex: CandidateSpan[][] = [];
  for (const phrase of phrases) {
    if (!phrase || typeof phrase.text !== 'string' || phrase.text.trim().length === 0) {
      return null;
    }
    const candidates = findPhraseCandidates(rowText, phrase.text);
    if (candidates.length === 0) {
      return null;
    }
    candidatesByIndex.push(candidates);
  }

  const ordered = tryOrderedMatch(rowText, phrases, candidatesByIndex);
  const resolved = ordered ?? tryReorderedNonOverlappingMatch(rowText, phrases, candidatesByIndex);
  if (!resolved) {
    return null;
  }

  const sortedSpans = [...resolved].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sortedSpans.length; i += 1) {
    const current = sortedSpans[i];
    if (!current || current.start < 0 || current.end > rowText.length || current.start >= current.end) {
      return null;
    }
    const prev = i > 0 ? sortedSpans[i - 1] : undefined;
    if (prev && prev.end > current.start) {
      return null;
    }
  }

  return {
    rowKey,
    spans: sortedSpans,
  };
}

/**
 * Verifies raw alignment groups across all provided rows (`'source'` and target language codes).
 * Rows where any group phrase is missing or fails span verification produce `null` without
 * affecting other valid rows.
 */
export function buildVerifiedAlignment(
  rawGroups: AlignedPhrase[],
  rowTexts: Record<string, string>,
): AlignmentResult {
  const rows: Record<string, VerifiedRowAlignment | null> = {};

  for (const [rowKey, rowText] of Object.entries(rowTexts)) {
    if (rawGroups.length === 0) {
      rows[rowKey] = null;
      continue;
    }

    const rowPhrases: Array<{ groupId: number; text: string }> = [];
    let hasMissingPhrase = false;

    for (const group of rawGroups) {
      const phraseText = group.phrases[rowKey];
      if (typeof phraseText !== 'string' || phraseText.trim().length === 0) {
        hasMissingPhrase = true;
        break;
      }
      rowPhrases.push({
        groupId: group.groupId,
        text: phraseText,
      });
    }

    rows[rowKey] = hasMissingPhrase
      ? null
      : verifyRowAlignment(rowText, rowPhrases, rowKey);
  }

  return {
    groups: rawGroups,
    rows,
  };
}
