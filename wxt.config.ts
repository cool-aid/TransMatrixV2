import path from 'node:path';
import { defineConfig } from 'wxt';
import preact from '@preact/preset-vite';

export default defineConfig({
  vite: () => ({
    plugins: [preact()],
    resolve: {
      alias: {
        path: path.resolve(__dirname, 'lib/tts/pathShim.ts'),
      },
    },
  }),
  manifest: {
    name: '__MSG_extName__',
    short_name: 'TransMatrix',
    version: '2.1.2',
    default_locale: 'en',
    description: '__MSG_extDescription__',
    permissions: ['storage', 'unlimitedStorage', 'contextMenus', 'offscreen', 'tts'],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    icons: {
      16: 'icon/16.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    web_accessible_resources: [
      {
        resources: ['icon/*.png'],
        matches: ['<all_urls>'],
      },
    ],
  },
});
