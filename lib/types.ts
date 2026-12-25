import type { UiLanguage } from './i18n';
import type { SupertonicVoiceId } from './tts/languages';

export type LanguageCode = 'zh' | 'zh-Hant' | 'en' | 'fr' | 'de' | 'it' | 'ja' | 'ko' | 'pt' | 'ru' | 'es' | 'th';
export type SourceLanguage = 'auto' | LanguageCode;
export type EngineMode = 'chrome' | 'local';
export type TranslationRowStatus = 'idle' | 'loading' | 'thinking' | 'streaming' | 'done' | 'error';
export type GrammarStatus = 'idle' | 'loading' | 'thinking' | 'done' | 'error';

export interface LanguageInfo { readonly code: LanguageCode; readonly name: string; }
export interface LocalModelInfo { id: string; ownedBy?: string; }
export interface DetectResult { language: LanguageCode; confidence: number; }
export interface AlignedPhrase { groupId: number; phrases: Record<string, string>; }
export interface VerifiedSpan { groupId: number; start: number; end: number; text: string; }
export interface VerifiedRowAlignment { rowKey: string; spans: VerifiedSpan[]; }
export interface AlignmentResult { groups: AlignedPhrase[]; rows: Record<string, VerifiedRowAlignment | null>; }
export interface GrammarExample { sentence: string; translation?: string; }
export interface GrammarPoint { title: string; explanation: string; examples: GrammarExample[]; }
export interface GrammarExplanation { sourceLanguage: LanguageCode; explanationLanguage: LanguageCode; points: GrammarPoint[]; }
export interface AlignTargetInput { language: LanguageCode; text: string; }
export interface MatchPhraseRowInput { rowKey: string; language: LanguageCode; text: string; }
export interface SelectedPhraseInput { rowKey: string; text: string; start: number; end: number; }
export interface RowGrammarState { status: GrammarStatus; data?: GrammarExplanation; error?: string; }

export interface Settings {
  uiLanguage: UiLanguage;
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
  languagePair?: { source: LanguageCode; target: LanguageCode };
  loaded: number;
  total: number;
  ratio: number;
}

interface RequestCallbacks {
  signal?: AbortSignal;
  onThinking?: (isThinking: boolean) => void;
  onProgress?: (progress: DownloadProgress) => void;
}

export interface Detector {
  readonly engine: 'chrome';
  isAvailable(): Promise<boolean>;
  detect(text: string, options?: { signal?: AbortSignal; onProgress?: (progress: DownloadProgress) => void }): Promise<DetectResult | null>;
}

export interface TranslateRequest extends RequestCallbacks {
  text: string;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  onChunk?: (accumulatedText: string, delta: string) => void;
}

export interface Translator {
  readonly engine: EngineMode;
  readonly modelName?: string;
  translate(request: TranslateRequest): Promise<string>;
}

export interface AlignRequest extends RequestCallbacks {
  sourceLanguage: LanguageCode;
  sourceText: string;
  targets: AlignTargetInput[];
}

export interface MatchPhraseRequest extends RequestCallbacks {
  selectedRowKey: string;
  selectedLanguage: LanguageCode;
  selectedText: string;
  selectedStart: number;
  selectedEnd: number;
  rows: MatchPhraseRowInput[];
}

export interface ExplainGrammarRequest extends RequestCallbacks {
  sourceLanguage: LanguageCode;
  sourceText: string;
  explanationLanguage: LanguageCode;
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
