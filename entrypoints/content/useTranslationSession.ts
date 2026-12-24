import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DEFAULT_SETTINGS } from '@/lib/constants';
import { setActiveUiLanguage } from '@/lib/i18n';
import { TranslationOrchestrator, createTranslationOrchestrator } from '@/lib/pipeline';
import { loadSettings, saveSettings, subscribeSettings } from '@/lib/settings';
import { TtsClient, type TtsState, isInstalledAudioLanguage, loadTtsModelInstalled, subscribeTtsModelInstalled } from '@/lib/tts';
import type { EngineMode, LanguageCode, SelectedPhraseInput, Settings, TranslationSessionState } from '@/lib/types';

export function getIconUrl(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) return chrome.runtime.getURL('icon/48.png');
  } catch { /* fallback */ }
  return '/icon/48.png';
}

export function useTranslationSession(providedOrchestrator?: TranslationOrchestrator, providedTtsClient?: TtsClient) {
  const orchestrator = useMemo(() => providedOrchestrator ?? createTranslationOrchestrator(), [providedOrchestrator]);
  const ttsClient = useMemo(() => providedTtsClient ?? new TtsClient(), [providedTtsClient]);
  const iconUrl = useMemo(() => getIconUrl(), []);

  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [sessionState, setSessionState] = useState<TranslationSessionState | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<number | null>(null);
  const [copiedRow, setCopiedRow] = useState<string | null>(null);
  const [grammarCollapsed, setGrammarCollapsed] = useState(false);
  const [ttsState, setTtsState] = useState<TtsState>(() => ttsClient.getState());
  const [ttsModelInstalled, setTtsModelInstalled] = useState(false);

  const mountedRef = useRef(true);
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const settingsReadyRef = useRef(false);
  const loadPromiseRef = useRef<Promise<Settings> | null>(null);
  const ttsModelInstalledRef = useRef(false);
  ttsModelInstalledRef.current = ttsModelInstalled;
  const currentQueryTextRef = useRef('');
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { setActiveUiLanguage(settings.uiLanguage); }, [settings.uiLanguage]);

  useEffect(() => {
    mountedRef.current = true;
    const applySettings = (next: Settings) => {
      if (!mountedRef.current) return;
      settingsRef.current = next;
      settingsReadyRef.current = true;
      setSettings(next);
    };
    loadPromiseRef.current = (async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const loaded = await loadSettings();
          applySettings(loaded);
          return loaded;
        }
      } catch { /* fallback */ }
      settingsReadyRef.current = true;
      return settingsRef.current;
    })();

    const applyInstalled = (v: boolean) => {
      if (mountedRef.current) { ttsModelInstalledRef.current = v; setTtsModelInstalled(v); }
    };
    void loadTtsModelInstalled().then(applyInstalled).catch(() => undefined);
    const unsubInstalled = subscribeTtsModelInstalled(applyInstalled);

    let unsubSettings: (() => void) | undefined;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) unsubSettings = subscribeSettings(applySettings);
    } catch { /* ignore */ }

    return () => {
      mountedRef.current = false;
      unsubSettings?.();
      unsubInstalled();
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (typeof orchestrator.dispose === 'function') orchestrator.dispose();
      else orchestrator.cancel();
      ttsClient.dispose();
    };
  }, [orchestrator, ttsClient]);

  useEffect(() => {
    setTtsState(ttsClient.getState());
    return ttsClient.subscribe((next) => { if (mountedRef.current) setTtsState(next); });
  }, [ttsClient]);

  const clearUiState = useCallback(() => {
    setSessionState(null);
    setActiveGroupId(null);
    setCopiedRow(null);
    setGrammarCollapsed(false);
  }, []);

  const resetSession = useCallback(() => {
    requestSeqRef.current += 1;
    orchestrator.cancel();
    ttsClient.stop();
    clearUiState();
  }, [clearUiState, orchestrator, ttsClient]);

  const startTranslation = useCallback(
    async (rawText: string, options?: { reset?: boolean; overrideSettings?: Settings }) => {
      const seq = ++requestSeqRef.current;
      currentQueryTextRef.current = rawText;
      if (options?.reset) { ttsClient.stop(); clearUiState(); }
      const activeSettings =
        options?.overrideSettings ??
        (settingsReadyRef.current ? settingsRef.current : (await loadPromiseRef.current) ?? settingsRef.current);
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      try {
        await orchestrator.translate(rawText, activeSettings, (next) => {
          if (mountedRef.current && seq === requestSeqRef.current) setSessionState(next);
        });
      } catch { /* reported through state */ }
    },
    [clearUiState, orchestrator, ttsClient],
  );

  const handleSpeakRow = useCallback((targetKey: string, text: string, language: LanguageCode) => {
    if (!isInstalledAudioLanguage(language, ttsModelInstalledRef.current)) return;
    ttsClient.speak({ targetKey, text, language, speed: settingsRef.current.ttsSpeed, voice: settingsRef.current.ttsVoice });
  }, [ttsClient]);

  const handleSwitchEngine = useCallback(() => {
    const nextEngine: EngineMode = (sessionState?.activeEngine ?? settingsRef.current.engineMode) === 'chrome' ? 'local' : 'chrome';
    const nextSettings: Settings = { ...settingsRef.current, engineMode: nextEngine };
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    try { if (typeof chrome !== 'undefined' && chrome.storage?.local) void saveSettings({ engineMode: nextEngine }).catch(() => undefined); } catch { /* ignore */ }
    if (currentQueryTextRef.current.trim()) void startTranslation(currentQueryTextRef.current, { overrideSettings: nextSettings });
  }, [sessionState?.activeEngine, startTranslation]);

  const handleCopyRow = useCallback((targetLanguage: LanguageCode, text: string) => {
    if (!text) return;
    try { void Promise.resolve(navigator.clipboard?.writeText?.(text)).catch(() => undefined); } catch { /* ignore */ }
    setCopiedRow(targetLanguage);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => { if (mountedRef.current) setCopiedRow(null); }, 1600);
  }, []);

  const updateState = useCallback((next: TranslationSessionState) => { if (mountedRef.current) setSessionState(next); }, []);

  const handleExplainGrammar = useCallback(() => {
    setGrammarCollapsed(false);
    void orchestrator.explainGrammar(settingsRef.current, updateState).catch(() => undefined);
  }, [orchestrator, updateState]);

  const handleRetry = useCallback(() => {
    if (currentQueryTextRef.current.trim()) void startTranslation(currentQueryTextRef.current, { overrideSettings: settingsRef.current });
  }, [startTranslation]);

  const handleToggleGrammarCollapse = useCallback(() => setGrammarCollapsed((prev) => !prev), []);

  const handleSelectPhrase = useCallback((selection: SelectedPhraseInput) => {
    if (typeof orchestrator.matchPhrase !== 'function') return;
    setActiveGroupId(1);
    void orchestrator.matchPhrase(selection, updateState).catch(() => undefined);
  }, [orchestrator, updateState]);

  const handleClearSelection = useCallback(() => {
    setActiveGroupId(null);
    orchestrator.clearPhraseMatch?.(updateState);
  }, [orchestrator, updateState]);

  return {
    orchestrator, ttsClient, iconUrl, settings, settingsRef, ttsState, ttsModelInstalled, mountedRef,
    resetSession, startTranslation, handleSpeakRow,
    windowProps: {
      iconUrl, settings, sessionState, activeGroupId, copiedRow, grammarCollapsed, ttsState, ttsModelInstalled,
      onSwitchEngine: handleSwitchEngine, onCopyRow: handleCopyRow, onSpeakRow: handleSpeakRow,
      onHoverGroup: setActiveGroupId, onSelectPhrase: handleSelectPhrase, onClearSelection: handleClearSelection,
      onExplainGrammar: handleExplainGrammar, onToggleGrammarCollapse: handleToggleGrammarCollapse, onRetry: handleRetry,
    },
  };
}
