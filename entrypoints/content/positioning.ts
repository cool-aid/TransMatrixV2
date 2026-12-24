export interface ViewportPoint { x: number; y: number; }
export interface ViewportSize { width: number; height: number; }
export interface ElementSize { width: number; height: number; }
export interface SelectionRect { top: number; left: number; right: number; bottom: number; width: number; height: number; }

export const VIEWPORT_MARGIN = 12;
export const TRIGGER_SIZE = 32;
export const TRIGGER_WIDTH = 68;
export const TRIGGER_OFFSET = 8;
export const DEFAULT_WINDOW_WIDTH = 440;
export const DEFAULT_WINDOW_HEIGHT = 320;

export function getViewportSize(): ViewportSize {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  return {
    width: window.innerWidth || document.documentElement?.clientWidth || 1280,
    height: window.innerHeight || document.documentElement?.clientHeight || 800,
  };
}

export function clampPosition(
  x: number, y: number, elementWidth: number, elementHeight: number,
  viewport: ViewportSize = getViewportSize(), margin: number = VIEWPORT_MARGIN,
): ViewportPoint {
  const maxX = Math.max(margin, viewport.width - Math.max(0, elementWidth) - margin);
  const maxY = Math.max(margin, viewport.height - Math.max(0, elementHeight) - margin);
  return { x: Math.round(Math.min(Math.max(x, margin), maxX)), y: Math.round(Math.min(Math.max(y, margin), maxY)) };
}

export function computeTriggerPosition(rect: SelectionRect | null, viewport: ViewportSize = getViewportSize()): ViewportPoint {
  if (!rect) return clampPosition(viewport.width - TRIGGER_WIDTH - 24, 24, TRIGGER_WIDTH, TRIGGER_SIZE, viewport);
  const preferredX = rect.right + TRIGGER_OFFSET, preferredY = rect.bottom + TRIGGER_OFFSET;
  const y = preferredY + TRIGGER_SIZE + VIEWPORT_MARGIN <= viewport.height ? preferredY : rect.top - TRIGGER_SIZE - TRIGGER_OFFSET;
  const x = preferredX + TRIGGER_WIDTH + VIEWPORT_MARGIN <= viewport.width ? preferredX : rect.right - TRIGGER_WIDTH;
  return clampPosition(x, y, TRIGGER_WIDTH, TRIGGER_SIZE, viewport);
}

export function computeWindowPosition(
  rect: SelectionRect | null,
  windowSize: ElementSize = { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT },
  viewport: ViewportSize = getViewportSize(),
): ViewportPoint {
  const w = windowSize.width > 0 ? windowSize.width : Math.min(DEFAULT_WINDOW_WIDTH, viewport.width - VIEWPORT_MARGIN * 2);
  const h = windowSize.height > 0 ? windowSize.height : Math.min(DEFAULT_WINDOW_HEIGHT, viewport.height - VIEWPORT_MARGIN * 2);
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) {
    return clampPosition(Math.max(VIEWPORT_MARGIN, (viewport.width - w) / 2), 48, w, h, viewport);
  }
  const gap = 10;
  const y = rect.bottom + gap + h + VIEWPORT_MARGIN <= viewport.height
    ? rect.bottom + gap
    : rect.top - h - gap >= VIEWPORT_MARGIN ? rect.top - h - gap : rect.bottom + gap;
  return clampPosition(rect.left, y, w, h, viewport);
}
