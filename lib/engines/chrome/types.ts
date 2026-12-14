export type ChromeAIAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export interface ChromeDownloadProgressEvent {
  loaded: number;
  total: number;
}

export interface ChromeCreateMonitor {
  addEventListener(
    type: 'downloadprogress',
    listener: (event: ChromeDownloadProgressEvent) => void,
  ): void;
}

export interface ChromeLanguageDetectionResult {
  detectedLanguage: string;
  confidence: number;
}

export interface ChromeLanguageDetector {
  detect(
    text: string,
    options?: { signal?: AbortSignal },
  ): Promise<ChromeLanguageDetectionResult[]>;
  destroy?: () => void;
}

export interface ChromeLanguageDetectorCreateOptions {
  signal?: AbortSignal;
  monitor?: (monitor: ChromeCreateMonitor) => void;
  expectedInputLanguages?: string[];
}

export interface ChromeLanguageDetectorStatic {
  availability(options?: {
    expectedInputLanguages?: string[];
  }): Promise<ChromeAIAvailability>;
  create(options?: ChromeLanguageDetectorCreateOptions): Promise<ChromeLanguageDetector>;
}

export interface ChromeTranslatorInstance {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  translateStreaming?: (
    text: string,
    options?: { signal?: AbortSignal },
  ) => AsyncIterable<string> | ReadableStream<string>;
  destroy?: () => void;
}

export interface ChromeTranslatorCreateOptions {
  sourceLanguage: string;
  targetLanguage: string;
  signal?: AbortSignal;
  monitor?: (monitor: ChromeCreateMonitor) => void;
}

export interface ChromeTranslatorStatic {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<ChromeAIAvailability>;
  create(options: ChromeTranslatorCreateOptions): Promise<ChromeTranslatorInstance>;
}

export interface ChromeLanguageModelMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChromeLanguageModelPromptOptions {
  signal?: AbortSignal;
  responseConstraint?: Record<string, unknown>;
}

export interface ChromeLanguageModelSession {
  prompt(
    input: string | ChromeLanguageModelMessage[],
    options?: ChromeLanguageModelPromptOptions,
  ): Promise<string>;
  destroy?: () => void;
}

export interface ChromeLanguageModelCreateOptions {
  signal?: AbortSignal;
  monitor?: (monitor: ChromeCreateMonitor) => void;
  initialPrompts?: ChromeLanguageModelMessage[];
  temperature?: number;
  topK?: number;
}

export interface ChromeLanguageModelStatic {
  availability(options?: Record<string, unknown>): Promise<ChromeAIAvailability>;
  create(options?: ChromeLanguageModelCreateOptions): Promise<ChromeLanguageModelSession>;
}

declare global {
  // Chrome 138+ Built-in AI global namespaces (non-experimental).
  // eslint-disable-next-line no-var
  var LanguageDetector: ChromeLanguageDetectorStatic | undefined;
  // eslint-disable-next-line no-var
  var Translator: ChromeTranslatorStatic | undefined;
  // eslint-disable-next-line no-var
  var LanguageModel: ChromeLanguageModelStatic | undefined;
}

export function getChromeLanguageDetectorApi(): ChromeLanguageDetectorStatic | undefined {
  return globalThis.LanguageDetector;
}

export function getChromeTranslatorApi(): ChromeTranslatorStatic | undefined {
  return globalThis.Translator;
}

export function getChromeLanguageModelApi(): ChromeLanguageModelStatic | undefined {
  return globalThis.LanguageModel;
}
