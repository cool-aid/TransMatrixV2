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

interface PositionedFurigana { start: number; end: number; text: string; reading?: string; }

const isRubyAnnotation = (n: Node): boolean =>
  n instanceof Element && (n.tagName.toUpperCase() === 'RT' || n.tagName.toUpperCase() === 'RP');

function getSelectionFromContainer(container: HTMLElement | null): Selection | null {
  const rootSel = (container?.getRootNode?.() as (ShadowRoot & { getSelection?: () => Selection | null }) | undefined)?.getSelection?.();
  if (rootSel && rootSel.rangeCount > 0) return rootSel;
  return typeof window !== 'undefined' ? window.getSelection() : null;
}

function getSelectionRangeInContainer(container: HTMLElement): { range: Range | StaticRange; selectedText: string } | null {
  const selection = getSelectionFromContainer(container);
  const selectedText = selection && !selection.isCollapsed ? selection.toString() : '';
  if (!selection || !selectedText.trim()) return null;

  const root = container.getRootNode?.();
  const sel = selection as Selection & { getComposedRanges?: (o?: { shadowRoots?: ShadowRoot[] }) => StaticRange[] };
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot && typeof sel.getComposedRanges === 'function') {
    try {
      const composed = sel.getComposedRanges({ shadowRoots: [root] });
      if (composed[0]) return { range: composed[0], selectedText };
    } catch { /* fall through */ }
  }
  return selection.rangeCount > 0 ? { range: selection.getRangeAt(0), selectedText } : null;
}

function getBaseTextLengthBefore(container: HTMLElement, targetNode: Node, targetOffset: number): number | null {
  if (!container.contains(targetNode)) return null;
  let rubyAncestor: Element | null = null;
  for (let cur: Node | null = targetNode; cur && cur !== container; cur = cur.parentNode) {
    if (isRubyAnnotation(cur)) { rubyAncestor = cur as Element; break; }
  }
  let length = 0, found = false;
  const walk = (node: Node): void => {
    if (found) return;
    if (rubyAncestor && node === rubyAncestor) { found = true; return; }
    if (isRubyAnnotation(node)) return;
    if (!rubyAncestor && node === targetNode) {
      if (node.nodeType === Node.TEXT_NODE) length += Math.min(targetOffset, (node.textContent ?? '').length);
      else for (let i = 0; i < Math.min(targetOffset, node.childNodes.length) && !found; i += 1) walk(node.childNodes[i]!);
      found = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) { length += (node.textContent ?? '').length; return; }
    for (const child of node.childNodes) { walk(child); if (found) return; }
  };
  walk(container);
  return found ? length : null;
}

function computeSelectedOffsets(container: HTMLElement, range: Range | StaticRange, rawSelected: string, text: string) {
  if (container.contains(range.startContainer) && container.contains(range.endContainer)) {
    const rawStart = getBaseTextLengthBefore(container, range.startContainer, range.startOffset);
    const rawEnd = getBaseTextLengthBefore(container, range.endContainer, range.endOffset);
    if (rawStart !== null && rawEnd !== null && rawEnd > rawStart) {
      let start = rawStart, end = rawEnd;
      while (start < end && /\s/.test(text[start] ?? '')) start += 1;
      while (end > start && /\s/.test(text[end - 1] ?? '')) end -= 1;
      if (end > start && end <= text.length) return { start, end, text: text.slice(start, end) };
    }
  }
  const trimmed = rawSelected.trim();
  if (!trimmed) return null;
  let start = -1;
  const baseBefore = container.contains(range.startContainer) ? getBaseTextLengthBefore(container, range.startContainer, range.startOffset) : null;
  if (baseBefore !== null) {
    const candidate = baseBefore + (rawSelected.length - rawSelected.trimStart().length);
    if (text.slice(candidate, candidate + trimmed.length) === trimmed) start = candidate;
  }
  if (start === -1) start = text.indexOf(trimmed);
  return start !== -1 && start + trimmed.length <= text.length
    ? { start, end: start + trimmed.length, text: text.slice(start, start + trimmed.length) }
    : null;
}

function positionFuriganaSegments(text: string, furigana: readonly FuriganaSegment[] | null | undefined): PositionedFurigana[] | null {
  if (!furigana?.length) return null;
  const out: PositionedFurigana[] = [];
  let offset = 0, hasReading = false;
  for (const seg of furigana) {
    if (!seg.text) continue;
    const end = offset + seg.text.length;
    if (text.slice(offset, end) !== seg.text) return null;
    if (seg.reading) hasReading = true;
    out.push({ start: offset, end, text: seg.text, reading: seg.reading });
    offset = end;
  }
  return offset === text.length && hasReading ? out : null;
}

function renderTextRange(text: string, start: number, end: number, furigana: readonly PositionedFurigana[] | null): ComponentChildren {
  if (start >= end) return null;
  if (!furigana) return text.slice(start, end);
  const nodes: ComponentChildren[] = [];
  for (const seg of furigana) {
    if (seg.end <= start) continue;
    if (seg.start >= end) break;
    const s = Math.max(start, seg.start), e = Math.min(end, seg.end);
    nodes.push(
      seg.reading && s === seg.start && e === seg.end
        ? <ruby key={`ruby-${seg.start}-${seg.end}`} class="tm-ruby">{seg.text}<rt class="tm-rt">{seg.reading}</rt></ruby>
        : text.slice(s, e),
    );
  }
  return nodes;
}

