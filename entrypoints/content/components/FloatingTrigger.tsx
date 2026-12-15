import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { TtsPlaybackStatus } from '@/lib/tts';
import type { ViewportPoint } from '../positioning';

export interface FloatingTriggerProps {
  position: ViewportPoint;
  iconUrl: string;
  onTrigger: () => void;
  onSpeak?: () => void;
  speakStatus?: TtsPlaybackStatus;
  buttonRef?: (el: HTMLElement | null) => void;
}

/**
 * Floating trigger pill shown adjacent to a host-page text selection,
 * offering one-click translation and read-aloud actions.
 */
export function FloatingTrigger({
  position,
  iconUrl,
  onTrigger,
  onSpeak,
  speakStatus = 'idle',
  buttonRef,
}: FloatingTriggerProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const handleMouseDown = (event: JSX.TargetedMouseEvent<HTMLButtonElement>): void => {
    // Preserve the host page selection until click fires.
    event.preventDefault();
  };

  const isLoading = speakStatus === 'loading';
  const isPlaying = speakStatus === 'playing';
  const speakLabel = isPlaying
    ? 'Stop reading'
    : isLoading
      ? 'Loading audio…'
      : 'Read aloud';

  return (
    <div
      ref={buttonRef}
      class="tm-trigger-group"
      style={{
        left: `${position.x}px`,
        top: `${position.y}px`,
      }}
    >
      <button
        type="button"
        class="tm-trigger"
        aria-label="Translate with TransMatrix"
        title="Translate with TransMatrix"
        onMouseDown={handleMouseDown}
        onClick={onTrigger}
      >
        {!imgFailed ? (
          <img
            src={iconUrl}
            alt=""
            width={20}
            height={20}
            class="tm-trigger-icon"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M5 8l6 6" />
            <path d="M4 14l6-6 2-3" />
            <path d="M2 5h12" />
            <path d="M7 2h1" />
            <path d="M22 22l-5-10-5 10" />
            <path d="M14 18h6" />
          </svg>
        )}
      </button>

      {onSpeak && (
        <button
          type="button"
          class={`tm-trigger tm-trigger-speak${isPlaying ? ' is-playing' : ''}${isLoading ? ' is-loading' : ''}`}
          aria-label={speakLabel}
          title={speakLabel}
          aria-pressed={isPlaying || isLoading}
          onMouseDown={handleMouseDown}
          onClick={onSpeak}
        >
          {isPlaying ? (
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          ) : isLoading ? (
            <span class="tm-pulse-dot" aria-hidden="true" />
          ) : (
            <svg
              width="16"
              height="16"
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
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
          )}
        </button>
      )}
    </div>
  );
}
