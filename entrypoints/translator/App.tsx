import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DEFAULT_SETTINGS } from '@/lib/constants';
import {
  localeToLangTag,
  resolveLocale,
  setActiveUiLanguage,
  translate,
} from '@/lib/i18n';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import {
  TranslationOrchestrator,
  createTranslationOrchestrator,
} from '@/lib/pipeline';
import { loadSettings, saveSettings, subscribeSettings } from '@/lib/settings';
import {
  TtsClient,
  type TtsState,
  isInstalledAudioLanguage,
  loadTtsModelInstalled,
  subscribeTtsModelInstalled,
} from '@/lib/tts';
import type {
  EngineMode,
  LanguageCode,
  SelectedPhraseInput,
  Settings,
  TranslationSessionState,
} from '@/lib/types';
import { TranslationWindow } from '../content/components/TranslationWindow';

export const PENDING_TRANSLATION_STORAGE_KEY = 'transmatrix_pending_translation_v1';

export interface TranslatorAppProps {
  orchestrator?: TranslationOrchestrator;
  ttsClient?: TtsClient;
  initialText?: string;
}

function getIconUrl(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      return chrome.runtime.getURL('icon/48.png');
    }
  } catch {
    // Fallback outside extension runtime.
  }
  return '/icon/48.png';
}

const noopDrag = () => undefined;

/**
 * Standalone TransMatrix translation window used as a fallback when a tab cannot host
 * content scripts (e.g. local `file://` PDFs without file URL access or restricted browser pages).
 */
