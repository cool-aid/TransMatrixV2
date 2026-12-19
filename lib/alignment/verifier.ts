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

function findCaseInsensitiveOccurrences(rowText: string, needle: string): CandidateSpan[] {
  if (needle.length === 0) {
    return [];
  }

  const lowerRow = rowText.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  // Guard against locale-dependent case-folding length changes (e.g. 'İ').
  if (lowerRow.length !== rowText.length || lowerNeedle.length !== needle.length) {
    return [];
  }

  const matches: CandidateSpan[] = [];
  let searchFrom = 0;

  while (searchFrom <= lowerRow.length - lowerNeedle.length) {
    const index = lowerRow.indexOf(lowerNeedle, searchFrom);
    if (index === -1) {
      break;
    }
    const end = index + lowerNeedle.length;
    matches.push({
      start: index,
      end,
      boundaryScore: isBoundaryAligned(rowText, index, end) ? 1 : 0,
    });
    searchFrom = index + 1;
  }

  return matches;
}

const EDGE_PUNCTUATION_RE = /^[\s.,!?;:'"()[\]{}«»「」『』、。，！？；：（）【】—–-]+|[\s.,!?;:'"()[\]{}«»「」『』、。，！？；：（）【】—–-]+$/g;

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) {
    return maxDist + 1;
  }
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const aChar = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = aChar === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        (prev[j] ?? maxDist + 1) + 1,
        (curr[j - 1] ?? maxDist + 1) + 1,
        (prev[j - 1] ?? maxDist + 1) + cost,
      );
      curr[j] = val;
      if (val < rowMin) {
        rowMin = val;
      }
    }
    if (rowMin > maxDist) {
      return maxDist + 1;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] ?? maxDist + 1;
}

/**
 * Bounded typo-tolerant substring search for small LLM copying glitches
 * (e.g., 1-character Hangul/kana typo like "컷다" vs "컸다").
 * Only runs for needles of at least 4 characters and allows at most 1 edit
 * (2 edits for needles >= 10 chars, capped at 20% of needle length).
 */
function findFuzzyOccurrences(rowText: string, needle: string): CandidateSpan[] {
  const nLen = needle.length;
  if (nLen < 4 || rowText.length === 0) {
    return [];
  }

  const maxDist = Math.min(nLen >= 10 ? 2 : 1, Math.floor(nLen * 0.2));
  if (maxDist < 1) {
    return [];
  }

  const minLen = Math.max(1, nLen - maxDist);
  const maxLen = Math.min(rowText.length, nLen + maxDist);
  let bestDist = maxDist + 1;
  let bestCandidate: (CandidateSpan & { lenDiff: number }) | null = null;

  for (let start = 0; start <= rowText.length - minLen; start += 1) {
    const upperLen = Math.min(maxLen, rowText.length - start);
    for (let len = minLen; len <= upperLen; len += 1) {
      const dist = boundedLevenshtein(rowText.slice(start, start + len), needle, Math.min(maxDist, bestDist));
      if (dist > maxDist || dist > bestDist) {
        continue;
      }
      const end = start + len;
      const boundaryScore = isBoundaryAligned(rowText, start, end) ? 1 : 0;
      const lenDiff = Math.abs(len - nLen);

      if (
        !bestCandidate ||
        dist < bestDist ||
        (dist === bestDist && boundaryScore > bestCandidate.boundaryScore) ||
        (dist === bestDist &&
          boundaryScore === bestCandidate.boundaryScore &&
          lenDiff < bestCandidate.lenDiff)
      ) {
        bestDist = dist;
        bestCandidate = { start, end, boundaryScore, lenDiff };
      }
    }
  }

  if (!bestCandidate) {
    return [];
  }

  return [
    {
      start: bestCandidate.start,
      end: bestCandidate.end,
      boundaryScore: bestCandidate.boundaryScore,
    },
  ];
}

