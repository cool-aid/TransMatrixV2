import type { SupertonicVoiceId } from './tts/languages';

/**
 * Supported target/source language codes in TransMatrix v2.
 */
export type LanguageCode =
  | 'zh'
  | 'en'
  | 'fr'
  | 'de'
  | 'it'
  | 'ja'
  | 'ko'
  | 'pt'
  | 'ru'
  | 'es';

export type SourceLanguage = 'auto' | LanguageCode;

export interface LanguageInfo {
  readonly code: LanguageCode;
  readonly name: string;
}

export type EngineMode = 'chrome' | 'local' | 'google';

export type GoogleTranslateVariant = 'free' | 'cloud-v2';

export interface GoogleConnectionTestResult {
  ok: boolean;
  reachable: boolean;
  variant: GoogleTranslateVariant;
  error?: string;
}

export interface Settings {
  sourceLanguage: SourceLanguage;
  targetLanguages: LanguageCode[];
  engineMode: EngineMode;
  localServerUrl: string;
  localModel: string;
  grammarEnabled: boolean;
  grammarLanguage: LanguageCode;
  ttsSpeed: number;
  ttsVoice: SupertonicVoiceId;
}

export interface LocalModelInfo {
  id: string;
  ownedBy?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  reachable: boolean;
  models: LocalModelInfo[];
  selectedModel: string | null;
  modelLoaded: boolean;
  error?: string;
}

export interface DownloadProgress {
  kind: 'language-detector' | 'translator' | 'language-model';
  languagePair?: {
    source: LanguageCode;
    target: LanguageCode;
  };
  loaded: number;
  total: number;
  ratio: number;
}

export interface AlignedPhrase {
  groupId: number;
  /** Map from row key ('source' or target LanguageCode) to the phrase text in that row. */
  phrases: Record<string, string>;
}

export interface VerifiedSpan {
  groupId: number;
  start: number;
  end: number;
  text: string;
}

export interface VerifiedRowAlignment {
  rowKey: string;
  spans: VerifiedSpan[];
}

export interface AlignmentResult {
  groups: AlignedPhrase[];
  /** Verified spans per row ('source' or target LanguageCode). Null means verification failed for that row. */
  rows: Record<string, VerifiedRowAlignment | null>;
}

export interface GrammarExample {
  sentence: string;
  translation?: string;
}

export interface GrammarPoint {
  title: string;
  explanation: string;
  examples: GrammarExample[];
}

export interface GrammarExplanation {
  sourceLanguage: LanguageCode;
  explanationLanguage: LanguageCode;
  points: GrammarPoint[];
}

export interface DetectResult {
  language: LanguageCode;
  confidence: number;
}

export interface Detector {
  readonly engine: 'chrome' | 'google';
  isAvailable(): Promise<boolean>;
  detect(
    text: string,
    options?: {
      signal?: AbortSignal;
      onProgress?: (progress: DownloadProgress) => void;
    },
  ): Promise<DetectResult | null>;
}

export interface TranslateRequest {
  text: string;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  signal?: AbortSignal;
  onChunk?: (accumulatedText: string, delta: string) => void;
  onThinking?: (isThinking: boolean) => void;
  onProgress?: (progress: DownloadProgress) => void;
}

export interface Translator {
  readonly engine: EngineMode;
  readonly modelName?: string;
  translate(request: TranslateRequest): Promise<string>;
}

export interface AlignTargetInput {
  language: LanguageCode;
  text: string;
}

export interface AlignRequest {
  sourceLanguage: LanguageCode;
  sourceText: string;
  targets: AlignTargetInput[];
  signal?: AbortSignal;
  onThinking?: (isThinking: boolean) => void;
  onProgress?: (progress: DownloadProgress) => void;
}

export interface MatchPhraseRowInput {
  rowKey: string;
  language: LanguageCode;
  text: string;
}

export interface MatchPhraseRequest {
  selectedRowKey: string;
  selectedLanguage: LanguageCode;
  selectedText: string;
  selectedStart: number;
  selectedEnd: number;
  rows: MatchPhraseRowInput[];
  signal?: AbortSignal;
  onThinking?: (isThinking: boolean) => void;
  onProgress?: (progress: DownloadProgress) => void;
}

export interface SelectedPhraseInput {
  rowKey: string;
  text: string;
  start: number;
  end: number;
}

export interface ExplainGrammarRequest {
  sourceLanguage: LanguageCode;
  sourceText: string;
  explanationLanguage: LanguageCode;
  signal?: AbortSignal;
  onThinking?: (isThinking: boolean) => void;
  onProgress?: (progress: DownloadProgress) => void;
}

export interface Reasoner {
  readonly engine: EngineMode;
  readonly modelName?: string;
  isAvailable(): Promise<boolean>;
  align(request: AlignRequest): Promise<AlignmentResult | null>;
  matchPhrase(request: MatchPhraseRequest): Promise<AlignmentResult | null>;
  explainGrammar(request: ExplainGrammarRequest): Promise<GrammarExplanation | null>;
}

export interface EngineResolution {
  requestedEngine: EngineMode;
  activeEngine: EngineMode;
  modelName?: string;
  fallbackNotice?: string;
  detector: Detector;
  translator: Translator;
  reasoner: Reasoner | null;
}

export type TranslationRowStatus =
  | 'idle'
  | 'loading'
  | 'thinking'
  | 'streaming'
  | 'done'
  | 'error';

export type GrammarStatus = 'idle' | 'loading' | 'thinking' | 'done' | 'error';

export interface RowGrammarState {
  status: GrammarStatus;
  data?: GrammarExplanation;
  error?: string;
}

export interface TranslationRowState {
  targetLanguage: LanguageCode;
  status: TranslationRowStatus;
  text: string;
  error?: string;
  downloadProgress?: DownloadProgress;
}

export interface TranslationSessionState {
  sessionId: string;
  sourceText: string;
  wasTruncated: boolean;
  originalLength: number;
  detectedSourceLanguage: LanguageCode | null;
  activeEngine: EngineMode | null;
  modelName?: string;
  notices: string[];
  needsUserActivation?: boolean;
  downloadProgress?: DownloadProgress;
  sourceGrammar: RowGrammarState;
  rows: TranslationRowState[];
  alignmentStatus: 'idle' | 'loading' | 'thinking' | 'done' | 'unavailable';
  alignment: AlignmentResult | null;
  reasonerAvailable: boolean;
  fromCache: boolean;
}
