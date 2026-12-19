import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { SUPPORTED_LANGUAGES } from '@/lib/constants';
import { type BuiltInAiBrand, getBuiltInAiBrand } from '@/lib/engines';
import {
  type TtsPlaybackStatus,
  type TtsState,
  detectSpeechLanguageHeuristic,
  isInstalledAudioLanguage,
} from '@/lib/tts';
import type {
  DownloadProgress,
  EngineMode,
  LanguageCode,
  SelectedPhraseInput,
  Settings,
  TranslationRowState,
  TranslationSessionState,
} from '@/lib/types';
import type { ViewportPoint } from '../positioning';
import { AlignedText } from './AlignedText';
import { GrammarPanel } from './GrammarPanel';

const LANGUAGE_NAME_MAP: ReadonlyMap<LanguageCode, string> = new Map(
  SUPPORTED_LANGUAGES.map((lang) => [lang.code, lang.name]),
);

export function getLanguageName(code: LanguageCode): string {
  return LANGUAGE_NAME_MAP.get(code) ?? code.toUpperCase();
}

function formatDownloadLabel(progress: DownloadProgress, brand: BuiltInAiBrand): string {
  if (progress.kind === 'language-detector') {
    return 'Downloading language detector…';
  }
  if (progress.kind === 'language-model') {
    return `Downloading ${brand.languageModelName}…`;
  }
  if (progress.languagePair) {
    const src = getLanguageName(progress.languagePair.source);
    const tgt = getLanguageName(progress.languagePair.target);
    return `Downloading ${src} → ${tgt} pack…`;
  }
  return 'Downloading translation pack…';
}

function getEngineOptions(
  brand: BuiltInAiBrand,
): ReadonlyArray<{ mode: EngineMode; label: string }> {
  return [
    { mode: 'chrome', label: brand.builtInLabel },
    { mode: 'local', label: 'Local Mode' },
    { mode: 'google', label: 'Google Translate' },
  ];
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
  onSwitchEngine: (mode: EngineMode) => void;
  onCopyRow: (targetLanguage: LanguageCode, text: string) => void;
  onSpeakRow?: (targetKey: string, text: string, language: LanguageCode) => void;
  onHoverGroup: (groupId: number | null) => void;
  onSelectPhrase?: (selection: SelectedPhraseInput) => void;
  onClearSelection?: () => void;
  onExplainGrammar: () => void;
  onToggleGrammarCollapse: () => void;
  onRetry?: () => void;
}

/**
 * Floating draggable light-mode translation window showing Row 0 (original text),
 * parallel target language rows, cross-language hover alignment, notices, download progress,
 * engine switching, and on-demand grammar explanations.
 */
