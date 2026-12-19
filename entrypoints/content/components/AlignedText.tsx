import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { type FuriganaSegment, containsKanji, requestJapaneseFurigana } from '@/lib/furigana';
import type { LanguageCode, SelectedPhraseInput, VerifiedRowAlignment } from '@/lib/types';

export interface AlignedTextProps {
  rowKey?: string;
  language?: LanguageCode | null;
  text: string;
  furigana?: readonly FuriganaSegment[] | null;
  alignment: VerifiedRowAlignment | null | undefined;
  activeGroupId: number | null;
  onHoverGroup: (groupId: number | null) => void;
  onSelectPhrase?: (selection: SelectedPhraseInput) => void;
  onClearSelection?: () => void;
}

function getSelectionFromContainer(container: HTMLElement | null): Selection | null {
  if (!container) return typeof window !== 'undefined' ? window.getSelection() : null;
  const root = container.getRootNode?.() as
    | (ShadowRoot & { getSelection?: () => Selection | null })
    | Document
    | undefined;
  if (root && typeof root.getSelection === 'function') {
    const rootSel = root.getSelection();
    if (rootSel && rootSel.rangeCount > 0) {
      return rootSel;
    }
  }
  return typeof window !== 'undefined' ? window.getSelection() : null;
}

function getSelectionRangeInContainer(
  container: HTMLElement,
): { range: Range | StaticRange; selectedText: string } | null {
  const selection = getSelectionFromContainer(container);
  if (!selection || selection.isCollapsed) {
    return null;
  }

  const selectedText = selection.toString();
  if (selectedText.trim().length === 0) {
    return null;
  }

  // Prefer getComposedRanges when available for Shadow DOM reliability across Chromium versions.
  const root = container.getRootNode?.();
  const selWithComposed = selection as Selection & {
    getComposedRanges?: (options?: { shadowRoots?: ShadowRoot[] }) => StaticRange[];
  };
  if (
    typeof ShadowRoot !== 'undefined' &&
    root instanceof ShadowRoot &&
    typeof selWithComposed.getComposedRanges === 'function'
  ) {
    try {
      const composed = selWithComposed.getComposedRanges({ shadowRoots: [root] });
      if (composed[0]) {
        return { range: composed[0], selectedText };
      }
    } catch {
      // Fall through to getRangeAt(0).
    }
  }

  if (selection.rangeCount === 0) {
    return null;
  }

  return { range: selection.getRangeAt(0), selectedText };
}

function hasNonEmptySelection(container: HTMLElement | null): boolean {
  const selection = getSelectionFromContainer(container);
  return Boolean(
    selection && !selection.isCollapsed && selection.toString().trim().length > 0,
  );
}

function findRubyAnnotationAncestor(node: Node, boundary: HTMLElement): Element | null {
  let current: Node | null = node;
  while (current && current !== boundary) {
    if (current instanceof Element) {
      const tag = current.tagName.toUpperCase();
      if (tag === 'RT' || tag === 'RP') {
        return current;
      }
    }
    current = current.parentNode;
  }
  return null;
}

/**
 * Counts base-text characters inside `container` before `(targetNode, targetOffset)`,
 * ignoring `<rt>` / `<rp>` ruby annotation text so character offsets match the raw string.
 * If `targetNode` lands inside `<rt>` / `<rp>`, snaps to the end of its base text.
 */