export function TranslatorApp({
  orchestrator: providedOrchestrator,
  ttsClient: providedTtsClient,
  initialText,
}: TranslatorAppProps) {
  const orchestrator = useMemo(
    () => providedOrchestrator ?? createTranslationOrchestrator(),
    [providedOrchestrator],
  );
  const ttsClient = useMemo(
    () => providedTtsClient ?? new TtsClient(),
    [providedTtsClient],
  );
  const iconUrl = useMemo(() => getIconUrl(), []);

  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [sessionState, setSessionState] = useState<TranslationSessionState | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<number | null>(null);
  const [copiedRow, setCopiedRow] = useState<string | null>(null);
  const [grammarCollapsed, setGrammarCollapsed] = useState(false);
  const [ttsState, setTtsState] = useState<TtsState>(() => ttsClient.getState());
  const [ttsModelInstalled, setTtsModelInstalled] = useState(false);
  const [hasText, setHasText] = useState(false);
  const locale = resolveLocale(settings.uiLanguage);

  useEffect(() => {
    setActiveUiLanguage(settings.uiLanguage);
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = localeToLangTag(locale);
    }
  }, [settings.uiLanguage, locale]);

  const mountedRef = useRef(true);
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const settingsReadyRef = useRef(false);
  const loadPromiseRef = useRef<Promise<Settings> | null>(null);
  const ttsModelInstalledRef = useRef(false);
  ttsModelInstalledRef.current = ttsModelInstalled;
  const currentQueryTextRef = useRef('');
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ensureSettings = useCallback(async (): Promise<Settings> => {
    if (settingsReadyRef.current) {
      return settingsRef.current;
    }
    if (loadPromiseRef.current) {
      return await loadPromiseRef.current;
    }
    return settingsRef.current;
  }, []);

  const translateText = useCallback(
    async (rawText: string, overrideSettings?: Settings) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;

      const requestSeq = ++requestSeqRef.current;
      currentQueryTextRef.current = trimmed;
      ttsClient.stop();
      setHasText(true);
      setSessionState(null);
      setActiveGroupId(null);
      setCopiedRow(null);
      setGrammarCollapsed(false);

      const activeSettings = overrideSettings ?? (await ensureSettings());
      if (!mountedRef.current || requestSeq !== requestSeqRef.current) {
        return;
      }

      try {
        await orchestrator.translate(trimmed, activeSettings, (nextState) => {
          if (!mountedRef.current || requestSeq !== requestSeqRef.current) {
            return;
          }
          setSessionState(nextState);
        });
      } catch {
        // Orchestrator reports row/session errors through state.
      }
    },
    [ensureSettings, orchestrator, ttsClient],
  );

  // Hydrate settings + TTS state + initial pending text.
  useEffect(() => {
    mountedRef.current = true;

    const loadInitialSettings = async (): Promise<Settings> => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const loaded = await loadSettings();
          if (mountedRef.current) {
            settingsRef.current = loaded;
            settingsReadyRef.current = true;
            setSettings(loaded);
          }
          return loaded;
        }
      } catch {
        // Fallback to defaults.
      }
      settingsReadyRef.current = true;
      return settingsRef.current;
    };

    loadPromiseRef.current = loadInitialSettings();

    void loadTtsModelInstalled()
      .then((installed) => {
        if (mountedRef.current) {
          ttsModelInstalledRef.current = installed;
          setTtsModelInstalled(installed);
        }
      })
      .catch(() => undefined);

    const unsubscribeInstalled = subscribeTtsModelInstalled((installed) => {
      if (mountedRef.current) {
        ttsModelInstalledRef.current = installed;
        setTtsModelInstalled(installed);
      }
    });

    let unsubscribeSettings: (() => void) | undefined;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        unsubscribeSettings = subscribeSettings((updated) => {
          if (!mountedRef.current) return;
          settingsRef.current = updated;
          settingsReadyRef.current = true;
          setSettings(updated);
        });
      }
    } catch {
      // Ignore outside Chrome runtime.
    }

    // Load initial text from prop, URL query param, or session storage.
    void (async () => {
      let text = initialText?.trim() ?? '';
      if (!text && typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        text = params.get('text')?.trim() ?? '';
      }
      if (!text && typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
        try {
          const stored = await chrome.storage.session.get(PENDING_TRANSLATION_STORAGE_KEY);
          const pending = stored?.[PENDING_TRANSLATION_STORAGE_KEY];
          if (typeof pending === 'string' && pending.trim().length > 0) {
            text = pending.trim();
          }
        } catch {
          // Ignore session storage read errors.
        }
      }
      if (text && mountedRef.current) {
        void translateText(text);
      }
    })();

    return () => {
      mountedRef.current = false;
      unsubscribeSettings?.();
      unsubscribeInstalled();
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      if (typeof orchestrator.dispose === 'function') {
        orchestrator.dispose();
      } else {
        orchestrator.cancel();
      }
      ttsClient.dispose();
    };
  }, [initialText, orchestrator, translateText, ttsClient]);

  useEffect(() => {
    setTtsState(ttsClient.getState());
    return ttsClient.subscribe((next) => {
      if (mountedRef.current) {
        setTtsState(next);
      }
    });
  }, [ttsClient]);

  // Listen for subsequent TRANSLATE_SELECTION messages if this standalone window is reused.
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage?.addListener) {
      return;
    }

    const onMessage = (message: unknown): void => {
      if (!message || typeof message !== 'object') return;
      const msg = message as Partial<RuntimeMessage>;
      if (msg.type === 'TRANSLATE_SELECTION' && typeof msg.text === 'string' && msg.text.trim()) {
        void translateText(msg.text);
      }
    };

    chrome.runtime.onMessage.addListener(onMessage);
    return () => {
      try {
        chrome.runtime?.onMessage?.removeListener?.(onMessage);
      } catch {
        // Ignore on unload.
      }
    };
  }, [translateText]);

  const handleClose = useCallback(() => {
    orchestrator.cancel();
    ttsClient.stop();
    if (typeof window !== 'undefined' && typeof window.close === 'function') {
      window.close();
    }
  }, [orchestrator, ttsClient]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const handleSwitchEngine = useCallback(() => {
    const currentEngine = sessionState?.activeEngine ?? settingsRef.current.engineMode;
    const nextEngine: EngineMode = currentEngine === 'chrome' ? 'local' : 'chrome';

    const nextSettings: Settings = {
      ...settingsRef.current,
      engineMode: nextEngine,
    };
    settingsRef.current = nextSettings;
    setSettings(nextSettings);

    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        void saveSettings({ engineMode: nextEngine }).catch(() => undefined);
      }
    } catch {
      // Ignore storage errors.
    }

    if (currentQueryTextRef.current) {
      void translateText(currentQueryTextRef.current, nextSettings);
    }
  }, [sessionState?.activeEngine, translateText]);

  const handleCopyRow = useCallback((targetLanguage: LanguageCode, text: string) => {
    if (!text) return;
    try {
      void Promise.resolve(navigator.clipboard?.writeText?.(text)).catch(() => undefined);
    } catch {
      // Ignore clipboard write errors.
    }
    setCopiedRow(targetLanguage);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setCopiedRow(null);
      }
    }, 1600);
  }, []);

  const handleSpeakRow = useCallback(
    (targetKey: string, text: string, language: LanguageCode) => {
      if (!isInstalledAudioLanguage(language, ttsModelInstalledRef.current)) return;
      ttsClient.speak({
        targetKey,
        text,
        language,
        speed: settingsRef.current.ttsSpeed,
        voice: settingsRef.current.ttsVoice,
      });
    },
    [ttsClient],
  );

  const handleExplainGrammar = useCallback(() => {
    setGrammarCollapsed(false);
    void orchestrator
      .explainGrammar(settingsRef.current, (nextState) => {
        if (mountedRef.current) {
          setSessionState(nextState);
        }
      })
      .catch(() => undefined);
  }, [orchestrator]);

  const handleRetry = useCallback(() => {
    if (currentQueryTextRef.current) {
      void translateText(currentQueryTextRef.current, settingsRef.current);
    }
  }, [translateText]);

  const handleSelectPhrase = useCallback(
    (selection: SelectedPhraseInput) => {
      if (typeof orchestrator.matchPhrase !== 'function') return;
      setActiveGroupId(1);
      void orchestrator
        .matchPhrase(selection, (nextState) => {
          if (mountedRef.current) {
            setSessionState(nextState);
          }
        })
        .catch(() => undefined);
    },
    [orchestrator],
  );

  const handleClearSelection = useCallback(() => {
    setActiveGroupId(null);
    if (typeof orchestrator.clearPhraseMatch === 'function') {
      orchestrator.clearPhraseMatch((nextState) => {
        if (mountedRef.current) {
          setSessionState(nextState);
        }
      });
    }
  }, [orchestrator]);

  return (
    <div class="tm-root tm-standalone-root">
      {hasText ? (
        <TranslationWindow
          windowRef={() => undefined}
          position={{ x: 0, y: 0 }}
          iconUrl={iconUrl}
          settings={settings}
          sessionState={sessionState}
          activeGroupId={activeGroupId}
          copiedRow={copiedRow}
          grammarCollapsed={grammarCollapsed}
          ttsState={ttsState}
          ttsModelInstalled={ttsModelInstalled}
          onClose={handleClose}
          onStartDragPointer={noopDrag}
          onStartDragMouse={noopDrag}
          onSwitchEngine={handleSwitchEngine}
          onCopyRow={handleCopyRow}
          onSpeakRow={handleSpeakRow}
          onHoverGroup={setActiveGroupId}
          onSelectPhrase={handleSelectPhrase}
          onClearSelection={handleClearSelection}
          onExplainGrammar={handleExplainGrammar}
          onToggleGrammarCollapse={() => setGrammarCollapsed((prev) => !prev)}
          onRetry={handleRetry}
        />
      ) : (
        <div class="tm-standalone-empty" role="status">
          {translate(locale, 'standaloneEmpty', translate(locale, 'contextMenuTranslate'))}
        </div>
      )}
    </div>
  );
}
