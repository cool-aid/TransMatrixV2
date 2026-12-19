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
    name: 'TransMatrix',
    version: '2.0.0',
    description:
      'Translate selected text into multiple languages simultaneously using on-device AI.',
    permissions: ['storage', 'unlimitedStorage', 'contextMenus', 'offscreen', 'tts'],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    host_permissions: [
      'http://localhost/*',
      'https://localhost/*',
      'http://127.0.0.1/*',
      'https://127.0.0.1/*',
      'https://huggingface.co/*',
      'https://*.huggingface.co/*',
      'https://*.hf.co/*',
      'https://translate.googleapis.com/*',
      'https://translation.googleapis.com/*',
    ],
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
