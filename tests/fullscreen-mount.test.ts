// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveShadowHostMountTarget,
  syncShadowHostMount,
} from '../entrypoints/content/fullscreenMount';

describe('TransMatrix fullscreen top-layer mounting', () => {
  afterEach(() => {
    document.body.replaceChildren();
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: null,
    });
    delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover;
    delete (HTMLElement.prototype as { hidePopover?: unknown }).hidePopover;
    vi.restoreAllMocks();
  });

  it('mounts inside a non-replaced fullscreen container and returns to body on exit', () => {
    const player = document.createElement('div');
    const host = document.createElement('div');
    document.body.append(player, host);

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: player,
    });

    const fsTarget = resolveShadowHostMountTarget(document);
    expect(fsTarget).toEqual({ host: player, useTopLayerPopover: false });
    syncShadowHostMount(host, fsTarget!);
    expect(host.parentElement).toBe(player);
    expect(host.hasAttribute('popover')).toBe(false);

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: null,
    });

    const normalTarget = resolveShadowHostMountTarget(document);
    expect(normalTarget).toEqual({ host: document.body, useTopLayerPopover: false });
    syncShadowHostMount(host, normalTarget!);
    expect(host.parentElement).toBe(document.body);
  });

  it('promotes shadow host via popover="manual" above direct <video> fullscreen and brings it to front', () => {
    const showPopover = vi.fn();
    const hidePopover = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      writable: true,
      value: showPopover,
    });
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      writable: true,
      value: hidePopover,
    });

    const video = document.createElement('video');
    const host = document.createElement('div');
    document.body.append(video, host);

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: video,
    });

    const target = resolveShadowHostMountTarget(document);
    expect(target).toEqual({ host: document.body, useTopLayerPopover: true });

    syncShadowHostMount(host, target!);
    expect(host.parentElement).toBe(document.body);
    expect(video.contains(host)).toBe(false);
    expect(host.getAttribute('popover')).toBe('manual');
    expect(showPopover).toHaveBeenCalledTimes(1);

    // Exiting fullscreen removes popover and closes it cleanly
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: null,
    });
    const exitTarget = resolveShadowHostMountTarget(document);
    syncShadowHostMount(host, exitTarget!);
    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(host.hasAttribute('popover')).toBe(false);
  });
});
