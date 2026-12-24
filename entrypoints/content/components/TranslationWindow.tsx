import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { type Locale, getLanguageDisplayName, localeToLangTag, resolveLocale, translate } from '@/lib/i18n';
import { type TtsPlaybackStatus, type TtsState, detectSpeechLanguageHeuristic, isInstalledAudioLanguage } from '@/lib/tts';
import type { DownloadProgress, LanguageCode, SelectedPhraseInput, Settings, TranslationRowState, TranslationSessionState } from '@/lib/types';
import type { ViewportPoint } from '../positioning';
import { AlignedText } from './AlignedText';
import { SpeakIcon } from './FloatingTrigger';
import { GrammarPanel } from './GrammarPanel';

export function getLanguageName(code: LanguageCode, locale?: Locale): string {
  return getLanguageDisplayName(code, locale ?? resolveLocale('auto'));
}

function formatDownloadLabel(p: DownloadProgress, locale: Locale): string {
  if (p.kind === 'language-detector') return translate(locale, 'downloadingDetector');
  if (p.kind === 'language-model') return translate(locale, 'downloadingLanguageModel', 'Gemini Nano');
  if (p.languagePair) return translate(locale, 'downloadingPair', getLanguageName(p.languagePair.source, locale), getLanguageName(p.languagePair.target, locale));
  return translate(locale, 'downloadingPack');
}

export interface TranslationWindowProps {
  windowRef: (el: HTMLDivElement | null) => void;
  position: ViewportPoint;
  iconUrl: string;
  settings: Settings;
  sessionState: TranslationSessionState | null;
  activeGroupId: number | null;
  copiedRow: string | null;
  grammarCollapsed: boolean;
  ttsState?: TtsState;
  ttsModelInstalled?: boolean;
  onClose: () => void;
  onStartDragPointer: (event: JSX.TargetedPointerEvent<HTMLDivElement>) => void;
  onStartDragMouse: (event: JSX.TargetedMouseEvent<HTMLDivElement>) => void;
  onSwitchEngine: () => void;
  onCopyRow: (targetLanguage: LanguageCode, text: string) => void;
  onSpeakRow?: (targetKey: string, text: string, language: LanguageCode) => void;
  onHoverGroup: (groupId: number | null) => void;
  onSelectPhrase?: (selection: SelectedPhraseInput) => void;
  onClearSelection?: () => void;
  onExplainGrammar: () => void;
  onToggleGrammarCollapse: () => void;
  onRetry?: () => void;
}

