export interface ShadowHostMountTarget {
  host: HTMLElement;
  useTopLayerPopover: boolean;
}

function isReplacedFullscreenElement(el: Element): boolean {
  return (
    el instanceof HTMLVideoElement ||
    el instanceof HTMLImageElement ||
    el instanceof HTMLCanvasElement ||
    el instanceof HTMLIFrameElement
  );
}

/**
 * Resolves the mount host for TransMatrix's Shadow DOM host so floating triggers
 * and translation windows remain visible above fullscreen elements (including
 * fullscreen `<video>` players).
 */
export function resolveShadowHostMountTarget(
  doc: Document = document,
): ShadowHostMountTarget | null {
  const fsEl = doc.fullscreenElement;
  if (fsEl instanceof HTMLElement) {
    if (isReplacedFullscreenElement(fsEl)) {
      const fallbackHost = doc.body ?? doc.documentElement;
      if (!fallbackHost) {
        return null;
      }
      return { host: fallbackHost, useTopLayerPopover: true };
    }
    return { host: fsEl, useTopLayerPopover: false };
  }

  const defaultHost = doc.body ?? doc.documentElement;
  if (!defaultHost) {
    return null;
  }
  return { host: defaultHost, useTopLayerPopover: false };
}

function isPopoverOpen(el: HTMLElement): boolean {
  try {
    return el.matches(':popover-open');
  } catch {
    return false;
  }
}

/**
 * Mounts or re-mounts `shadowHost` into `target` and manages `popover="manual"`
 * top-layer promotion when a replaced element (such as `<video>`) is fullscreen.
 */
export function syncShadowHostMount(
  shadowHost: HTMLElement,
  target: ShadowHostMountTarget,
  options?: { bringToFront?: boolean },
): void {
  if (!target.useTopLayerPopover && shadowHost.hasAttribute('popover')) {
    if (typeof shadowHost.hidePopover === 'function') {
      try {
        shadowHost.hidePopover();
      } catch {
        // Ignore if popover is already closed.
      }
    }
    shadowHost.removeAttribute('popover');
  }

  if (shadowHost.parentElement !== target.host) {
    target.host.append(shadowHost);
  }

  if (target.useTopLayerPopover) {
    if (!shadowHost.hasAttribute('popover')) {
      shadowHost.setAttribute('popover', 'manual');
    }
    if (typeof shadowHost.showPopover === 'function') {
      const alreadyOpen = isPopoverOpen(shadowHost);
      if (alreadyOpen && options?.bringToFront && typeof shadowHost.hidePopover === 'function') {
        try {
          shadowHost.hidePopover();
        } catch {
          // Ignore if popover is already closed.
        }
      }
      if (!alreadyOpen || options?.bringToFront) {
        try {
          shadowHost.showPopover();
        } catch {
          // Ignore if already open or unsupported in environment.
        }
      }
    }
  }
}
