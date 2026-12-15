import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { loadSettings, saveSettings, subscribeSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';
import { EngineSection } from './components/EngineSection';
import { GrammarSection } from './components/GrammarSection';
import { LanguageSection } from './components/LanguageSection';
import { TtsSection } from './components/TtsSection';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Root TransMatrix extension popup component managing settings hydration,
 * immediate `chrome.storage.sync` persistence, and live sync across tabs.
 */
export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');

  const mountedRef = useRef(true);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);
  const inFlightSavesRef = useRef(0);
  const lastSavedSettingsRef = useRef<Settings | null>(null);

  useEffect(() => {
    mountedRef.current = true;

    void loadSettings()
      .then((loaded) => {
        if (mountedRef.current) {
          lastSavedSettingsRef.current = loaded;
          setSettings(loaded);
        }
      })
      .catch((err) => {
        if (mountedRef.current) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load settings.');
        }
      });

    const unsubscribe = subscribeSettings((updated) => {
      if (mountedRef.current && inFlightSavesRef.current === 0) {
        lastSavedSettingsRef.current = updated;
        setSettings(updated);
      }
    });

    return () => {
      mountedRef.current = false;
      unsubscribe();
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const persistPatch = useCallback((partial: Partial<Settings>) => {
    const seq = ++saveSeqRef.current;
    inFlightSavesRef.current += 1;
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    setSettings((prev) => (prev ? { ...prev, ...partial } : prev));
    setSaveStatus('saving');

    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          const saved = await saveSettings(partial);
          lastSavedSettingsRef.current = saved;
          if (!mountedRef.current || seq !== saveSeqRef.current) {
            return;
          }
          setSettings(saved);
          setSaveStatus('saved');
          if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current);
          }
          saveTimerRef.current = setTimeout(() => {
            if (mountedRef.current && seq === saveSeqRef.current) {
              setSaveStatus('idle');
            }
          }, 1600);
        } catch {
          if (!mountedRef.current || seq !== saveSeqRef.current) {
            return;
          }
          setSaveStatus('error');
          try {
            const persisted = await loadSettings();
            lastSavedSettingsRef.current = persisted;
            if (mountedRef.current && seq === saveSeqRef.current) {
              setSettings(persisted);
            }
          } catch {
            if (mountedRef.current && seq === saveSeqRef.current && lastSavedSettingsRef.current) {
              setSettings(lastSavedSettingsRef.current);
            }
          }
        } finally {
          inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
        }
      });
  }, []);

  return (
    <main class="popup-root">
      <header class="popup-header">
        <div class="brand">
          <img
            src="/icon/48.png"
            alt="TransMatrix"
            width={28}
            height={28}
            class="brand-icon"
          />
          <div class="brand-text">
            <h1 class="brand-title">TransMatrix</h1>
            <p class="brand-subtitle">On-device multi-language translation</p>
          </div>
        </div>

        <span
          class={`save-indicator${saveStatus !== 'idle' ? ` is-${saveStatus}` : ''}`}
          role="status"
          aria-live="polite"
        >
          {saveStatus === 'saving'
            ? 'Saving…'
            : saveStatus === 'saved'
              ? 'Saved'
              : saveStatus === 'error'
                ? 'Save failed'
                : ''}
        </span>
      </header>

      {loadError ? (
        <div class="card">
          <p class="inline-feedback is-error" role="alert">
            {loadError}
          </p>
        </div>
      ) : !settings ? (
        <div class="loading-state" role="status">
          Loading settings…
        </div>
      ) : (
        <div class="sections-stack">
          <LanguageSection
            sourceLanguage={settings.sourceLanguage}
            targetLanguages={settings.targetLanguages}
            onChangeSourceLanguage={(sourceLanguage) => persistPatch({ sourceLanguage })}
            onChangeTargetLanguages={(targetLanguages) => persistPatch({ targetLanguages })}
          />

          <EngineSection
            engineMode={settings.engineMode}
            localServerUrl={settings.localServerUrl}
            localModel={settings.localModel}
            onSelectEngineMode={(engineMode) => persistPatch({ engineMode })}
            onSaveServerUrl={(localServerUrl) => persistPatch({ localServerUrl })}
            onSelectModel={(localModel) => persistPatch({ localModel })}
          />

          <GrammarSection
            grammarEnabled={settings.grammarEnabled}
            grammarLanguage={settings.grammarLanguage}
            onToggleGrammar={(grammarEnabled) => persistPatch({ grammarEnabled })}
            onChangeGrammarLanguage={(grammarLanguage) => persistPatch({ grammarLanguage })}
          />

          <TtsSection
            ttsSpeed={settings.ttsSpeed}
            ttsVoice={settings.ttsVoice}
            onChangeSpeed={(ttsSpeed) => persistPatch({ ttsSpeed })}
            onChangeVoice={(ttsVoice) => persistPatch({ ttsVoice })}
          />
        </div>
      )}
    </main>
  );
}
