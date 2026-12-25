import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { type Locale, type MessageKey, getLanguageDisplayName, translate } from '@/lib/i18n';
import type { RuntimeMessage, TtsModelActionResponse, TtsModelStatusResponse } from '@/lib/messaging/protocol';
import {
  SUPERTONIC_APPROX_SIZE_MB, SUPERTONIC_LANGUAGES, SUPERTONIC_VOICES, TTS_SPEED_OPTIONS,
  type SupertonicVoiceId, type TtsModelDownloadProgress, isSupertonicVoice, loadTtsModelInstalled, subscribeTtsModelInstalled,
} from '@/lib/tts';
import { SelectField } from './ui';

export interface TtsSectionProps {
  locale: Locale;
  ttsSpeed: number;
  ttsVoice: SupertonicVoiceId;
  onChangeSpeed: (speed: number) => void;
  onChangeVoice: (voice: SupertonicVoiceId) => void;
}

const STAGE_KEYS: Record<string, MessageKey> = {
  'Starting download': 'ttsStageStarting',
  'Config & voice presets': 'ttsStageConfig',
  Tokenizer: 'ttsStageTokenizer',
  'Finalizing local storage': 'ttsStageFinalizing',
};

function formatVoiceLabel(locale: Locale, voiceId: SupertonicVoiceId, fallback: string): string {
  const m = voiceId.match(/^([FM])(\d+)$/);
  return m?.[1] && m[2] ? translate(locale, m[1] === 'F' ? 'ttsVoiceFemale' : 'ttsVoiceMale', m[2], voiceId) : fallback;
}

function formatStageLabel(locale: Locale, currentFile?: string): string {
  if (!currentFile) return translate(locale, 'ttsDownloading');
  if (STAGE_KEYS[currentFile]) return translate(locale, STAGE_KEYS[currentFile]);
  const voices = currentFile.match(/^Voice presets \((\d+)\/(\d+)\)$/);
  if (voices?.[1] && voices[2]) return translate(locale, 'ttsStageVoices', voices[1], voices[2]);
  const saving = currentFile.match(/^Saving (.+)$/);
  return saving?.[1] ? translate(locale, 'ttsStageSaving', saving[1]) : currentFile;
}

