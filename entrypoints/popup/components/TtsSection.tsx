import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { type Locale, getLanguageDisplayName, translate } from '@/lib/i18n';
import type {
  RuntimeMessage,
  TtsModelActionResponse,
  TtsModelStatusResponse,
} from '@/lib/messaging/protocol';
import {
  SUPERTONIC_APPROX_SIZE_MB,
  SUPERTONIC_LANGUAGES,
  SUPERTONIC_VOICES,
  TTS_SPEED_OPTIONS,
  type SupertonicVoiceId,
  type TtsModelDownloadProgress,
  isSupertonicVoice,
  loadTtsModelInstalled,
  subscribeTtsModelInstalled,
} from '@/lib/tts';

export interface TtsSectionProps {
  locale: Locale;
  ttsSpeed: number;
  ttsVoice: SupertonicVoiceId;
  onChangeSpeed: (speed: number) => void;
  onChangeVoice: (voice: SupertonicVoiceId) => void;
}

function formatVoiceLabel(locale: Locale, voiceId: SupertonicVoiceId, fallback: string): string {
  const match = voiceId.match(/^([FM])(\d+)$/);
  if (!match?.[1] || !match[2]) return fallback;
  return translate(locale, match[1] === 'F' ? 'ttsVoiceFemale' : 'ttsVoiceMale', match[2], voiceId);
}

function formatSpeedLabel(locale: Locale, value: number, fallback: string): string {
  if (value === 1.0) {
    return translate(locale, 'ttsSpeedNormal', '1.0×');
  }
  return fallback;
}

function formatStageLabel(locale: Locale, currentFile?: string): string {
  if (!currentFile) return translate(locale, 'ttsDownloading');
  if (currentFile === 'Starting download') return translate(locale, 'ttsStageStarting');
  if (currentFile === 'Config & voice presets') return translate(locale, 'ttsStageConfig');
  if (currentFile === 'Tokenizer') return translate(locale, 'ttsStageTokenizer');
  if (currentFile === 'Finalizing local storage') return translate(locale, 'ttsStageFinalizing');
  const voicesMatch = currentFile.match(/^Voice presets \((\d+)\/(\d+)\)$/);
  if (voicesMatch?.[1] && voicesMatch[2]) {
    return translate(locale, 'ttsStageVoices', voicesMatch[1], voicesMatch[2]);
  }
  const savingMatch = currentFile.match(/^Saving (.+)$/);
  if (savingMatch?.[1]) {
    return translate(locale, 'ttsStageSaving', savingMatch[1]);
  }
  return currentFile;
}

/**
 * Renders the Supertonic 3 audio settings and unified multilingual model manager.
 * Audio controls appear on supported languages only when the Supertonic 3 model is installed.
 */
