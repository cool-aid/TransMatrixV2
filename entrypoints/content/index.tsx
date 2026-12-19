import { render } from 'preact';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { App } from './App';
import {
  resolveShadowHostMountTarget,
  syncShadowHostMount,
} from './fullscreenMount';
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
        render(
          <App
            shadowHost={shadowHost}
            ensureMounted={() => {
              reattachNow?.(true);
            }}
          />,
          wrapper,
        );
        return wrapper;
      },
      onRemove(wrapper) {
        if (wrapper) {
          render(null, wrapper);
          wrapper.remove();
        }
      },
    });

    reattachNow = (bringToFront = false) => {
      if (ctx.isInvalid) {
        return;
      }
      const target = resolveShadowHostMountTarget(document);
      if (!target) {
        return;
      }
      syncShadowHostMount(ui.shadowHost, target, { bringToFront });
    };

    if (ctx.isInvalid) {
      return;
    }

    ui.mount();
    reattachNow(false);

    const handleFullscreenChange = (): void => {
      reattachNow?.(false);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    // Next.js / React App Router hydration can remove unexpected children from <body> or <html>.
    // Watch for shadowHost detachment and re-attach it cleanly without resetting UI state.
    let reattachScheduled = false;
    const ensureAttached = (): void => {
      if (ctx.isInvalid || ui.shadowHost.isConnected || reattachScheduled) {
        return;
      }
      reattachScheduled = true;
      queueMicrotask(() => {
        reattachScheduled = false;
        reattachNow?.();
      });
    };

    let observedBody: HTMLElement | null = document.body;
    const observeCurrentTargets = (): void => {
      observer.disconnect();
      observer.observe(document.documentElement, { childList: true });
      observedBody = document.body;
      if (observedBody) {
        observer.observe(observedBody, { childList: true });
      }
    };

    const observer = new MutationObserver(() => {
      if (document.body !== observedBody) {
        observeCurrentTargets();
      }
      ensureAttached();
    });
    observeCurrentTargets();

    ctx.onInvalidated(() => {
      observer.disconnect();
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    });
  },
});