export function AlignedText({
  rowKey = 'source', language, text, furigana: providedFurigana, alignment,
  activeGroupId, onHoverGroup, onSelectPhrase, onClearSelection,
}: AlignedTextProps) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const lastDispatchedRef = useRef({ key: '', ts: 0 });
  const [fetchedFurigana, setFetchedFurigana] = useState<FuriganaSegment[] | null>(null);

  useEffect(() => {
    if (providedFurigana !== undefined || language !== 'ja' || !text || !containsKanji(text)) {
      setFetchedFurigana(null);
      return;
    }
    let cancelled = false;
    setFetchedFurigana(null);
    void requestJapaneseFurigana(text).then((segs) => { if (!cancelled) setFetchedFurigana(segs); });
    return () => { cancelled = true; };
  }, [language, providedFurigana, text]);

  const positionedFurigana = useMemo(
    () => positionFuriganaSegments(text, providedFurigana !== undefined ? providedFurigana : fetchedFurigana),
    [fetchedFurigana, providedFurigana, text],
  );
  const hasFurigana = positionedFurigana !== null;

  const checkSelectionAndMatch = useCallback(() => {
    const container = containerRef.current;
    const selInfo = container ? getSelectionRangeInContainer(container) : null;
    if (!container || !selInfo) return;
    const { range, selectedText } = selInfo;
    const boundary = container.closest('.tm-row-text') ?? container;
    if (!boundary.contains(range.startContainer) || !boundary.contains(range.endContainer)) return;

    if (onSelectPhrase) {
      const offsets = computeSelectedOffsets(container, range, selectedText, text);
      if (!offsets) return;
      const key = `${rowKey}:${offsets.start}:${offsets.end}:${offsets.text}`;
      const now = Date.now();
      if (lastDispatchedRef.current.key === key && now - lastDispatchedRef.current.ts < 300) return;
      lastDispatchedRef.current = { key, ts: now };
      onSelectPhrase({ rowKey, text: offsets.text, start: offsets.start, end: offsets.end });
      return;
    }

    if (!('intersectsNode' in range) || typeof range.intersectsNode !== 'function') return;
    let bestGroupId: number | null = null, bestOverlap = 0;
    for (const el of container.querySelectorAll<HTMLElement>('.tm-aligned-phrase[data-group-id]')) {
      const groupId = Number(el.getAttribute('data-group-id'));
      if (!range.intersectsNode(el) || !Number.isInteger(groupId) || groupId <= 0) continue;
      let overlap = 1;
      if (typeof document !== 'undefined' && typeof document.createRange === 'function') {
        try {
          const pr = document.createRange(); pr.selectNodeContents(el);
          const inter = document.createRange();
          const useStart = range.compareBoundaryPoints(Range.START_TO_START, pr) >= 0;
          const useEnd = range.compareBoundaryPoints(Range.END_TO_END, pr) <= 0;
          inter.setStart(useStart ? range.startContainer : pr.startContainer, useStart ? range.startOffset : pr.startOffset);
          inter.setEnd(useEnd ? range.endContainer : pr.endContainer, useEnd ? range.endOffset : pr.endOffset);
          overlap = inter.toString().trim().length;
        } catch { overlap = 1; }
      }
      if (overlap > bestOverlap) { bestOverlap = overlap; bestGroupId = groupId; }
    }
    if (bestGroupId !== null) onHoverGroup(bestGroupId);
  }, [onHoverGroup, onSelectPhrase, rowKey, text]);

  useEffect(() => {
    if (!onSelectPhrase) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      checkSelectionAndMatch();
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; checkSelectionAndMatch(); }, 25);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key !== 'Escape') schedule(); };
    window.addEventListener('pointerup', schedule, true);
    window.addEventListener('mouseup', schedule, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener('pointerup', schedule, true);
      window.removeEventListener('mouseup', schedule, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [checkSelectionAndMatch, onSelectPhrase]);

  const plainSpan = (
    <span ref={containerRef} class={`tm-plain-text${hasFurigana ? ' tm-has-furigana' : ''}`} onMouseUp={checkSelectionAndMatch}>
      {renderTextRange(text, 0, text.length, positionedFurigana)}
    </span>
  );
  if (!alignment?.spans.length) return plainSpan;

  const sortedSpans = [...alignment.spans].sort((a, b) => a.start - b.start);
  const segments: ComponentChildren[] = [];
  let cursor = 0;

  for (const span of sortedSpans) {
    if (!span || span.start < cursor || span.end > text.length || span.start >= span.end) return plainSpan;
    if (span.start > cursor) segments.push(renderTextRange(text, cursor, span.start, positionedFurigana));
    const isHighlighted = activeGroupId !== null && activeGroupId === span.groupId;
    const toggle = () => (isHighlighted && onClearSelection ? onClearSelection() : onHoverGroup(isHighlighted ? null : span.groupId));
    segments.push(
      <span
        key={`${span.groupId}-${span.start}-${span.end}`}
        class={`tm-aligned-phrase${isHighlighted ? ' is-highlighted' : ''}`}
        data-group-id={span.groupId}
        data-highlighted={isHighlighted ? 'true' : 'false'}
        tabIndex={0}
        onClick={() => { const sel = getSelectionFromContainer(containerRef.current); if (!sel || sel.isCollapsed || !sel.toString().trim()) toggle(); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
      >
        {renderTextRange(text, span.start, span.end, positionedFurigana)}
      </span>,
    );
    cursor = span.end;
  }
  if (cursor < text.length) segments.push(renderTextRange(text, cursor, text.length, positionedFurigana));

  return (
    <span ref={containerRef} class={`tm-aligned-text${hasFurigana ? ' tm-has-furigana' : ''}`} onMouseUp={checkSelectionAndMatch}>
      {segments}
    </span>
  );
}