export function TtsSection({ locale, ttsSpeed, ttsVoice, onChangeSpeed, onChangeVoice }: TtsSectionProps) {
  const supportedLanguageNames = SUPERTONIC_LANGUAGES.map((l) => getLanguageDisplayName(l.code, locale)).join(locale === 'zh_CN' || locale === 'zh_TW' || locale === 'ja' ? '、' : ', ');
  const [installed, setInstalled] = useState(false);
  const [download, setDownload] = useState<TtsModelDownloadProgress | null>(null);
  const [removing, setRemoving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    void (async () => {
      try {
        const resp = (await chrome.runtime?.sendMessage?.({ type: 'TTS_MODEL_STATUS' } satisfies RuntimeMessage)) as TtsModelStatusResponse | undefined;
        if (mountedRef.current && resp?.ok) { setInstalled(resp.installed); setDownload(resp.download ?? null); return; }
      } catch {}
      const localInstalled = await loadTtsModelInstalled().catch(() => false);
      if (mountedRef.current) setInstalled(localInstalled);
    })();

    const unsubscribeStorage = subscribeTtsModelInstalled((next) => { if (mountedRef.current) setInstalled(next); });
    const handleRuntimeMessage = (raw: unknown): void => {
      if (!mountedRef.current || !raw || typeof raw !== 'object') return;
      const msg = raw as Partial<RuntimeMessage>;
      if (msg.type !== 'TTS_MODEL_PROGRESS' || !msg.progress) return;
      const prog = msg.progress;
      if (msg.installed !== undefined) setInstalled(msg.installed);
      if (prog.phase === 'installed') { setDownload(null); setInstalled(true); setErrorMessage(null); }
      else if (prog.phase === 'cancelled') setDownload(null);
      else if (prog.phase === 'error') { setDownload(null); setErrorMessage(prog.error ?? translate(locale, 'ttsInstallFailed')); }
      else setDownload(prog);
    };
    try { chrome.runtime?.onMessage?.addListener(handleRuntimeMessage); } catch {}
    return () => {
      mountedRef.current = false;
      unsubscribeStorage();
      try { chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage); } catch {}
    };
  }, []);

  const sendAction = useCallback(async (type: 'TTS_MODEL_INSTALL' | 'TTS_MODEL_CANCEL' | 'TTS_MODEL_REMOVE') => {
    if (type === 'TTS_MODEL_CANCEL') {
      setDownload(null);
      await chrome.runtime.sendMessage({ type } satisfies RuntimeMessage).catch(() => undefined);
      return;
    }
    setErrorMessage(null);
    if (type === 'TTS_MODEL_INSTALL') setDownload({ phase: 'downloading', loaded: 0, total: 0, ratio: 0 });
    else setRemoving(true);
    try {
      const resp = (await chrome.runtime.sendMessage({ type } satisfies RuntimeMessage)) as TtsModelActionResponse | undefined;
      if (!mountedRef.current) return;
      if (type === 'TTS_MODEL_INSTALL') {
        if (!resp || !resp.ok) { setDownload(null); setErrorMessage(resp && !resp.ok ? resp.error : translate(locale, 'ttsWorkerNoResponse')); }
      } else if (resp?.ok) setInstalled(resp.installed ?? false);
      else if (resp && !resp.ok) setErrorMessage(resp.error);
    } catch (err) {
      if (!mountedRef.current) return;
      if (type === 'TTS_MODEL_INSTALL') setDownload(null);
      setErrorMessage(err instanceof Error ? err.message : translate(locale, type === 'TTS_MODEL_INSTALL' ? 'ttsStartFailed' : 'ttsRemoveFailed'));
    } finally {
      if (type === 'TTS_MODEL_REMOVE' && mountedRef.current) setRemoving(false);
    }
  }, [locale]);

  const pct = download ? Math.max(0, Math.min(100, Math.round(download.ratio * 100))) : 0;
  const loadedMb = download && download.loaded > 0 ? (download.loaded / (1024 * 1024)).toFixed(1) : null;
  const totalMb = download && download.total > 0 ? Math.round(download.total / (1024 * 1024)) : SUPERTONIC_APPROX_SIZE_MB;
  const isIndeterminate = Boolean(download && download.phase === 'downloading' && download.loaded === 0);
  const progressFillWidth = !download ? '0%' : download.phase === 'saving' ? '99%' : download.loaded > 0 ? `${Math.max(2, download.ratio * 100).toFixed(1)}%` : '0%';

  return (
    <section class="settings-section" aria-labelledby="tts-heading">
      <div class="section-header">
        <h2 id="tts-heading" class="section-title">{translate(locale, 'readAloudHeading')}</h2>
        <span class={`section-status-pill${installed ? ' is-installed' : ''}`}>
          <span class="status-dot" aria-hidden="true" />
          {installed ? translate(locale, 'ttsModelReady') : translate(locale, 'ttsNotInstalled')}
        </span>
      </div>
      {errorMessage && <p class="inline-feedback is-error" role="alert">{errorMessage}</p>}
      <div class="tm-card">
        <div class="field-row-2">
          <div class="field-group">
            <label class="field-label" htmlFor="tts-voice">{translate(locale, 'ttsVoice')}</label>
            <SelectField id="tts-voice" value={ttsVoice} onChange={(v) => isSupertonicVoice(v) && onChangeVoice(v)}>
              {SUPERTONIC_VOICES.map((voice) => <option key={voice.id} value={voice.id}>{formatVoiceLabel(locale, voice.id, voice.label)}</option>)}
            </SelectField>
          </div>
          <div class="field-group">
            <label class="field-label" htmlFor="tts-speed">{translate(locale, 'ttsReadingSpeed')}</label>
            <SelectField id="tts-speed" value={String(ttsSpeed)} onChange={(v) => Number.isFinite(Number(v)) && onChangeSpeed(Number(v))}>
              {TTS_SPEED_OPTIONS.map((opt) => (
                <option key={opt.value} value={String(opt.value)}>{opt.value === 1.0 ? translate(locale, 'ttsSpeedNormal', '1.0×') : opt.label}</option>
              ))}
            </SelectField>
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
              <div class="tts-pkg-title-row"><span class="tts-pkg-name">Supertonic 3 Multilingual</span></div>
              <p class="field-hint">{translate(locale, 'ttsPackageHint', supportedLanguageNames)}</p>
              {download && (
                <>
                  <div class="tts-pkg-progress-wrap">
                    <div class="tts-pkg-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={translate(locale, 'ttsDownloadAria')}>
                      <div class={`tts-pkg-progress-fill${isIndeterminate ? ' is-indeterminate' : ''}`} style={isIndeterminate ? undefined : { width: progressFillWidth }} />
                    </div>
                    <span class="tts-pkg-progress-label">
                      {download.phase === 'saving' ? translate(locale, 'saveSaving') : download.loaded === 0 ? translate(locale, 'ttsStarting') : `${pct}%`}
                    </span>
                  </div>
                  {(download.currentFile || loadedMb) && (
                    <span class="tts-pkg-progress-detail">
                      {formatStageLabel(locale, download.currentFile)}
                      {loadedMb && download.phase === 'downloading' ? ` · ${loadedMb} / ${totalMb} MB` : ''}
                    </span>
                  )}
                </>
              )}
            </div>
            <div class="tts-pkg-actions">
              {download ? (
                <button type="button" class="secondary-btn is-compact" onClick={() => void sendAction('TTS_MODEL_CANCEL')} aria-label={translate(locale, 'ttsCancelAria')}>
                  {translate(locale, 'cancel')}
                </button>
              ) : installed ? (
                <button type="button" class="secondary-btn is-compact tts-pkg-remove" disabled={removing} onClick={() => void sendAction('TTS_MODEL_REMOVE')} aria-label={translate(locale, 'ttsRemoveAria')}>
                  {removing ? translate(locale, 'removing') : translate(locale, 'remove')}
                </button>
              ) : (
                <button type="button" class="primary-btn is-compact" onClick={() => void sendAction('TTS_MODEL_INSTALL')} aria-label={translate(locale, 'ttsInstallAria')}>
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
