import { SUPPORTED_LANGUAGES } from '@/lib/constants';
import { type Locale, getLanguageDisplayName, translate } from '@/lib/i18n';
import type { LanguageCode } from '@/lib/types';

export interface GrammarSectionProps {
  locale: Locale;
  grammarEnabled: boolean;
  grammarLanguage: LanguageCode;
  onToggleGrammar: (enabled: boolean) => void;
  onChangeGrammarLanguage: (language: LanguageCode) => void;
}

/**
 * Renders the Grammar explanations toggle switch and conditional explanation language selector.
 */
export function GrammarSection({
  locale,
  grammarEnabled,
  grammarLanguage,
  onToggleGrammar,
  onChangeGrammarLanguage,
}: GrammarSectionProps) {
  const handleToggle = (event: Event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    onToggleGrammar(checked);
  };

  const handleLanguageChange = (event: Event) => {
    const value = (event.currentTarget as HTMLSelectElement).value as LanguageCode;
    onChangeGrammarLanguage(value);
  };

  return (
    <section class="settings-section settings-section-compact" aria-labelledby="grammar-heading">
      <div class="tm-card">
        <div class="toggle-row">
          <div class="toggle-copy">
            <label id="grammar-heading" htmlFor="grammar-enabled" class="section-title is-inline">
              {translate(locale, 'grammarHeading')}
            </label>
            <p class="field-hint">
              {translate(locale, 'grammarHint')}
            </p>
          </div>

          <label class="switch" htmlFor="grammar-enabled">
            <input
              id="grammar-enabled"
              type="checkbox"
              role="switch"
              aria-checked={grammarEnabled}
              checked={grammarEnabled}
              onChange={handleToggle}
            />
            <span class="switch-track" aria-hidden="true">
              <span class="switch-thumb" />
            </span>
          </label>
        </div>

        {grammarEnabled && (
          <>
            <div class="card-divider" />
            <div class="field-group">
              <label class="field-label" htmlFor="grammar-language">
                {translate(locale, 'explanationLanguage')}
              </label>
              <div class="select-wrap">
                <select
                  id="grammar-language"
                  class="select-input"
                  value={grammarLanguage}
                  onChange={handleLanguageChange}
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {getLanguageDisplayName(lang.code, locale)}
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
          </>
        )}
      </div>
    </section>
  );
}
