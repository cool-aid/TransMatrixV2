import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { ViewportPoint } from '../positioning';

export interface FloatingTriggerProps {
  position: ViewportPoint;
  iconUrl: string;
  onTrigger: () => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}

/**
 * Floating trigger button shown adjacent to a text selection.
 */
export function FloatingTrigger({
  position,
  iconUrl,
  onTrigger,
  buttonRef,
}: FloatingTriggerProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const handleMouseDown = (event: JSX.TargetedMouseEvent<HTMLButtonElement>): void => {
    // Preserve the host page selection until click fires.
    event.preventDefault();
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      class="tm-trigger"
      style={{
        left: `${position.x}px`,
        top: `${position.y}px`,
      }}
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
  );
}
