export interface ViewportPoint {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ElementSize {
  width: number;
  height: number;
}

export interface SelectionRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export const VIEWPORT_MARGIN = 12;
export const TRIGGER_SIZE = 32;
export const TRIGGER_WIDTH = 68;
export const TRIGGER_OFFSET = 8;
export const DEFAULT_WINDOW_WIDTH = 440;
export const DEFAULT_WINDOW_HEIGHT = 320;

export function getViewportSize(): ViewportSize {
  if (typeof window === 'undefined') {
    return { width: 1280, height: 800 };
  }
  const width = window.innerWidth || document.documentElement?.clientWidth || 1280;
  const height = window.innerHeight || document.documentElement?.clientHeight || 800;
  return { width, height };
}

/**
 * Clamps an element's top-left coordinates so the entire box stays within the viewport
 * with at least `margin` px of breathing room on all sides.
 */
export function clampPosition(
  x: number,
  y: number,
  elementWidth: number,
  elementHeight: number,
  viewport: ViewportSize = getViewportSize(),
  margin: number = VIEWPORT_MARGIN,
): ViewportPoint {
  const safeWidth = Math.max(0, elementWidth);
  const safeHeight = Math.max(0, elementHeight);
  const maxX = Math.max(margin, viewport.width - safeWidth - margin);
  const maxY = Math.max(margin, viewport.height - safeHeight - margin);

  return {
    x: Math.round(Math.min(Math.max(x, margin), maxX)),
    y: Math.round(Math.min(Math.max(y, margin), maxY)),
  };
}

/**
 * Computes a clamped viewport position for the floating trigger icon next to the selection rect.
 * Falls back to a safe upper-right viewport position if no rect is available.
 */
export function computeTriggerPosition(
  rect: SelectionRect | null,
  viewport: ViewportSize = getViewportSize(),
): ViewportPoint {
  if (!rect) {
    return clampPosition(
      viewport.width - TRIGGER_WIDTH - 24,
      24,
      TRIGGER_WIDTH,
      TRIGGER_SIZE,
      viewport,
      VIEWPORT_MARGIN,
    );
  }

  const preferredX = rect.right + TRIGGER_OFFSET;
  const preferredY = rect.bottom + TRIGGER_OFFSET;

  // If placing below overflows the bottom edge, try above the selection first.
  const fitsBelow = preferredY + TRIGGER_SIZE + VIEWPORT_MARGIN <= viewport.height;
  const y = fitsBelow ? preferredY : rect.top - TRIGGER_SIZE - TRIGGER_OFFSET;

  // If placing to the right overflows, align to the right edge of the selection.
  const fitsRight = preferredX + TRIGGER_WIDTH + VIEWPORT_MARGIN <= viewport.width;
  const x = fitsRight ? preferredX : rect.right - TRIGGER_WIDTH;

  return clampPosition(x, y, TRIGGER_WIDTH, TRIGGER_SIZE, viewport, VIEWPORT_MARGIN);
}

/**
 * Computes a clamped viewport position for the translation window.
 * Opens near the selection rect when available, or uses a clean upper-right/centered fallback.
 */
export function computeWindowPosition(
  rect: SelectionRect | null,
  windowSize: ElementSize = { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT },
  viewport: ViewportSize = getViewportSize(),
): ViewportPoint {
  const effectiveWidth =
    windowSize.width > 0 ? windowSize.width : Math.min(DEFAULT_WINDOW_WIDTH, viewport.width - VIEWPORT_MARGIN * 2);
  const effectiveHeight =
    windowSize.height > 0 ? windowSize.height : Math.min(DEFAULT_WINDOW_HEIGHT, viewport.height - VIEWPORT_MARGIN * 2);

  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) {
    const fallbackX = Math.max(VIEWPORT_MARGIN, (viewport.width - effectiveWidth) / 2);
    const fallbackY = 48;
    return clampPosition(fallbackX, fallbackY, effectiveWidth, effectiveHeight, viewport, VIEWPORT_MARGIN);
  }

  const gap = 10;
  const fitsBelow = rect.bottom + gap + effectiveHeight + VIEWPORT_MARGIN <= viewport.height;
  const preferredY = fitsBelow
    ? rect.bottom + gap
    : rect.top - effectiveHeight - gap >= VIEWPORT_MARGIN
      ? rect.top - effectiveHeight - gap
      : rect.bottom + gap;

  return clampPosition(
    rect.left,
    preferredY,
    effectiveWidth,
    effectiveHeight,
    viewport,
    VIEWPORT_MARGIN,
  );
}