function findCandidatesForNeedle(rowText: string, needle: string): CandidateSpan[] {
  const exact = findExactOccurrences(rowText, needle);
  if (exact.length > 0) {
    return exact;
  }

  const caseInsensitive = findCaseInsensitiveOccurrences(rowText, needle);
  if (caseInsensitive.length > 0) {
    return caseInsensitive;
  }

  const tolerantWs = findTolerantWhitespaceOccurrences(rowText, needle);
  if (tolerantWs.length > 0) {
    return tolerantWs;
  }

  if (/\s/.test(needle)) {
    const compact = needle.replace(/\s+/g, '');
    if (compact.length > 0) {
      const compactExact = findExactOccurrences(rowText, compact);
      if (compactExact.length > 0) {
        return compactExact;
      }
      const compactCi = findCaseInsensitiveOccurrences(rowText, compact);
      if (compactCi.length > 0) {
        return compactCi;
      }
    }
  }

  return [];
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

  const trimmedMatches = findCandidatesForNeedle(rowText, trimmed);
  if (trimmedMatches.length > 0) {
    return trimmedMatches;
  }

  const stripped = trimmed.replace(EDGE_PUNCTUATION_RE, '');
  if (stripped.length > 0 && stripped !== trimmed) {
    const strippedMatches = findCandidatesForNeedle(rowText, stripped);
    if (strippedMatches.length > 0) {
      return strippedMatches;
    }
  }

  const fuzzyTarget = stripped.length > 0 ? stripped : trimmed;
  return findFuzzyOccurrences(rowText, fuzzyTarget);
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

function tryGreedyBestEffortMatch(
  rowText: string,
  phrases: ReadonlyArray<{ groupId: number; text: string }>,
  candidatesByIndex: readonly CandidateSpan[][],
): VerifiedSpan[] {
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

  const placed: VerifiedSpan[] = [];

  for (const phraseIndex of indices) {
    const phrase = phrases[phraseIndex];
    const candidates = candidatesByIndex[phraseIndex];
    if (!phrase || !candidates || candidates.length === 0) {
      continue;
    }

    const sorted = [...candidates].sort((a, b) => {
      if (b.boundaryScore !== a.boundaryScore) {
        return b.boundaryScore - a.boundaryScore;
      }
      return a.start - b.start;
    });

    const match = sorted.find(
      (candidate) => !placed.some((existing) => spansOverlap(existing, candidate)),
    );
    if (match) {
      placed.push({
        groupId: phrase.groupId,
        start: match.start,
        end: match.end,
        text: rowText.slice(match.start, match.end),
      });
    }
  }

  return placed;
}

/**
 * Verifies phrases against `rowText`, returning exact non-overlapping character spans
 * sorted by `start` offset. Supports exact, case-insensitive, tolerant whitespace, CJK
 * space-less, and cross-language reordered matching (e.g., SVO <-> SOV).
 * Unmatched or overlapping phrases are skipped individually so valid phrases still match;
 * returns `null` only when no phrases can be verified.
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

  const validPhrases: Array<{ groupId: number; text: string }> = [];
  const candidatesByIndex: CandidateSpan[][] = [];
  for (const phrase of phrases) {
    if (!phrase || typeof phrase.text !== 'string' || phrase.text.trim().length === 0) {
      continue;
    }
    const candidates = findPhraseCandidates(rowText, phrase.text);
    if (candidates.length === 0) {
      continue;
    }
    validPhrases.push(phrase);
    candidatesByIndex.push(candidates);
  }

  if (validPhrases.length === 0) {
    return null;
  }

  const ordered = tryOrderedMatch(rowText, validPhrases, candidatesByIndex);
  const resolved =
    ordered ??
    tryReorderedNonOverlappingMatch(rowText, validPhrases, candidatesByIndex) ??
    tryGreedyBestEffortMatch(rowText, validPhrases, candidatesByIndex);
  if (!resolved || resolved.length === 0) {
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
 * Missing or unmatched phrases for a single group are skipped per row so the remaining valid
 * phrases in that language still highlight cleanly.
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

    for (const group of rawGroups) {
      const phraseText = group.phrases[rowKey];
      if (typeof phraseText !== 'string' || phraseText.trim().length === 0) {
        continue;
      }
      rowPhrases.push({
        groupId: group.groupId,
        text: phraseText,
      });
    }

    rows[rowKey] =
      rowPhrases.length === 0 ? null : verifyRowAlignment(rowText, rowPhrases, rowKey);
  }

  // Prune orphan groups that only verified in a single row so clicking/highlighting
  // a phrase always matches at least one other language row.
  const groupRowCounts = new Map<number, number>();
  for (const rowAlignment of Object.values(rows)) {
    if (!rowAlignment) continue;
    const seenInRow = new Set<number>();
    for (const span of rowAlignment.spans) {
      if (!seenInRow.has(span.groupId)) {
        seenInRow.add(span.groupId);
        groupRowCounts.set(span.groupId, (groupRowCounts.get(span.groupId) ?? 0) + 1);
      }
    }
  }

  const sharedGroupIds = new Set<number>();
  for (const [groupId, count] of groupRowCounts.entries()) {
    if (count >= 2) {
      sharedGroupIds.add(groupId);
    }
  }

  for (const [rowKey, rowAlignment] of Object.entries(rows)) {
    if (!rowAlignment) continue;
    const filteredSpans = rowAlignment.spans.filter((span) => sharedGroupIds.has(span.groupId));
    rows[rowKey] = filteredSpans.length > 0 ? { rowKey, spans: filteredSpans } : null;
  }

  return {
    groups: rawGroups.filter((group) => sharedGroupIds.has(group.groupId)),
    rows,
  };
}

/**
 * Verifies on-demand single-phrase matches returned by the reasoner against each target row,
 * preserving the user's exact selected span in `selected.rowKey`.
 * Returns `null` if no other row verified a matching span.
 */
export function buildVerifiedPhraseMatch(
  selected: { rowKey: string; start: number; end: number; text: string },
  rawMatches: Record<string, string>,
  rowTexts: Record<string, string>,
): AlignmentResult | null {
  const selectedRowText = rowTexts[selected.rowKey];
  if (
    typeof selectedRowText !== 'string' ||
    selected.start < 0 ||
    selected.end > selectedRowText.length ||
    selected.start >= selected.end
  ) {
    return null;
  }

  const rows: Record<string, VerifiedRowAlignment | null> = {};
  const phrases: Record<string, string> = {
    [selected.rowKey]: selectedRowText.slice(selected.start, selected.end),
  };

  rows[selected.rowKey] = {
    rowKey: selected.rowKey,
    spans: [
      {
        groupId: 1,
        start: selected.start,
        end: selected.end,
        text: selectedRowText.slice(selected.start, selected.end),
      },
    ],
  };

  const selectedMidRatio =
    selectedRowText.length > 0
      ? (selected.start + selected.end) / 2 / selectedRowText.length
      : 0;

  let matchedOtherRows = 0;
  for (const [rowKey, rowText] of Object.entries(rowTexts)) {
    if (rowKey === selected.rowKey) continue;
    const matchText = rawMatches[rowKey];
    if (typeof matchText !== 'string' || matchText.trim().length === 0) {
      rows[rowKey] = null;
      continue;
    }
    const candidates = findPhraseCandidates(rowText, matchText);
    if (candidates.length === 0) {
      rows[rowKey] = null;
      continue;
    }
    // Prefer word-boundary-aligned matches, then the occurrence closest to the
    // selected phrase's relative position in the sentence.
    const sorted = [...candidates].sort((a, b) => {
      if (b.boundaryScore !== a.boundaryScore) {
        return b.boundaryScore - a.boundaryScore;
      }
      const aMidRatio = rowText.length > 0 ? (a.start + a.end) / 2 / rowText.length : 0;
      const bMidRatio = rowText.length > 0 ? (b.start + b.end) / 2 / rowText.length : 0;
      const distDiff =
        Math.abs(aMidRatio - selectedMidRatio) - Math.abs(bMidRatio - selectedMidRatio);
      if (Math.abs(distDiff) > 1e-6) {
        return distDiff;
      }
      return a.start - b.start;
    });
    const best = sorted[0]!;
    const matchedSlice = rowText.slice(best.start, best.end);
    rows[rowKey] = {
      rowKey,
      spans: [
        {
          groupId: 1,
          start: best.start,
          end: best.end,
          text: matchedSlice,
        },
      ],
    };
    matchedOtherRows += 1;
    phrases[rowKey] = matchedSlice;
  }

  if (matchedOtherRows === 0) {
    return null;
  }

  return {
    groups: [{ groupId: 1, phrases }],
    rows,
  };
}