function getBaseTextLengthBefore(
  container: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number | null {
  if (!container.contains(targetNode)) {
    return null;
  }

  const rubyAncestor = findRubyAnnotationAncestor(targetNode, container);
  let length = 0;
  let found = false;

  const walk = (node: Node): void => {
    if (found) return;

    if (rubyAncestor && node === rubyAncestor) {
      found = true;
      return;
    }

    if (node instanceof Element) {
      const tag = node.tagName.toUpperCase();
      if (tag === 'RT' || tag === 'RP') {
        return;
      }
    }

    if (!rubyAncestor && node === targetNode) {
      if (node.nodeType === Node.TEXT_NODE) {
        length += Math.min(targetOffset, (node.textContent ?? '').length);
        found = true;
        return;
      }
      const children = node.childNodes;
      const limit = Math.min(targetOffset, children.length);
      for (let i = 0; i < limit; i += 1) {
        walk(children[i]!);
        if (found) return;
      }
      found = true;
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      length += (node.textContent ?? '').length;
      return;
    }

    for (const child of node.childNodes) {
      walk(child);
      if (found) return;
    }
  };

  walk(container);
  return found ? length : null;
}

function computeSelectedOffsets(
  container: HTMLElement,
  range: Range | StaticRange,
  rawSelected: string,
  text: string,
): { start: number; end: number; text: string } | null {
  if (container.contains(range.startContainer) && container.contains(range.endContainer)) {
    const rawStart = getBaseTextLengthBefore(container, range.startContainer, range.startOffset);
    const rawEnd = getBaseTextLengthBefore(container, range.endContainer, range.endOffset);
    if (rawStart !== null && rawEnd !== null && rawEnd > rawStart) {
      let start = rawStart;
      let end = rawEnd;
      while (start < end && /\s/.test(text[start] ?? '')) {
        start += 1;
      }
      while (end > start && /\s/.test(text[end - 1] ?? '')) {
        end -= 1;
      }
      if (end > start && end <= text.length) {
        return {
          start,
          end,
          text: text.slice(start, end),
        };
      }
    }
  }

  const trimmed = rawSelected.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let start = -1;
  if (container.contains(range.startContainer)) {
    const baseLenBefore = getBaseTextLengthBefore(container, range.startContainer, range.startOffset);
    if (baseLenBefore !== null) {
      const leadingWs = rawSelected.length - rawSelected.trimStart().length;
      const candidateStart = baseLenBefore + leadingWs;
      if (text.slice(candidateStart, candidateStart + trimmed.length) === trimmed) {
        start = candidateStart;
      }
    }
  }

  if (start === -1) {
    start = text.indexOf(trimmed);
  }
  if (start === -1 || start + trimmed.length > text.length) {
    return null;
  }

  return {
    start,
    end: start + trimmed.length,
    text: text.slice(start, start + trimmed.length),
  };
}

interface PositionedFuriganaSegment {
  start: number;
  end: number;
  text: string;
  reading?: string;
}

function positionFuriganaSegments(
  text: string,
  furigana: readonly FuriganaSegment[] | null | undefined,
): PositionedFuriganaSegment[] | null {
  if (!furigana || furigana.length === 0) {
    return null;
  }

  const positioned: PositionedFuriganaSegment[] = [];
  let offset = 0;
  let hasReading = false;

  for (const seg of furigana) {
    if (!seg.text) continue;
    const start = offset;
    const end = offset + seg.text.length;
    if (text.slice(start, end) !== seg.text) {
      return null;
    }
    if (seg.reading) {
      hasReading = true;
    }
    positioned.push({ start, end, text: seg.text, reading: seg.reading });
    offset = end;
  }

  if (offset !== text.length || !hasReading) {
    return null;
  }

  return positioned;
}

function renderTextRange(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  positionedFurigana: readonly PositionedFuriganaSegment[] | null,
): ComponentChildren {
  if (rangeStart >= rangeEnd) {
    return null;
  }

  if (!positionedFurigana) {
    return text.slice(rangeStart, rangeEnd);
  }

  const nodes: ComponentChildren[] = [];
  for (const seg of positionedFurigana) {
    if (seg.end <= rangeStart) continue;
    if (seg.start >= rangeEnd) break;

    const ovStart = Math.max(rangeStart, seg.start);
    const ovEnd = Math.min(rangeEnd, seg.end);
    if (seg.reading && ovStart === seg.start && ovEnd === seg.end) {
      nodes.push(
        <ruby key={`ruby-${seg.start}-${seg.end}`} class="tm-ruby">
          {seg.text}
          <rt class="tm-rt">{seg.reading}</rt>
        </ruby>,
      );
    } else {
      nodes.push(text.slice(ovStart, ovEnd));
    }
  }

  return nodes;
}

/**
 * Renders row text with on-demand selection-triggered phrase matching.
 * Highlighting any word or phrase in a row invokes `onSelectPhrase` to identify
 * corresponding matches in the other rows; verified spans render as highlighted phrases.
 */
export function AlignedText({
  rowKey = 'source',
  language,
  text,
  furigana: providedFurigana,
  alignment,
  activeGroupId,
  onHoverGroup,
  onSelectPhrase,
  onClearSelection,
}: AlignedTextProps) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const lastDispatchedRef = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });
  const [fetchedFurigana, setFetchedFurigana] = useState<FuriganaSegment[] | null>(null);

  useEffect(() => {
    if (providedFurigana !== undefined) {
      setFetchedFurigana(null);
      return;
    }

    if (language !== 'ja' || !text || !containsKanji(text)) {
      setFetchedFurigana(null);
      return;
    }

    let cancelled = false;
    setFetchedFurigana(null);

    void requestJapaneseFurigana(text).then((segments) => {
      if (!cancelled) {
        setFetchedFurigana(segments);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [language, providedFurigana, text]);

  const effectiveFurigana = providedFurigana !== undefined ? providedFurigana : fetchedFurigana;
  const positionedFurigana = useMemo(
    () => positionFuriganaSegments(text, effectiveFurigana),
    [effectiveFurigana, text],
  );
  const hasFurigana = positionedFurigana !== null;

  const checkSelectionAndMatch = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const selInfo = getSelectionRangeInContainer(container);
    if (!selInfo) return;

    const { range, selectedText } = selInfo;
    const rowBoundary = container.closest('.tm-row-text') ?? container;
    const startInside = rowBoundary.contains(range.startContainer);
    const endInside = rowBoundary.contains(range.endContainer);
    if (!startInside || !endInside) {
      return;
    }

    if (onSelectPhrase) {
      const offsets = computeSelectedOffsets(container, range, selectedText, text);
      if (!offsets) return;

      // Deduplicate rapid pointerup + mouseup + delayed check for the exact same selection.
      const dedupeKey = `${rowKey}:${offsets.start}:${offsets.end}:${offsets.text}`;
      const now = Date.now();
      if (lastDispatchedRef.current.key === dedupeKey && now - lastDispatchedRef.current.ts < 300) {
        return;
      }
      lastDispatchedRef.current = { key: dedupeKey, ts: now };

      onSelectPhrase({
        rowKey,
        text: offsets.text,
        start: offsets.start,
        end: offsets.end,
      });
      return;
    }

    if (!('intersectsNode' in range) || typeof range.intersectsNode !== 'function') {
      return;
    }

    const phrases = container.querySelectorAll<HTMLElement>('.tm-aligned-phrase[data-group-id]');

    let bestGroupId: number | null = null;
    let bestOverlap = 0;

    for (const phraseEl of phrases) {
      if (!range.intersectsNode(phraseEl)) {
        continue;
      }
      const groupId = Number(phraseEl.getAttribute('data-group-id'));
      if (!Number.isInteger(groupId) || groupId <= 0) {
        continue;
      }

      let overlapLen = 0;
      if (typeof document !== 'undefined' && typeof document.createRange === 'function') {
        try {
          const phraseRange = document.createRange();
          phraseRange.selectNodeContents(phraseEl);
          const intersection = document.createRange();
          const startCmp = range.compareBoundaryPoints(Range.START_TO_START, phraseRange);
          const endCmp = range.compareBoundaryPoints(Range.END_TO_END, phraseRange);
          if (startCmp >= 0) {
            intersection.setStart(range.startContainer, range.startOffset);
          } else {
            intersection.setStart(phraseRange.startContainer, phraseRange.startOffset);
          }
          if (endCmp <= 0) {
            intersection.setEnd(range.endContainer, range.endOffset);
          } else {
            intersection.setEnd(phraseRange.endContainer, phraseRange.endOffset);
          }
          overlapLen = intersection.toString().trim().length;
        } catch {
          overlapLen = 1;
        }
      } else {
        overlapLen = 1;
      }

      if (overlapLen > bestOverlap) {
        bestOverlap = overlapLen;
        bestGroupId = groupId;
      }
    }

    if (bestGroupId !== null) {
      onHoverGroup(bestGroupId);
    }
  }, [onHoverGroup, onSelectPhrase, rowKey, text]);

  // Listen on window in capture phase so copy-enabler extensions (e.g. SuperCopy Pro)
  // that call stopImmediatePropagation() on document mouseup — or drags ending slightly
  // outside the inline span — cannot swallow modal word selections.
  useEffect(() => {
    if (!onSelectPhrase) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleCheck = () => {
      checkSelectionAndMatch();
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        checkSelectionAndMatch();
      }, 25);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return;
      scheduleCheck();
    };

    window.addEventListener('pointerup', scheduleCheck, true);
    window.addEventListener('mouseup', scheduleCheck, true);
    window.addEventListener('keyup', handleKeyUp, true);

    return () => {
      if (timer !== null) {
        clearTimeout(timer);
      }
      window.removeEventListener('pointerup', scheduleCheck, true);
      window.removeEventListener('mouseup', scheduleCheck, true);
      window.removeEventListener('keyup', handleKeyUp, true);
    };
  }, [checkSelectionAndMatch, onSelectPhrase]);

  if (!alignment || alignment.spans.length === 0) {
    return (
      <span
        ref={containerRef}
        class={`tm-plain-text${hasFurigana ? ' tm-has-furigana' : ''}`}
        onMouseUp={checkSelectionAndMatch}
      >
        {renderTextRange(text, 0, text.length, positionedFurigana)}
      </span>
    );
  }

  const sortedSpans = [...alignment.spans].sort((a, b) => a.start - b.start);
  const segments: ComponentChildren[] = [];
  let cursor = 0;

  for (let i = 0; i < sortedSpans.length; i += 1) {
    const span = sortedSpans[i];
    if (
      !span ||
      span.start < cursor ||
      span.end > text.length ||
      span.start >= span.end
    ) {
      return (
        <span
          ref={containerRef}
          class={`tm-plain-text${hasFurigana ? ' tm-has-furigana' : ''}`}
          onMouseUp={checkSelectionAndMatch}
        >
          {renderTextRange(text, 0, text.length, positionedFurigana)}
        </span>
      );
    }

    if (span.start > cursor) {
      segments.push(renderTextRange(text, cursor, span.start, positionedFurigana));
    }

    const isHighlighted = activeGroupId !== null && activeGroupId === span.groupId;

    const handleToggle = () => {
      if (isHighlighted && onClearSelection) {
        onClearSelection();
      } else {
        onHoverGroup(isHighlighted ? null : span.groupId);
      }
    };

    segments.push(
      <span
        key={`${span.groupId}-${span.start}-${span.end}`}
        class={`tm-aligned-phrase${isHighlighted ? ' is-highlighted' : ''}`}
        data-group-id={span.groupId}
        data-highlighted={isHighlighted ? 'true' : 'false'}
        tabIndex={0}
        onClick={() => {
          if (hasNonEmptySelection(containerRef.current)) return;
          handleToggle();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleToggle();
          }
        }}
      >
        {renderTextRange(text, span.start, span.end, positionedFurigana)}
      </span>,
    );

    cursor = span.end;
  }

  if (cursor < text.length) {
    segments.push(renderTextRange(text, cursor, text.length, positionedFurigana));
  }

  return (
    <span
      ref={containerRef}
      class={`tm-aligned-text${hasFurigana ? ' tm-has-furigana' : ''}`}
      onMouseUp={checkSelectionAndMatch}
    >
      {segments}
    </span>
  );
}
