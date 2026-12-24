import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { type Locale, resolveLocale, translate } from '@/lib/i18n';
import type { TtsPlaybackStatus } from '@/lib/tts';
import type { ViewportPoint } from '../positioning';

export interface FloatingTriggerProps {
  locale?: Locale;
  position: ViewportPoint;
  iconUrl: string;
  onTrigger: () => void;
  onSpeak?: () => void;
  speakStatus?: TtsPlaybackStatus;
  buttonRef?: (el: HTMLElement | null) => void;
}

export function SpeakIcon({ status, compact }: { status: TtsPlaybackStatus; compact?: boolean }) {
  if (status === 'loading') return <span class="tm-pulse-dot" aria-hidden="true" />;
  if (status === 'playing') {
    const s = compact ? 10 : 14, o = compact ? 5 : 6, w = compact ? 14 : 12;
    return <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x={o} y={o} width={w} height={w} rx="2" /></svg>;
  }
  const s = compact ? 12 : 16;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      {!compact && <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />}
    </svg>
  );
}

export function FloatingTrigger({
  locale, position, iconUrl, onTrigger, onSpeak, speakStatus = 'idle', buttonRef,
}: FloatingTriggerProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const activeLocale = locale ?? resolveLocale('auto');
  const preventFocus = (e: JSX.TargetedMouseEvent<HTMLButtonElement>) => e.preventDefault();
  const isLoading = speakStatus === 'loading', isPlaying = speakStatus === 'playing';
  const speakLabel = translate(activeLocale, isPlaying ? 'stopReading' : isLoading ? 'loadingAudio' : 'readAloud');
  const translateLabel = translate(activeLocale, 'contextMenuTranslate');

  return (
    <div ref={buttonRef} class="tm-trigger-group" style={{ left: `${position.x}px`, top: `${position.y}px` }}>
      <button type="button" class="tm-trigger" aria-label={translateLabel} title={translateLabel} onMouseDown={preventFocus} onClick={onTrigger}>
        {!imgFailed
          ? <img src={iconUrl} alt="" width={20} height={20} class="tm-trigger-icon" onError={() => setImgFailed(true)} />
          : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6" /></svg>}
      </button>
      {onSpeak && (
        <button type="button" class={`tm-trigger tm-trigger-speak${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-loading' : ''}`} aria-label={speakLabel} title={speakLabel} aria-pressed={isPlaying || isLoading} onMouseDown={preventFocus} onClick={onSpeak}>
          <SpeakIcon status={speakStatus} />
        </button>
      )}
    </div>
  );
}
