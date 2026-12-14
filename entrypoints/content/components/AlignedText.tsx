import type { ComponentChildren } from 'preact';
import type { VerifiedRowAlignment } from '@/lib/types';

export interface AlignedTextProps {
  text: string;
  alignment: VerifiedRowAlignment | null | undefined;
  activeGroupId: number | null;
  onHoverGroup: (groupId: number | null) => void;
}

/**
 * Renders row text with interactive aligned phrase spans when verified spans are available,
 * preserving every character verbatim and quietly falling back to plain text when `alignment` is null.
 */
export function AlignedText({
  text,
  alignment,
  activeGroupId,
  onHoverGroup,
}: AlignedTextProps) {
  if (!alignment || alignment.spans.length === 0) {
    return <span class="tm-plain-text">{text}</span>;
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
        onMouseEnter={() => onHoverGroup(span.groupId)}
        onMouseLeave={() => onHoverGroup(null)}
        onFocus={() => onHoverGroup(span.groupId)}
        onBlur={() => onHoverGroup(null)}
      >
        {slice}
      </span>,
    );

    cursor = span.end;
  }

  if (cursor < text.length) {
    segments.push(text.slice(cursor));
  }

  return <span class="tm-aligned-text">{segments}</span>;
}
