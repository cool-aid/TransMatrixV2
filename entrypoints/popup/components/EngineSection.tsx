import type { EngineMode } from '@/lib/types';
import { LocalModePanel } from './LocalModePanel';

export interface EngineSectionProps {
  engineMode: EngineMode;
  localServerUrl: string;
  localModel: string;
  onSelectEngineMode: (engineMode: EngineMode) => void;
  onSaveServerUrl: (serverUrl: string) => void;
  onSelectModel: (model: string) => void;
}

const ENGINE_OPTIONS: ReadonlyArray<{ value: EngineMode; label: string }> = [
  { value: 'chrome', label: 'Chrome Built-in' },
  { value: 'local', label: 'Local Mode (LM Studio)' },
];

/**
 * Renders the engine segmented selector and conditionally expands Local Mode settings.
 */
export function EngineSection({
  engineMode,
  localServerUrl,
  localModel,
  onSelectEngineMode,
  onSaveServerUrl,
  onSelectModel,
}: EngineSectionProps) {
  return (
    <section class="settings-section" aria-labelledby="engine-heading">
      <div class="section-header">
        <h2 id="engine-heading" class="section-title">
          Translation engine
        </h2>
      </div>

      <div class="segmented-control" role="radiogroup" aria-labelledby="engine-heading">
        {ENGINE_OPTIONS.map((option) => {
          const active = engineMode === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              class={`segmented-btn${active ? ' is-active' : ''}`}
              onClick={() => onSelectEngineMode(option.value)}
            >
              {option.label}
            </button>
          );
        })}
      </div>

      {engineMode === 'chrome' ? (
        <p class="field-hint">
          Uses Chrome&apos;s on-device Translator, LanguageDetector, and Prompt APIs.
        </p>
      ) : (
        <LocalModePanel
          serverUrl={localServerUrl}
          localModel={localModel}
          onSaveServerUrl={onSaveServerUrl}
          onSelectModel={onSelectModel}
        />
      )}
    </section>
  );
}
