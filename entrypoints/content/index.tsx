import { render } from 'preact';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { App } from './App';
import { resolveShadowHostMountTarget, syncShadowHostMount } from './fullscreenMount';
import styleCss from './style.css?inline';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  cssInjectionMode: 'manual',
  async main(ctx) {
    let reattachNow: ((bringToFront?: boolean) => void) | null = null;
    const ui = await createShadowRootUi(ctx, {
      name: 'transmatrix-ui',
      position: 'overlay',
      anchor: 'body',
      zIndex: 2147483647,
      css: styleCss.replaceAll(':root', ':host'),
      onMount(container, _shadow, shadowHost) {
        const wrapper = document.createElement('div');
        container.append(wrapper);
        render(<App shadowHost={shadowHost} ensureMounted={() => reattachNow?.(true)} />, wrapper);
        return wrapper;
      },
      onRemove(wrapper) {
        if (!wrapper) return;
        render(null, wrapper);
        wrapper.remove();
      },
    });

    reattachNow = (bringToFront = false) => {
      if (ctx.isInvalid) return;
      const target = resolveShadowHostMountTarget(document);
      if (target) syncShadowHostMount(ui.shadowHost, target, { bringToFront });
    };
    if (ctx.isInvalid) return;
    ui.mount();
    reattachNow(false);

    const onFullscreen = () => reattachNow?.(false);
    document.addEventListener('fullscreenchange', onFullscreen);

    let reattachScheduled = false;
    let observedBody: HTMLElement | null = document.body;
    const observer = new MutationObserver(() => {
      if (document.body !== observedBody) observeTargets();
      if (ctx.isInvalid || ui.shadowHost.isConnected || reattachScheduled) return;
      reattachScheduled = true;
      queueMicrotask(() => { reattachScheduled = false; reattachNow?.(); });
    });
    const observeTargets = () => {
      observer.disconnect();
      observer.observe(document.documentElement, { childList: true });
      observedBody = document.body;
      if (observedBody) observer.observe(observedBody, { childList: true });
    };
    observeTargets();

    ctx.onInvalidated(() => {
      observer.disconnect();
      document.removeEventListener('fullscreenchange', onFullscreen);
    });
  },
});
