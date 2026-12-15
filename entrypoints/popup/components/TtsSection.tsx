import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type {
  RuntimeMessage,
  TtsPkgActionResponse,
  TtsPkgListResponse,
} from '@/lib/messaging/protocol';
import {
  MELO_LANGUAGES,
  TTS_SPEED_OPTIONS,
  type MeloDownloadProgress,
  type MeloLanguageCode,
  loadInstalledTtsLanguages,
  subscribeInstalledTtsLanguages,
} from '@/lib/tts';

export interface TtsSectionProps {
  ttsSpeed: number;
  onChangeSpeed: (speed: number) => void;
}

/**
 * Renders the MeloTTS audio settings and manual language package manager.
 * Only languages with an installed package expose audio controls.
 */
export function TtsSection({ ttsSpeed, onChangeSpeed }: TtsSectionProps) {
  const [installed, setInstalled] = useState<MeloLanguageCode[]>([]);
  const [downloads, setDownloads] = useState<Partial<Record<MeloLanguageCode, MeloDownloadProgress>>>(
    {},
  );
  const [removing, setRemoving] = useState<Partial<Record<MeloLanguageCode, boolean>>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    const hydrate = async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          const resp = (await chrome.runtime.sendMessage({
            type: 'TTS_PKG_LIST',
          } satisfies RuntimeMessage)) as TtsPkgListResponse | undefined;
          if (mountedRef.current && resp?.ok) {
            setInstalled(resp.installed);
            setDownloads(resp.downloads ?? {});
            return;
          }
        }
      } catch {
        // Fallback to local storage read below.
      }
      const localInstalled = await loadInstalledTtsLanguages().catch(() => []);
      if (mountedRef.current) {
        setInstalled(localInstalled);
      }
    };

    void hydrate();

    const unsubscribeStorage = subscribeInstalledTtsLanguages((next) => {
      if (mountedRef.current) {
        setInstalled(next);
      }
    });

    const handleRuntimeMessage = (raw: unknown): void => {
      if (!mountedRef.current || !raw || typeof raw !== 'object') return;
      const msg = raw as Partial<RuntimeMessage>;
      if (msg.type !== 'TTS_PKG_PROGRESS' || !msg.progress) return;

      const prog = msg.progress;
      if (msg.installed) {
        setInstalled(msg.installed);
      }

      if (prog.phase === 'installed') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[prog.code];
          return next;
        });
        setErrorMessage(null);
      } else if (prog.phase === 'cancelled') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[prog.code];
          return next;
        });
      } else if (prog.phase === 'error') {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[prog.code];
          return next;
        });
        setErrorMessage(prog.error ?? `Failed to install ${prog.code.toUpperCase()} package.`);
      } else {
        setDownloads((prev) => ({ ...prev, [prog.code]: prog }));
      }
    };

    try {
      chrome.runtime?.onMessage?.addListener(handleRuntimeMessage);
    } catch {
      // Ignore outside extension context or if invalidated.
    }

    return () => {
      mountedRef.current = false;
      unsubscribeStorage();
      try {
        chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage);
      } catch {
        // Ignore Extension context invalidated errors during teardown/reload.
      }
    };
  }, []);

  const handleSpeedChange = (event: Event) => {
    const value = Number((event.currentTarget as HTMLSelectElement).value);
    if (Number.isFinite(value)) {
      onChangeSpeed(value);
    }
  };

  const handleInstall = useCallback(async (language: MeloLanguageCode) => {
    setErrorMessage(null);
    setDownloads((prev) => ({
      ...prev,
      [language]: { code: language, phase: 'downloading', loaded: 0, total: 0, ratio: 0 },
    }));

    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TTS_PKG_INSTALL',
        language,
      } satisfies RuntimeMessage)) as TtsPkgActionResponse | undefined;
      if (mountedRef.current && resp && !resp.ok) {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[language];
          return next;
        });
        setErrorMessage(resp.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setDownloads((prev) => {
          const next = { ...prev };
          delete next[language];
          return next;
        });
        setErrorMessage(err instanceof Error ? err.message : 'Failed to start package download.');
      }
    }
  }, []);

  const handleCancel = useCallback(async (language: MeloLanguageCode) => {
    setDownloads((prev) => {
      const next = { ...prev };
      delete next[language];
      return next;
    });
    try {
      await chrome.runtime.sendMessage({
        type: 'TTS_PKG_CANCEL',
        language,
      } satisfies RuntimeMessage);
    } catch {
      // Ignore cancel errors.
    }
  }, []);

  const handleRemove = useCallback(async (language: MeloLanguageCode) => {
    setErrorMessage(null);
    setRemoving((prev) => ({ ...prev, [language]: true }));
    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TTS_PKG_REMOVE',
        language,
      } satisfies RuntimeMessage)) as TtsPkgActionResponse | undefined;
      if (!mountedRef.current) return;
      if (resp?.ok) {
        if (resp.installed) {
          setInstalled(resp.installed);
        } else {
          setInstalled((prev) => prev.filter((c) => c !== language));
        }
      } else if (resp && !resp.ok) {
        setErrorMessage(resp.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to remove language package.');
      }
    } finally {
      if (mountedRef.current) {
        setRemoving((prev) => {
          const next = { ...prev };
          delete next[language];
          return next;
        });
      }
    }
  }, []);

  return (
    <section class="card" aria-labelledby="tts-heading">
      <div class="section-header">
        <h2 id="tts-heading" class="section-title">
          Read aloud (MeloTTS)
        </h2>
        <span class="section-meta">{installed.length} installed</span>
      </div>

      <p class="field-hint">
        Install language packages to enable audio playback. Only languages with an installed
        package show audio controls.
      </p>

      {errorMessage && (
        <p class="inline-feedback is-error" role="alert">
          {errorMessage}
        </p>
      )}

      <div class="field-group is-spaced">
        <label class="field-label" htmlFor="tts-speed">
          Reading speed
        </label>
        <select
          id="tts-speed"
          class="select-input"
          value={String(ttsSpeed)}
          onChange={handleSpeedChange}
        >
          {TTS_SPEED_OPTIONS.map((opt) => (
            <option key={opt.value} value={String(opt.value)}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <div class="field-group is-spaced">
        <span class="field-label">Language packages</span>
        <ul class="tts-pkg-list" aria-label="MeloTTS language packages">
          {MELO_LANGUAGES.map((pkg) => {
            const isInstalled = installed.includes(pkg.code);
            const activeDownload = downloads[pkg.code];
            const isRemoving = Boolean(removing[pkg.code]);
            const pct = activeDownload
              ? Math.max(0, Math.min(100, Math.round(activeDownload.ratio * 100)))
              : 0;

            return (
              <li key={pkg.code} class="tts-pkg-row">
                <div class="tts-pkg-info">
                  <div class="tts-pkg-title-row">
                    <span class="tts-pkg-name">{pkg.name}</span>
                    <span class="tts-pkg-size">~{pkg.approxSizeMb} MB</span>
                    {isInstalled && !activeDownload && (
                      <span class="tts-pkg-badge">Installed</span>
                    )}
                  </div>

                  {activeDownload && (
                    <div class="tts-pkg-progress-wrap">
                      <div
                        class="tts-pkg-progress-track"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct}
                        aria-label={`Downloading ${pkg.name} package`}
                      >
                        <div class="tts-pkg-progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span class="tts-pkg-progress-label">
                        {activeDownload.phase === 'saving'
                          ? 'Saving…'
                          : pct === 0
                            ? 'Starting…'
                            : `${pct}%`}
                      </span>
                    </div>
                  )}
                </div>

                <div class="tts-pkg-actions">
                  {activeDownload ? (
                    <button
                      type="button"
                      class="secondary-btn is-compact"
                      onClick={() => void handleCancel(pkg.code)}
                      aria-label={`Cancel ${pkg.name} download`}
                    >
                      Cancel
                    </button>
                  ) : isInstalled ? (
                    <button
                      type="button"
                      class="secondary-btn is-compact tts-pkg-remove"
                      disabled={isRemoving}
                      onClick={() => void handleRemove(pkg.code)}
                      aria-label={`Remove ${pkg.name} package`}
                    >
                      {isRemoving ? 'Removing…' : 'Remove'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      class="secondary-btn is-compact"
                      onClick={() => void handleInstall(pkg.code)}
                      aria-label={`Install ${pkg.name} package`}
                    >
                      Install
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
