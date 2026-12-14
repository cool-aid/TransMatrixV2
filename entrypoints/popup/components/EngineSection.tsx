import type { EngineMode, ThinkingMode } from '@/lib/types';
import { LocalModePanel } from './LocalModePanel';

export interface EngineSectionProps {
  engineMode: EngineMode;
  localServerUrl: string;
  localModel: string;
  thinkingMode: ThinkingMode;
  onSelectEngineMode: (engineMode: EngineMode) => void;
  onSaveServerUrl: (serverUrl: string) => void;
  onSelectModel: (model: string) => void;
  onSelectThinkingMode: (thinkingMode: ThinkingMode) => void;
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
  thinkingMode,
  onSelectEngineMode,
  onSaveServerUrl,
  onSelectModel,
  onSelectThinkingMode,
}: EngineSectionProps) {
  return (
    <section class="card" aria-labelledby="engine-heading">
      <h2 id="engine-heading" class="section-title">
        Translation Engine
      </h2>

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
          thinkingMode={thinkingMode}
          onSaveServerUrl={onSaveServerUrl}
          onSelectModel={onSelectModel}
          onSelectThinkingMode={onSelectThinkingMode}
        />
      )}
    </section>
  );
}
