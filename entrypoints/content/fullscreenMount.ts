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

export function resolveShadowHostMountTarget(doc: Document = document): ShadowHostMountTarget | null {
  const fsEl = doc.fullscreenElement;
  if (fsEl instanceof HTMLElement) {
    if (!isReplacedFullscreenElement(fsEl)) return { host: fsEl, useTopLayerPopover: false };
    const fallback = doc.body ?? doc.documentElement;
    return fallback ? { host: fallback, useTopLayerPopover: true } : null;
  }
  const defaultHost = doc.body ?? doc.documentElement;
  return defaultHost ? { host: defaultHost, useTopLayerPopover: false } : null;
}

function safeCall(fn?: () => void): void {
  try { fn?.(); } catch { /* ignore */ }
}

export function syncShadowHostMount(
  shadowHost: HTMLElement,
  target: ShadowHostMountTarget,
  options?: { bringToFront?: boolean },
): void {
  if (!target.useTopLayerPopover && shadowHost.hasAttribute('popover')) {
    safeCall(() => shadowHost.hidePopover?.());
    shadowHost.removeAttribute('popover');
  }
  if (shadowHost.parentElement !== target.host) target.host.append(shadowHost);
  if (!target.useTopLayerPopover) return;

  if (!shadowHost.hasAttribute('popover')) shadowHost.setAttribute('popover', 'manual');
  if (typeof shadowHost.showPopover !== 'function') return;

  let alreadyOpen = false;
  try { alreadyOpen = shadowHost.matches(':popover-open'); } catch { /* ignore */ }
  if (alreadyOpen && options?.bringToFront) safeCall(() => shadowHost.hidePopover?.());
  if (!alreadyOpen || options?.bringToFront) safeCall(() => shadowHost.showPopover());
}
