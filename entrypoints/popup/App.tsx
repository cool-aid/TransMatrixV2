import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { loadSettings, saveSettings, subscribeSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';
import { EngineSection } from './components/EngineSection';
import { GrammarSection } from './components/GrammarSection';
import { LanguageSection } from './components/LanguageSection';
import { TtsSection } from './components/TtsSection';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
type PopupTab = 'translation' | 'engine' | 'audio';

const POPUP_TABS: ReadonlyArray<{ id: PopupTab; label: string }> = [
  { id: 'translation', label: 'Translation' },
  { id: 'engine', label: 'Engine' },
  { id: 'audio', label: 'Audio' },
];

function TabIcon({ id }: { id: PopupTab }) {
  if (id === 'translation') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.5 4.25h6.5M5.75 2.5v1.75M4.25 4.25c0 2.6 1.55 4.7 3.75 5.75M7.25 4.25c-.45 2.15-1.75 4.15-3.75 5.25"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M9.25 13.5l2.25-5.75 2.25 5.75M10 11.75h3"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    );
  }
  if (id === 'engine') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect
          x="4"
          y="4"
          width="8"
          height="8"
          rx="1.5"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <path
          d="M6.25 2v2M9.75 2v2M6.25 12v2M9.75 12v2M2 6.25h2M2 9.75h2M12 6.25h2M12 9.75h2"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.25 6.25H5.5L8.75 3.5v9L5.5 9.75H3.25a.75.75 0 0 1-.75-.75V7a.75.75 0 0 1 .75-.75Z"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linejoin="round"
      />
      <path
        d="M11 5.75a3.25 3.25 0 0 1 0 4.5M12.75 4a5.75 5.75 0 0 1 0 8"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
      />
    </svg>
  );
}

/**
 * Root TransMatrix extension popup component managing settings hydration,
 * immediate `chrome.storage.local` persistence, and live sync across tabs.
 */
export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [activeTab, setActiveTab] = useState<PopupTab>('translation');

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

  const handleTabKeyDown = useCallback((event: KeyboardEvent, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % POPUP_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + POPUP_TABS.length) % POPUP_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = POPUP_TABS.length - 1;
    }

    if (nextIndex !== null) {
      const nextTab = POPUP_TABS[nextIndex];
      if (!nextTab) return;
      event.preventDefault();
      setActiveTab(nextTab.id);
      document.getElementById(`tab-${nextTab.id}`)?.focus();
    }
  }, []);

  return (
    <main class="popup-root">
      <div class="popup-chrome">
        <header class="popup-header">
          <div class="brand">
            <span class="brand-mark">
              <img
                src="/icon/48.png"
                alt="TransMatrix"
                width={22}
                height={22}
                class="brand-icon"
              />
            </span>
            <div class="brand-copy">
              <h1 class="brand-title">TransMatrix</h1>
            </div>
          </div>

          <div class="header-meta">
            {saveStatus === 'idle' && settings && (
              <span class="route-pill" aria-hidden="true">
                {settings.sourceLanguage === 'auto'
                  ? 'AUTO'
                  : settings.sourceLanguage.toUpperCase()}
                {' → '}
                {settings.targetLanguages.map((code) => code.toUpperCase()).join(' · ')}
              </span>
            )}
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
          </div>
        </header>

        <nav class="tab-bar" role="tablist" aria-label="Settings sections">
          {POPUP_TABS.map((tab, index) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                class={`tab-btn${selected ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
              >
                <TabIcon id={tab.id} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {loadError ? (
        <div class="popup-state">
          <p class="inline-feedback is-error" role="alert">
            {loadError}
          </p>
        </div>
      ) : !settings ? (
        <div class="loading-state" role="status">
          Loading settings…
        </div>
      ) : (
        <div class="tab-content">
          {activeTab === 'translation' && (
            <div
              id="panel-translation"
              role="tabpanel"
              aria-labelledby="tab-translation"
              class="tab-panel"
            >
              <LanguageSection
                sourceLanguage={settings.sourceLanguage}
                targetLanguages={settings.targetLanguages}
                onChangeSourceLanguage={(sourceLanguage) => persistPatch({ sourceLanguage })}
                onChangeTargetLanguages={(targetLanguages) => persistPatch({ targetLanguages })}
              />

              <GrammarSection
                grammarEnabled={settings.grammarEnabled}
                grammarLanguage={settings.grammarLanguage}
                onToggleGrammar={(grammarEnabled) => persistPatch({ grammarEnabled })}
                onChangeGrammarLanguage={(grammarLanguage) => persistPatch({ grammarLanguage })}
              />
            </div>
          )}

          {activeTab === 'engine' && (
            <div
              id="panel-engine"
              role="tabpanel"
              aria-labelledby="tab-engine"
              class="tab-panel"
            >
              <EngineSection
                engineMode={settings.engineMode}
                localServerUrl={settings.localServerUrl}
                localModel={settings.localModel}
                onSelectEngineMode={(engineMode) => persistPatch({ engineMode })}
                onSaveServerUrl={(localServerUrl) => persistPatch({ localServerUrl })}
                onSelectModel={(localModel) => persistPatch({ localModel })}
              />
            </div>
          )}

          {activeTab === 'audio' && (
            <div
              id="panel-audio"
              role="tabpanel"
              aria-labelledby="tab-audio"
              class="tab-panel"
            >
              <TtsSection
                ttsSpeed={settings.ttsSpeed}
                ttsVoice={settings.ttsVoice}
                onChangeSpeed={(ttsSpeed) => persistPatch({ ttsSpeed })}
                onChangeVoice={(ttsVoice) => persistPatch({ ttsVoice })}
              />
            </div>
          )}
        </div>
      )}
    </main>
  );
}