export function TranslationWindow({
  windowRef, position, iconUrl, settings, sessionState, activeGroupId, copiedRow, grammarCollapsed,
  ttsState, ttsModelInstalled = false, onClose, onStartDragPointer, onStartDragMouse, onSwitchEngine,
  onCopyRow, onSpeakRow, onHoverGroup, onSelectPhrase, onClearSelection, onExplainGrammar,
  onToggleGrammarCollapse, onRetry,
}: TranslationWindowProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const locale: Locale = resolveLocale(settings.uiLanguage);
  const activeEngine = sessionState?.activeEngine ?? settings.engineMode;
  const displayModel = sessionState?.modelName || settings.localModel.trim();
  const engineBadgeText = activeEngine === 'local'
    ? (displayModel ? translate(locale, 'engineLocalWithModel', displayModel) : translate(locale, 'engineLocal'))
    : translate(locale, 'engineChrome');

  const activeProgress = sessionState?.downloadProgress ?? sessionState?.rows.find((r) => r.downloadProgress !== undefined)?.downloadProgress;
  const progressPercent = activeProgress ? Math.max(0, Math.min(100, Math.round(activeProgress.ratio * 100))) : 0;

  const sourceLanguageLabel = sessionState?.detectedSourceLanguage
    ? (settings.sourceLanguage === 'auto'
      ? translate(locale, 'sourceAutoLabel', getLanguageName(sessionState.detectedSourceLanguage, locale))
      : getLanguageName(sessionState.detectedSourceLanguage, locale))
    : (settings.sourceLanguage !== 'auto' ? getLanguageName(settings.sourceLanguage, locale) : translate(locale, 'detecting'));

  const resolvedSourceLang: LanguageCode | null = sessionState
    ? (sessionState.detectedSourceLanguage ?? (settings.sourceLanguage !== 'auto' ? settings.sourceLanguage : detectSpeechLanguageHeuristic(sessionState.sourceText)))
    : null;

  const showReasonerUnavailable = Boolean(
    sessionState && settings.grammarEnabled && sessionState.activeEngine !== null && !sessionState.reasonerAvailable &&
    (sessionState.rows.some((r) => r.status === 'done') || sessionState.detectedSourceLanguage !== null),
  );
  const showTtsError = Boolean(ttsState?.status === 'error' && ttsState.error);
  const hasNotices = Boolean(sessionState && (sessionState.notices.length > 0 || sessionState.needsUserActivation || showReasonerUnavailable)) || showTtsError;

  const renderSpeakButton = (rowKey: string, labelName: string, text: string, language: LanguageCode, disabled: boolean) => {
    if (!onSpeakRow || !isInstalledAudioLanguage(language, ttsModelInstalled)) return null;
    const status: TtsPlaybackStatus = ttsState?.targetKey === rowKey ? ttsState.status : 'idle';
    const isLoading = status === 'loading', isPlaying = status === 'playing';
    return (
      <button
        type="button"
        class={`tm-speak-btn${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-loading' : ''}`}
        disabled={disabled}
        aria-label={translate(locale, isPlaying ? 'stopReadingAria' : isLoading ? 'loadingAudioAria' : 'listenAria', labelName)}
        aria-pressed={isPlaying || isLoading}
        onClick={() => onSpeakRow(rowKey, text, language)}
      >
        <SpeakIcon status={status} compact />
        <span>{translate(locale, isPlaying ? 'stop' : isLoading ? 'loadingShort' : 'listen')}</span>
      </button>
    );
  };

  const renderRowContent = (row: TranslationRowState) => {
    if (row.status === 'error') return <p class="tm-row-error" role="alert">{row.error ?? translate(locale, 'translationFailed')}</p>;
    if (row.status === 'thinking') {
      return (
        <div class="tm-row-body-stack">
          <div class="tm-status-indicator" role="status" aria-live="polite">
            <span class="tm-pulse-dot" aria-hidden="true" /><span>{translate(locale, 'thinking')}</span>
          </div>
          {row.text.length > 0 && <p class="tm-row-text is-streaming">{row.text}</p>}
        </div>
      );
    }
    if (row.status === 'loading' && row.text.length === 0) return <div class="tm-row-placeholder" role="status">{translate(locale, 'translating')}</div>;
    if (row.status === 'streaming') return <p class="tm-row-text is-streaming">{row.text}</p>;
    return (
      <div class="tm-row-text">
        <AlignedText
          rowKey={row.targetLanguage} language={row.targetLanguage} text={row.text}
          alignment={sessionState?.alignment?.rows[row.targetLanguage]} activeGroupId={activeGroupId}
          onHoverGroup={onHoverGroup} onSelectPhrase={sessionState?.reasonerAvailable ? onSelectPhrase : undefined} onClearSelection={onClearSelection}
        />
      </div>
    );
  };

  return (
    <div ref={windowRef} class="tm-window" lang={localeToLangTag(locale)} role="dialog" aria-label={translate(locale, 'windowAria')} style={{ left: `${position.x}px`, top: `${position.y}px` }}>
      <header class="tm-header" data-testid="tm-window-header" onPointerDown={onStartDragPointer} onMouseDown={onStartDragMouse}>
        <div class="tm-header-brand">
          {!imgFailed
            ? <img src={iconUrl} alt="" width={18} height={18} class="tm-header-icon" onError={() => setImgFailed(true)} />
            : <span class="tm-header-icon-fallback" aria-hidden="true">T</span>}
          <span class="tm-header-title">TransMatrix</span>
        </div>
        <div class="tm-header-actions">
          <button type="button" class={`tm-engine-badge is-${activeEngine}`} onClick={onSwitchEngine} title={translate(locale, activeEngine === 'chrome' ? 'switchToLocal' : 'switchToChrome')} aria-label={translate(locale, 'engineBadgeAria', engineBadgeText)}>
            {engineBadgeText}
          </button>
          <button type="button" class="tm-close-btn" onClick={onClose} aria-label={translate(locale, 'closeWindowAria')} title={translate(locale, 'closeTitle')}>×</button>
        </div>
      </header>

      <div class="tm-body">
        {hasNotices && (
          <div class="tm-notices">
            {sessionState?.notices.map((notice, i) => <div key={i} class="tm-notice" role="status">{notice}</div>)}
            {showReasonerUnavailable && <div class="tm-notice" role="status">{translate(locale, 'reasonerUnavailable')}</div>}
            {showTtsError && <div class="tm-notice" role="status">{translate(locale, 'audioPlaybackError', ttsState!.error!)}</div>}
            {sessionState?.needsUserActivation && onRetry && (
              <div class="tm-activation-actions">
                <button type="button" class="tm-retry-btn" onClick={onRetry}>{translate(locale, 'downloadRetry')}</button>
              </div>
            )}
          </div>
        )}

        {activeProgress && (
          <div class="tm-progress-banner" role="status" aria-live="polite">
            <div class="tm-progress-meta">
              <span class="tm-progress-label">{formatDownloadLabel(activeProgress, locale)}</span>
              <span class="tm-progress-percent">{progressPercent}%</span>
            </div>
            <div class="tm-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} aria-label={formatDownloadLabel(activeProgress, locale)}>
              <div class="tm-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
          </div>
        )}

        {!sessionState ? (
          <div class="tm-row-placeholder" role="status">{translate(locale, 'preparingTranslation')}</div>
        ) : (
          <div class="tm-rows">
            <section class="tm-row tm-source-row" data-row-key="source" aria-label={translate(locale, 'originalTextAria')}>
              <div class="tm-row-header">
                <div class="tm-row-title-group">
                  <span class="tm-row-badge">{translate(locale, 'originalBadge')}</span>
                  <span class="tm-row-lang-subtle">{sourceLanguageLabel}</span>
                </div>
                <div class="tm-row-actions">
                  {sessionState.alignmentStatus === 'thinking' ? (
                    <span class="tm-status-indicator" role="status" aria-live="polite">
                      <span class="tm-pulse-dot" aria-hidden="true" /><span>{translate(locale, 'thinking')}</span>
                    </span>
                  ) : sessionState.alignmentStatus === 'loading' ? (
                    <span class="tm-aligning-hint">{translate(locale, 'matching')}</span>
                  ) : null}
                  {resolvedSourceLang && renderSpeakButton('source', translate(locale, 'originalTextAria'), sessionState.sourceText, resolvedSourceLang, sessionState.sourceText.trim().length === 0)}
                </div>
              </div>
              <div class="tm-row-text tm-source-text">
                <AlignedText
                  rowKey="source" language={resolvedSourceLang} text={sessionState.sourceText}
                  alignment={sessionState.alignment?.rows['source']} activeGroupId={activeGroupId}
                  onHoverGroup={onHoverGroup} onSelectPhrase={sessionState.reasonerAvailable ? onSelectPhrase : undefined} onClearSelection={onClearSelection}
                />
              </div>
              {settings.grammarEnabled && sessionState.reasonerAvailable && sessionState.detectedSourceLanguage && (
                <GrammarPanel
                  locale={locale} languageName={getLanguageName(sessionState.detectedSourceLanguage, locale)}
                  grammar={sessionState.sourceGrammar} collapsed={grammarCollapsed}
                  onExplain={onExplainGrammar} onToggleCollapse={onToggleGrammarCollapse}
                />
              )}
            </section>

            {sessionState.rows.map((row) => {
              const langName = getLanguageName(row.targetLanguage, locale);
              const rowAria = translate(locale, 'rowTranslationAria', langName);
              const isCopied = copiedRow === row.targetLanguage;
              const disabled = row.text.length === 0 || row.status === 'error';
              return (
                <section key={row.targetLanguage} class="tm-row tm-target-row" data-row-lang={row.targetLanguage} aria-label={rowAria}>
                  <div class="tm-row-header">
                    <span class="tm-row-lang">{langName}</span>
                    <div class="tm-row-actions">
                      {renderSpeakButton(row.targetLanguage, rowAria, row.text, row.targetLanguage, disabled)}
                      <button type="button" class={`tm-copy-btn${isCopied ? ' is-copied' : ''}`} disabled={disabled} onClick={() => onCopyRow(row.targetLanguage, row.text)} aria-label={translate(locale, 'copyAria', langName)}>
                        {translate(locale, isCopied ? 'copied' : 'copy')}
                      </button>
                    </div>
                  </div>
                  {renderRowContent(row)}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
