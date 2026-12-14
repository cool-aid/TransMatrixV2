import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import type { VerifiedRowAlignment } from '@/lib/types';

export interface AlignedTextProps {
  text: string;
  alignment: VerifiedRowAlignment | null | undefined;
  activeGroupId: number | null;
  onHoverGroup: (groupId: number | null) => void;
}

function getSelectionFromContainer(container: HTMLElement | null): Selection | null {
  if (!container) return typeof window !== 'undefined' ? window.getSelection() : null;
  const root = container.getRootNode?.() as
    | (ShadowRoot & { getSelection?: () => Selection | null })
    | Document
    | undefined;
  if (root && typeof root.getSelection === 'function') {
    return root.getSelection();
  }
  return typeof window !== 'undefined' ? window.getSelection() : null;
}

function hasNonEmptySelection(container: HTMLElement | null): boolean {
  const selection = getSelectionFromContainer(container);
  return Boolean(
    selection && !selection.isCollapsed && selection.toString().trim().length > 0,
  );
}

/**
 * Renders row text with interactive aligned phrase spans when verified spans are available,
 * preserving every character verbatim and quietly falling back to plain text when `alignment` is null.
 * Matching is triggered by highlighting (selecting) text or clicking a phrase, not on hover.
 */
export function AlignedText({
  text,
  alignment,
  activeGroupId,
  onHoverGroup,
}: AlignedTextProps) {
  const containerRef = useRef<HTMLSpanElement | null>(null);

  if (!alignment || alignment.spans.length === 0) {
    return <span class="tm-plain-text">{text}</span>;
  }

  const handleMouseUp = () => {
    const container = containerRef.current;
    const selection = getSelectionFromContainer(container);
    if (
      !container ||
      !selection ||
      selection.isCollapsed ||
      selection.rangeCount === 0 ||
      selection.toString().trim().length === 0
    ) {
      return;
    }

    const range = selection.getRangeAt(0);
    const phrases = container.querySelectorAll<HTMLElement>('.tm-aligned-phrase[data-group-id]');

    let bestGroupId: number | null = null;
    let bestOverlap = 0;

    for (const phraseEl of phrases) {
      if (typeof range.intersectsNode !== 'function' || !range.intersectsNode(phraseEl)) {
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
  };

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
      return <span class="tm-plain-text">{text}</span>;
    }

    if (span.start > cursor) {
      segments.push(text.slice(cursor, span.start));
    }

    const slice = text.slice(span.start, span.end);
    const isHighlighted = activeGroupId !== null && activeGroupId === span.groupId;

    segments.push(
      <span
        key={`${span.groupId}-${span.start}-${span.end}`}
        class={`tm-aligned-phrase${isHighlighted ? ' is-highlighted' : ''}`}
        data-group-id={span.groupId}
        data-highlighted={isHighlighted ? 'true' : 'false'}
        tabIndex={0}
        onClick={() => {
          if (hasNonEmptySelection(containerRef.current)) return;
          onHoverGroup(isHighlighted ? null : span.groupId);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onHoverGroup(isHighlighted ? null : span.groupId);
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
    <span ref={containerRef} class="tm-aligned-text" onMouseUp={handleMouseUp}>
      {segments}
    </span>
  );
}
