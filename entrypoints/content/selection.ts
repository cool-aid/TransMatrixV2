import type { SelectionRect } from './positioning';

export interface SelectionDetails {
  text: string;
  rect: SelectionRect | null;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel']);

export function isNodeInsideContainer(
  node: Node | null | undefined,
  container: Element | null | undefined,
): boolean {
  if (!node || !container) return false;
  if (container.contains(node)) return true;
  let root: Node = node.getRootNode();
  while (root && root instanceof ShadowRoot) {
    if (root.host === container || container.contains(root.host)) return true;
    root = root.host.getRootNode();
  }
  return false;
}

function toSelectionRect(rect: DOMRect | DOMRectReadOnly | null | undefined): SelectionRect | null {
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) return null;
  return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
}

function getFormControlSelection(ignoreContainer?: Element | null): SelectionDetails | null {
  const active = document.activeElement;
  if (!active || isNodeInsideContainer(active, ignoreContainer)) return null;
  if (!(active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement)) return null;
  if (active instanceof HTMLInputElement && !TEXT_INPUT_TYPES.has(active.type.toLowerCase())) return null;
  const { selectionStart: start, selectionEnd: end } = active;
  if (typeof start !== 'number' || typeof end !== 'number' || end <= start) return null;
  const text = active.value.slice(start, end).trim();
  return text ? { text, rect: toSelectionRect(active.getBoundingClientRect?.()) } : null;
}

export function getSelectionDetails(ignoreContainer?: Element | null): SelectionDetails | null {
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    const text = selection.toString().trim();
    if (text) {
      if (
        isNodeInsideContainer(selection.anchorNode, ignoreContainer) ||
        isNodeInsideContainer(selection.focusNode, ignoreContainer)
      ) return null;
      const range = selection.getRangeAt(0);
      if (isNodeInsideContainer(range.commonAncestorContainer, ignoreContainer)) return null;
      const clientRects = range.getClientRects?.();
      const rect =
        toSelectionRect(range.getBoundingClientRect?.()) ??
        (clientRects?.length ? toSelectionRect(clientRects[clientRects.length - 1]) : null);
      return { text, rect };
    }
  }
  return getFormControlSelection(ignoreContainer);
}
