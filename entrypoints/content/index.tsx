import { render } from 'preact';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { App } from './App';
import './style.css';

export default defineContentScript({
  matches: ['<all_urls>'],
  cssInjectionMode: 'ui',
  async main(ctx) {
    const ui = await createShadowRootUi(ctx, {
      name: 'transmatrix-ui',
      position: 'overlay',
      anchor: 'body',
      zIndex: 2147483647,
      onMount(container, _shadow, shadowHost) {
        const wrapper = document.createElement('div');
        container.append(wrapper);
        render(<App shadowHost={shadowHost} />, wrapper);
        return wrapper;
      },
      onRemove(wrapper) {
        if (wrapper) {
          render(null, wrapper);
          wrapper.remove();
        }
      },
    });

    ui.mount();
  },
});
