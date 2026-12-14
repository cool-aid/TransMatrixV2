export default defineContentScript({
  matches: ['<all_urls>'],
  cssInjectionMode: 'ui',
  main() {
    // Content script entrypoint (implemented in M3C).
  },
});