export function TtsSection({
  locale,
  ttsSpeed,
  ttsVoice,
  onChangeSpeed,
  onChangeVoice,
}: TtsSectionProps) {
  const supportedLanguageNames = SUPERTONIC_LANGUAGES.map((l) =>
    getLanguageDisplayName(l.code, locale),
  ).join(locale === 'zh_CN' || locale === 'ja' ? '、' : ', ');
  const [installed, setInstalled] = useState(false);
  const [download, setDownload] = useState<TtsModelDownloadProgress | null>(null);
  const [removing, setRemoving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    const hydrate = async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          const resp = (await chrome.runtime.sendMessage({
            type: 'TTS_MODEL_STATUS',
          } satisfies RuntimeMessage)) as TtsModelStatusResponse | undefined;
          if (mountedRef.current && resp?.ok) {
            setInstalled(resp.installed);
            setDownload(resp.download ?? null);
            return;
          }
        }
      } catch {
        // Fallback to local storage read below.
      }
      const localInstalled = await loadTtsModelInstalled().catch(() => false);
      if (mountedRef.current) {
        setInstalled(localInstalled);
      }
    };

    void hydrate();

    const unsubscribeStorage = subscribeTtsModelInstalled((next) => {
      if (mountedRef.current) {
        setInstalled(next);
      }
    });

    const handleRuntimeMessage = (raw: unknown): void => {
      if (!mountedRef.current || !raw || typeof raw !== 'object') return;
      const msg = raw as Partial<RuntimeMessage>;
      if (msg.type !== 'TTS_MODEL_PROGRESS' || !msg.progress) return;

      const prog = msg.progress;
      if (msg.installed !== undefined) {
        setInstalled(msg.installed);
      }

      if (prog.phase === 'installed') {
        setDownload(null);
        setInstalled(true);
        setErrorMessage(null);
      } else if (prog.phase === 'cancelled') {
        setDownload(null);
      } else if (prog.phase === 'error') {
        setDownload(null);
        setErrorMessage(prog.error ?? translate(locale, 'ttsInstallFailed'));
      } else {
        setDownload(prog);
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

  const handleVoiceChange = (event: Event) => {
    const value = (event.currentTarget as HTMLSelectElement).value;
    if (isSupertonicVoice(value)) {
      onChangeVoice(value);
    }
  };

  const handleInstall = useCallback(async () => {
    setErrorMessage(null);
    setDownload({ phase: 'downloading', loaded: 0, total: 0, ratio: 0 });

    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TTS_MODEL_INSTALL',
      } satisfies RuntimeMessage)) as TtsModelActionResponse | undefined;
      if (mountedRef.current && (!resp || !resp.ok)) {
        setDownload(null);
        setErrorMessage(
          resp && !resp.ok
            ? resp.error
            : translate(locale, 'ttsWorkerNoResponse'),
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setDownload(null);
        setErrorMessage(err instanceof Error ? err.message : translate(locale, 'ttsStartFailed'));
      }
    }
  }, [locale]);

  const handleCancel = useCallback(async () => {
    setDownload(null);
    try {
      await chrome.runtime.sendMessage({
        type: 'TTS_MODEL_CANCEL',
      } satisfies RuntimeMessage);
    } catch {
      // Ignore cancel errors.
    }
  }, []);

  const handleRemove = useCallback(async () => {
    setErrorMessage(null);
    setRemoving(true);
    try {
      const resp = (await chrome.runtime.sendMessage({
        type: 'TTS_MODEL_REMOVE',
      } satisfies RuntimeMessage)) as TtsModelActionResponse | undefined;
      if (!mountedRef.current) return;
      if (resp?.ok) {
        setInstalled(resp.installed ?? false);
      } else if (resp && !resp.ok) {
        setErrorMessage(resp.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMessage(err instanceof Error ? err.message : translate(locale, 'ttsRemoveFailed'));
      }
    } finally {
      if (mountedRef.current) {
        setRemoving(false);
      }
    }
  }, [locale]);

  const pct = download
    ? Math.max(0, Math.min(100, Math.round(download.ratio * 100)))
    : 0;
  const loadedMb = download && download.loaded > 0 ? (download.loaded / (1024 * 1024)).toFixed(1) : null;
  const totalMb =
    download && download.total > 0
      ? Math.round(download.total / (1024 * 1024))
      : SUPERTONIC_APPROX_SIZE_MB;
  const isIndeterminate = Boolean(download && download.phase === 'downloading' && download.loaded === 0);
  const progressFillWidth = download
    ? download.phase === 'saving'
      ? '99%'
      : download.loaded > 0
        ? `${Math.max(2, download.ratio * 100).toFixed(1)}%`
        : '0%'
    : '0%';

  return (
    <section class="settings-section" aria-labelledby="tts-heading">
      <div class="section-header">
        <h2 id="tts-heading" class="section-title">
          {translate(locale, 'readAloudHeading')}
        </h2>
        <span class={`section-status-pill${installed ? ' is-installed' : ''}`}>
          <span class="status-dot" aria-hidden="true" />
          {installed ? translate(locale, 'ttsModelReady') : translate(locale, 'ttsNotInstalled')}
        </span>
      </div>

      {errorMessage && (
        <p class="inline-feedback is-error" role="alert">
          {errorMessage}
        </p>
      )}

      <div class="tm-card">
        <div class="field-row-2">
          <div class="field-group">
            <label class="field-label" htmlFor="tts-voice">
              {translate(locale, 'ttsVoice')}
            </label>
            <div class="select-wrap">
              <select
                id="tts-voice"
                class="select-input"
                value={ttsVoice}
                onChange={handleVoiceChange}
              >
                {SUPERTONIC_VOICES.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {formatVoiceLabel(locale, voice.id, voice.label)}
                  </option>
                ))}
              </select>
              <svg class="select-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M4.5 6.25L8 9.75l3.5-3.5"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" htmlFor="tts-speed">
              {translate(locale, 'ttsReadingSpeed')}
            </label>
            <div class="select-wrap">
              <select
                id="tts-speed"
                class="select-input"
                value={String(ttsSpeed)}
                onChange={handleSpeedChange}
              >
                {TTS_SPEED_OPTIONS.map((opt) => (
                  <option key={opt.value} value={String(opt.value)}>
                    {formatSpeedLabel(locale, opt.value, opt.label)}
                  </option>
                ))}
              </select>
              <svg class="select-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M4.5 6.25L8 9.75l3.5-3.5"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </div>
          </div>
        </div>
      </div>

      <div class="tm-card">
        <div class="field-group">
          <div class="field-header">
            <span class="field-label">{translate(locale, 'ttsVoiceModel')}</span>
            <span class="tts-pkg-size">~{SUPERTONIC_APPROX_SIZE_MB} MB</span>
          </div>

          <div class="tts-pkg-row">
            <div class="tts-pkg-info">
              <div class="tts-pkg-title-row">
                <span class="tts-pkg-name">Supertonic 3 Multilingual</span>
              </div>
              <p class="field-hint">
                {translate(locale, 'ttsPackageHint', supportedLanguageNames)}
              </p>

              {download && (
                <>
                  <div class="tts-pkg-progress-wrap">
                    <div
                      class="tts-pkg-progress-track"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                      aria-label={translate(locale, 'ttsDownloadAria')}
                    >
                      <div
                        class={`tts-pkg-progress-fill${isIndeterminate ? ' is-indeterminate' : ''}`}
                        style={isIndeterminate ? undefined : { width: progressFillWidth }}
                      />
                    </div>
                    <span class="tts-pkg-progress-label">
                      {download.phase === 'saving'
                        ? translate(locale, 'saveSaving')
                        : download.loaded === 0
                          ? translate(locale, 'ttsStarting')
                          : `${pct}%`}
                    </span>
                  </div>
                  {(download.currentFile || loadedMb) && (
                    <span class="tts-pkg-progress-detail">
                      {formatStageLabel(locale, download.currentFile)}
                      {loadedMb && download.phase === 'downloading'
                        ? ` · ${loadedMb} / ${totalMb} MB`
                        : ''}
                    </span>
                  )}
                </>
              )}
            </div>

            <div class="tts-pkg-actions">
              {download ? (
                <button
                  type="button"
                  class="secondary-btn is-compact"
                  onClick={() => void handleCancel()}
                  aria-label={translate(locale, 'ttsCancelAria')}
                >
                  {translate(locale, 'cancel')}
                </button>
              ) : installed ? (
                <button
                  type="button"
                  class="secondary-btn is-compact tts-pkg-remove"
                  disabled={removing}
                  onClick={() => void handleRemove()}
                  aria-label={translate(locale, 'ttsRemoveAria')}
                >
                  {removing ? translate(locale, 'removing') : translate(locale, 'remove')}
                </button>
              ) : (
                <button
                  type="button"
                  class="primary-btn is-compact"
                  onClick={() => void handleInstall()}
                  aria-label={translate(locale, 'ttsInstallAria')}
                >
                  {translate(locale, 'install')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
