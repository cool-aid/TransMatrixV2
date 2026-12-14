import type { SelectionRect } from './positioning';

export interface SelectionDetails {
  text: string;
  rect: SelectionRect | null;
}

/**
 * Returns true if `node` lives inside `container` or inside a ShadowRoot hosted by `container`.
 */
export function isNodeInsideContainer(
  node: Node | null | undefined,
  container: Element | null | undefined,
): boolean {
  if (!node || !container) {
    return false;
  }

  if (container.contains(node)) {
    return true;
  }

  let currentRoot: Node = node.getRootNode();
  while (currentRoot && currentRoot instanceof ShadowRoot) {
    const host = currentRoot.host;
    if (host === container || container.contains(host)) {
      return true;
    }
    currentRoot = host.getRootNode();
  }

  return false;
}

function toSelectionRect(rect: DOMRect | DOMRectReadOnly | null | undefined): SelectionRect | null {
  if (!rect) return null;
  if (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0) {
    return null;
  }
  return {
    top: rect.top,
    left: rect.left,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function getRangeRect(range: Range): SelectionRect | null {
  const direct = toSelectionRect(range.getBoundingClientRect?.());
  if (direct) return direct;

  const clientRects = range.getClientRects?.();
  if (clientRects && clientRects.length > 0) {
    return toSelectionRect(clientRects[clientRects.length - 1]);
  }
  return null;
}

function getFormControlSelection(
  ignoreContainer?: Element | null,
): SelectionDetails | null {
  const active = document.activeElement;
  if (!active || isNodeInsideContainer(active, ignoreContainer)) {
    return null;
  }

  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    const type = active instanceof HTMLInputElement ? active.type.toLowerCase() : 'textarea';
    if (
      active instanceof HTMLInputElement &&
      type !== 'text' &&
      type !== 'search' &&
      type !== 'url' &&
      type !== 'email' &&
      type !== 'tel'
    ) {
      return null;
    }

    const start = active.selectionStart;
    const end = active.selectionEnd;
    if (typeof start === 'number' && typeof end === 'number' && end > start) {
      const selected = active.value.slice(start, end).trim();
      if (selected.length > 0) {
        return {
          text: selected,
          rect: toSelectionRect(active.getBoundingClientRect?.()),
        };
      }
    }
  }

  return null;
}

/**
 * Extracts the current non-empty page selection and its viewport bounding rect,
 * ignoring selections made inside `ignoreContainer` (e.g. the TransMatrix Shadow DOM).
 */
export function getSelectionDetails(
  ignoreContainer?: Element | null,
): SelectionDetails | null {
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    const text = selection.toString().trim();
    if (text.length > 0) {
      if (
        isNodeInsideContainer(selection.anchorNode, ignoreContainer) ||
        isNodeInsideContainer(selection.focusNode, ignoreContainer)
      ) {
        return null;
      }

      const range = selection.getRangeAt(0);
      if (isNodeInsideContainer(range.commonAncestorContainer, ignoreContainer)) {
        return null;
      }

      return {
        text,
        rect: getRangeRect(range),
      };
    }
  }

  return getFormControlSelection(ignoreContainer);
}