export function TranslationWindow({
  windowRef,
  position,
  iconUrl,
  settings,
  sessionState,
  activeGroupId,
  copiedRow,
  grammarCollapsed,
  ttsState,
  ttsModelInstalled = false,
  onClose,
  onStartDragPointer,
  onStartDragMouse,
  onSwitchEngine,
  onCopyRow,
  onSpeakRow,
  onHoverGroup,
  onSelectPhrase,
  onClearSelection,
  onExplainGrammar,
  onToggleGrammarCollapse,
  onRetry,
}: TranslationWindowProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);
  const engineMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const engineBadgeBtnRef = useRef<HTMLButtonElement | null>(null);
  const suppressMouseDragRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (suppressTimerRef.current !== null) {
        clearTimeout(suppressTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!engineMenuOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setEngineMenuOpen(false);
        engineBadgeBtnRef.current?.focus?.();
      }
    };

    const handleOutsideClick = (event: Event) => {
      const container = engineMenuContainerRef.current;
      if (!container) return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.includes(container)) return;
      if (event.target instanceof Node && container.contains(event.target)) return;
      setEngineMenuOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handleOutsideClick, true);
    document.addEventListener('mousedown', handleOutsideClick, true);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handleOutsideClick, true);
      document.removeEventListener('mousedown', handleOutsideClick, true);
    };
  }, [engineMenuOpen]);

  const handleHeaderPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    suppressMouseDragRef.current = true;
    if (suppressTimerRef.current !== null) {
      clearTimeout(suppressTimerRef.current);
    }
    suppressTimerRef.current = setTimeout(() => {
      suppressTimerRef.current = null;
      suppressMouseDragRef.current = false;
    }, 0);
    onStartDragPointer(event);
  };

  const handleHeaderMouseDown = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    if (suppressMouseDragRef.current) {
      suppressMouseDragRef.current = false;
      if (suppressTimerRef.current !== null) {
        clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      return;
    }
    onStartDragMouse(event);
  };

  const builtInBrand = getBuiltInAiBrand();
  const engineOptions = getEngineOptions(builtInBrand);
  const activeEngine = sessionState?.activeEngine ?? settings.engineMode;
  const displayModel = sessionState?.modelName || settings.localModel.trim();
  const engineBadgeText =
    activeEngine === 'local'
      ? displayModel
        ? `Local · ${displayModel}`
        : 'Local'
      : activeEngine === 'google'
        ? sessionState?.modelName === 'cloud-v2'
          ? 'Google Translate · Cloud v2'
          : 'Google Translate'
        : builtInBrand.builtInLabel;

  const handleSelectEngine = (mode: EngineMode) => {
    setEngineMenuOpen(false);
    if (mode !== activeEngine) {
      onSwitchEngine(mode);
    }
  };

  const activeProgress =
    sessionState?.downloadProgress ??
    sessionState?.rows.find((row) => row.downloadProgress !== undefined)?.downloadProgress;
  const progressPercent = activeProgress
    ? Math.max(0, Math.min(100, Math.round(activeProgress.ratio * 100)))
    : 0;

  const sourceLanguageLabel = (() => {
    if (sessionState?.detectedSourceLanguage) {
      const name = getLanguageName(sessionState.detectedSourceLanguage);
      return settings.sourceLanguage === 'auto' ? `${name} · Auto` : name;
    }
    if (settings.sourceLanguage !== 'auto') {
      return getLanguageName(settings.sourceLanguage);
    }
    return 'Detecting…';
  })();

  const getRowTtsStatus = (rowKey: string): TtsPlaybackStatus => {
    if (!ttsState || ttsState.targetKey !== rowKey) {
      return 'idle';
    }
    return ttsState.status;
  };

  const renderSpeakButton = (
    rowKey: string,
    labelName: string,
    text: string,
    language: LanguageCode,
    disabled: boolean,
  ) => {
    if (!onSpeakRow || !isInstalledAudioLanguage(language, ttsModelInstalled)) return null;
    const status = getRowTtsStatus(rowKey);
    const isLoading = status === 'loading';
    const isPlaying = status === 'playing';
    const buttonText = isPlaying ? 'Stop' : isLoading ? 'Loading…' : 'Listen';
    const ariaLabel = isPlaying
      ? `Stop reading ${labelName}`
      : isLoading
        ? `Loading ${labelName} audio`
        : `Listen to ${labelName}`;

    return (
      <button
        type="button"
        class={`tm-speak-btn${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-loading' : ''}`}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-pressed={isPlaying || isLoading}
        onClick={() => onSpeakRow(rowKey, text, language)}
      >
        {isPlaying ? (
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <rect x="5" y="5" width="14" height="14" rx="2" />
          </svg>
        ) : isLoading ? (
          <span class="tm-pulse-dot" aria-hidden="true" />
        ) : (
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          </svg>
        )}
        <span>{buttonText}</span>
      </button>
    );
  };

  const renderRowContent = (row: TranslationRowState) => {
    if (row.status === 'error') {
      return (
        <p class="tm-row-error" role="alert">
          {row.error ?? 'Translation failed.'}
        </p>
      );
    }

    if (row.status === 'thinking') {
      return (
        <div class="tm-row-body-stack">
          <div class="tm-status-indicator" role="status" aria-live="polite">
            <span class="tm-pulse-dot" aria-hidden="true" />
            <span>Thinking…</span>
          </div>
          {row.text.length > 0 && <p class="tm-row-text is-streaming">{row.text}</p>}
        </div>
      );
    }

    if (row.status === 'loading' && row.text.length === 0) {
      return (
        <div class="tm-row-placeholder" role="status">
          Translating…
        </div>
      );
    }

    if (row.status === 'streaming') {
      return <p class="tm-row-text is-streaming">{row.text}</p>;
    }

    return (
      <div class="tm-row-text">
        <AlignedText
          rowKey={row.targetLanguage}
          language={row.targetLanguage}
          text={row.text}
          alignment={sessionState?.alignment?.rows[row.targetLanguage]}
          activeGroupId={activeGroupId}
          onHoverGroup={onHoverGroup}
          onSelectPhrase={sessionState?.reasonerAvailable ? onSelectPhrase : undefined}
          onClearSelection={onClearSelection}
        />
      </div>
    );
  };

  return (
    <div
      ref={windowRef}
      class="tm-window"
      role="dialog"
      aria-label="TransMatrix translation"
      style={{
        left: `${position.x}px`,
        top: `${position.y}px`,
      }}
    >
      <header
        class="tm-header"
        data-testid="tm-window-header"
        onPointerDown={handleHeaderPointerDown}
        onMouseDown={handleHeaderMouseDown}
      >
        <div class="tm-header-brand">
          {!imgFailed ? (
            <img
              src={iconUrl}
              alt=""
              width={18}
              height={18}
              class="tm-header-icon"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <span class="tm-header-icon-fallback" aria-hidden="true">
              T
            </span>
          )}
          <span class="tm-header-title">TransMatrix</span>
        </div>

        <div class="tm-header-actions">
          <div
            ref={engineMenuContainerRef}
            class="tm-engine-menu-container"
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              ref={engineBadgeBtnRef}
              type="button"
              class={`tm-engine-badge is-${activeEngine}${engineMenuOpen ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={engineMenuOpen}
              aria-label={`Engine: ${engineBadgeText}`}
              onClick={() => setEngineMenuOpen((open) => !open)}
              title="Switch translation engine"
            >
              <span class="tm-engine-badge-label">{engineBadgeText}</span>
              <span class="tm-engine-badge-caret" aria-hidden="true">
                ▾
              </span>
            </button>

            {engineMenuOpen && (
              <div
                class="tm-engine-menu"
                role="menu"
                aria-label="Select translation engine"
              >
                {engineOptions.map((option) => {
                  const isSelected = activeEngine === option.mode;
                  return (
                    <button
                      key={option.mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      class={`tm-engine-menu-item${isSelected ? ' is-selected' : ''}`}
                      onClick={() => handleSelectEngine(option.mode)}
                    >
                      <span class="tm-engine-menu-check" aria-hidden="true">
                        {isSelected ? '✓' : ''}
                      </span>
                      <span class="tm-engine-menu-label">{option.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            class="tm-close-btn"
            onClick={onClose}
            aria-label="Close translation window"
            title="Close (Esc)"
          >
            ×
          </button>
        </div>
      </header>

      <div class="tm-body">
        {(() => {
          const showReasonerUnavailableNotice =
            Boolean(sessionState) &&
            settings.grammarEnabled &&
            sessionState!.activeEngine !== null &&
            !sessionState!.reasonerAvailable &&
            (sessionState!.rows.some((row) => row.status === 'done') ||
              sessionState!.detectedSourceLanguage !== null);
          const showTtsErrorNotice =
            Boolean(ttsState && ttsState.status === 'error' && ttsState.error);
          const hasNotices =
            (Boolean(sessionState) &&
              (sessionState!.notices.length > 0 ||
                sessionState!.needsUserActivation ||
                showReasonerUnavailableNotice)) ||
            showTtsErrorNotice;

          if (!hasNotices) return null;

          return (
            <div class="tm-notices">
              {sessionState?.notices.map((notice, index) => (
                <div key={index} class="tm-notice" role="status">
                  {notice}
                </div>
              ))}
              {showReasonerUnavailableNotice && (
                <div class="tm-notice" role="status">
                  Grammar explanations and phrase matching require {builtInBrand.builtInLabel}{' '}
                  LanguageModel ({builtInBrand.languageModelName}) or Local Mode.
                </div>
              )}
              {showTtsErrorNotice && (
                <div class="tm-notice" role="status">
                  Audio playback error: {ttsState!.error}
                </div>
              )}
              {sessionState?.needsUserActivation && onRetry && (
                <div class="tm-activation-actions">
                  <button type="button" class="tm-retry-btn" onClick={onRetry}>
                    Download &amp; retry
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {activeProgress && (
          <div class="tm-progress-banner" role="status" aria-live="polite">
            <div class="tm-progress-meta">
              <span class="tm-progress-label">
                {formatDownloadLabel(activeProgress, builtInBrand)}
              </span>
              <span class="tm-progress-percent">{progressPercent}%</span>
            </div>
            <div
              class="tm-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              aria-label={formatDownloadLabel(activeProgress, builtInBrand)}
            >
              <div class="tm-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
          </div>
        )}

        {!sessionState ? (
          <div class="tm-row-placeholder" role="status">
            Preparing translation…
          </div>
        ) : (
          <div class="tm-rows">
            <section class="tm-row tm-source-row" data-row-key="source" aria-label="Original text">
              <div class="tm-row-header">
                <div class="tm-row-title-group">
                  <span class="tm-row-badge">Original</span>
                  <span class="tm-row-lang-subtle">{sourceLanguageLabel}</span>
                </div>
                <div class="tm-row-actions">
                  {sessionState.alignmentStatus === 'thinking' ? (
                    <span class="tm-status-indicator" role="status" aria-live="polite">
                      <span class="tm-pulse-dot" aria-hidden="true" />
                      <span>Thinking…</span>
                    </span>
                  ) : sessionState.alignmentStatus === 'loading' ? (
                    <span class="tm-aligning-hint">Matching…</span>
                  ) : null}
                  {renderSpeakButton(
                    'source',
                    'original text',
                    sessionState.sourceText,
                    sessionState.detectedSourceLanguage ??
                      (settings.sourceLanguage !== 'auto'
                        ? settings.sourceLanguage
                        : detectSpeechLanguageHeuristic(sessionState.sourceText)),
                    sessionState.sourceText.trim().length === 0,
                  )}
                </div>
              </div>
              <div class="tm-row-text tm-source-text">
                <AlignedText
                  rowKey="source"
                  language={
                    sessionState.detectedSourceLanguage ??
                    (settings.sourceLanguage !== 'auto'
                      ? settings.sourceLanguage
                      : detectSpeechLanguageHeuristic(sessionState.sourceText))
                  }
                  text={sessionState.sourceText}
                  alignment={sessionState.alignment?.rows['source']}
                  activeGroupId={activeGroupId}
                  onHoverGroup={onHoverGroup}
                  onSelectPhrase={sessionState.reasonerAvailable ? onSelectPhrase : undefined}
                  onClearSelection={onClearSelection}
                />
              </div>
              {settings.grammarEnabled &&
                sessionState.reasonerAvailable &&
                sessionState.detectedSourceLanguage && (
                  <GrammarPanel
                    languageName={getLanguageName(sessionState.detectedSourceLanguage)}
                    grammar={sessionState.sourceGrammar}
                    collapsed={grammarCollapsed}
                    onExplain={onExplainGrammar}
                    onToggleCollapse={onToggleGrammarCollapse}
                  />
                )}
            </section>

            {sessionState.rows.map((row) => {
              const langName = getLanguageName(row.targetLanguage);
              const isCopied = copiedRow === row.targetLanguage;

              return (
                <section
                  key={row.targetLanguage}
                  class="tm-row tm-target-row"
                  data-row-lang={row.targetLanguage}
                  aria-label={`${langName} translation`}
                >
                  <div class="tm-row-header">
                    <span class="tm-row-lang">{langName}</span>
                    <div class="tm-row-actions">
                      {renderSpeakButton(
                        row.targetLanguage,
                        `${langName} translation`,
                        row.text,
                        row.targetLanguage,
                        row.text.length === 0 || row.status === 'error',
                      )}
                      <button
                        type="button"
                        class={`tm-copy-btn${isCopied ? ' is-copied' : ''}`}
                        disabled={row.text.length === 0 || row.status === 'error'}
                        onClick={() => onCopyRow(row.targetLanguage, row.text)}
                        aria-label={`Copy ${langName} translation`}
                      >
                        {isCopied ? 'Copied' : 'Copy'}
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
