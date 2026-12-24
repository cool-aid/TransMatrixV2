import { type Locale, type MessageKey, translate } from '@/lib/i18n';
import type { EngineMode } from '@/lib/types';
import { LocalModePanel } from './LocalModePanel';

export interface EngineSectionProps {
  locale: Locale;
  engineMode: EngineMode;
  localServerUrl: string;
  localModel: string;
  onSelectEngineMode: (engineMode: EngineMode) => void;
  onSaveServerUrl: (serverUrl: string) => void;
  onSelectModel: (model: string) => void;
}

const ENGINE_OPTIONS: ReadonlyArray<{ value: EngineMode; labelKey: MessageKey }> = [
  { value: 'chrome', labelKey: 'engineChrome' },
  { value: 'local', labelKey: 'engineLocalMode' },
];
const CAPABILITIES: ReadonlyArray<{ name: string; roleKey: MessageKey }> = [
  { name: 'Translator API', roleKey: 'capabilityTranslator' },
  { name: 'LanguageDetector', roleKey: 'capabilityDetector' },
  { name: 'Prompt API', roleKey: 'capabilityPrompt' },
];

export function EngineSection({ locale, engineMode, localServerUrl, localModel, onSelectEngineMode, onSaveServerUrl, onSelectModel }: EngineSectionProps) {
  return (
    <section class="settings-section" aria-labelledby="engine-heading">
      <div class="section-header"><h2 id="engine-heading" class="section-title">{translate(locale, 'engineHeading')}</h2></div>
      <div class="segmented-control" role="radiogroup" aria-labelledby="engine-heading">
        {ENGINE_OPTIONS.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={engineMode === o.value} class={`segmented-btn${engineMode === o.value ? ' is-active' : ''}`} onClick={() => onSelectEngineMode(o.value)}>
            {translate(locale, o.labelKey)}
          </button>
        ))}
      </div>
      {engineMode === 'chrome' ? (
        <div class="tm-card engine-info-card">
          <div class="engine-info-header">
            <span class="engine-badge">{translate(locale, 'engineOnDevice')}</span>
            <span class="engine-info-title">{translate(locale, 'engineZeroConfig')}</span>
          </div>
          <p class="field-hint">{translate(locale, 'engineChromeHint')}</p>
          <ul class="capability-list" aria-label={translate(locale, 'engineCapabilitiesAria')}>
            {CAPABILITIES.map((c) => (
              <li key={c.name} class="capability-item"><span class="capability-name">{c.name}</span><span class="capability-role">{translate(locale, c.roleKey)}</span></li>
            ))}
          </ul>
        </div>
      ) : (
        <LocalModePanel locale={locale} serverUrl={localServerUrl} localModel={localModel} onSaveServerUrl={onSaveServerUrl} onSelectModel={onSelectModel} />
      )}
    </section>
  );
}
