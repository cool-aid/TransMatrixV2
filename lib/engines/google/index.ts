export {
  GOOGLE_CLOUD_V2_DETECT_URL,
  GOOGLE_CLOUD_V2_TRANSLATE_URL,
  GOOGLE_FREE_TRANSLATE_URL,
  GoogleTranslateError,
  detectWithGoogle,
  normalizeGoogleLanguageCode,
  testGoogleConnection,
  toGoogleLanguageCode,
  translateWithGoogle,
  type DetectWithGoogleParams,
  type DetectWithGoogleResult,
  type TranslateWithGoogleParams,
  type TranslateWithGoogleResult,
} from './httpClient';
export {
  detectViaGoogleBackground,
  testGoogleConnectionViaBackground,
  translateViaGoogleBackground,
  type DetectViaGoogleBackgroundParams,
  type TranslateViaGoogleBackgroundParams,
} from './proxyClient';
export { GoogleTranslator, type GoogleTranslatorOptions } from './translator';
export { GoogleDetector } from './detector';
