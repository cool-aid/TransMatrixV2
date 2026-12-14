import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useRef } from 'preact/hooks';
import type { SelectedPhraseInput, VerifiedRowAlignment } from '@/lib/types';

export interface AlignedTextProps {
  rowKey?: string;
  text: string;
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

function computeSelectedOffsets(
  container: HTMLElement,
  range: Range | StaticRange,
  rawSelected: string,
  text: string,
): { start: number; end: number; text: string } | null {
  const trimmed = rawSelected.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let start = -1;
  if (
    typeof document !== 'undefined' &&
    typeof document.createRange === 'function' &&
    container.contains(range.startContainer)
  ) {
    try {
      const preRange = document.createRange();
      preRange.selectNodeContents(container);
      preRange.setEnd(range.startContainer, range.startOffset);
      const leadingWs = rawSelected.length - rawSelected.trimStart().length;
      const candidateStart = preRange.toString().length + leadingWs;
      if (text.slice(candidateStart, candidateStart + trimmed.length) === trimmed) {
        start = candidateStart;
      }
    } catch {
      // Fall back to indexOf below.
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

/**
 * Renders row text with on-demand selection-triggered phrase matching.
 * Highlighting any word or phrase in a row invokes `onSelectPhrase` to identify
 * corresponding matches in the other rows; verified spans render as highlighted phrases.
 */
export function AlignedText({
  rowKey = 'source',
  text,
  alignment,
  activeGroupId,
  onHoverGroup,
  onSelectPhrase,
  onClearSelection,
}: AlignedTextProps) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const lastDispatchedRef = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });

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
      <span ref={containerRef} class="tm-plain-text" onMouseUp={checkSelectionAndMatch}>
        {text}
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
        <span ref={containerRef} class="tm-plain-text" onMouseUp={checkSelectionAndMatch}>
          {text}
        </span>
      );
    }

    if (span.start > cursor) {
      segments.push(text.slice(cursor, span.start));
    }

    const slice = text.slice(span.start, span.end);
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
        {slice}
      </span>,
    );

    cursor = span.end;
  }

  if (cursor < text.length) {
    segments.push(text.slice(cursor));
  }

  return (
    <span ref={containerRef} class="tm-aligned-text" onMouseUp={checkSelectionAndMatch}>
      {segments}
    </span>
  );
}
