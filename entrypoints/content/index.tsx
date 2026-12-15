import { render } from 'preact';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { App } from './App';
import styleCss from './style.css?inline';

export default defineContentScript({
  matches: ['<all_urls>'],
  cssInjectionMode: 'manual',
  async main(ctx) {
    let reattachNow: (() => void) | null = null;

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
              reattachNow?.();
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

    reattachNow = () => {
      if (ctx.isInvalid || ui.shadowHost.isConnected) {
        return;
      }
      const target = document.body ?? document.documentElement;
      if (target) {
        target.append(ui.shadowHost);
      }
    };

    if (ctx.isInvalid) {
      return;
    }

    ui.mount();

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
    });
  },
});
