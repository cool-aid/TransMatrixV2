import { SUPPORTED_LANGUAGES } from '@/lib/constants';
import { type Locale, getLanguageDisplayName, translate } from '@/lib/i18n';
import type { LanguageCode } from '@/lib/types';
import { SelectField } from './ui';

export interface GrammarSectionProps {
  locale: Locale;
  grammarEnabled: boolean;
  grammarLanguage: LanguageCode;
  onToggleGrammar: (enabled: boolean) => void;
  onChangeGrammarLanguage: (language: LanguageCode) => void;
}

export function GrammarSection({ locale, grammarEnabled, grammarLanguage, onToggleGrammar, onChangeGrammarLanguage }: GrammarSectionProps) {
  return (
    <section class="settings-section settings-section-compact" aria-labelledby="grammar-heading">
      <div class="tm-card">
        <div class="toggle-row">
          <div class="toggle-copy">
            <label id="grammar-heading" htmlFor="grammar-enabled" class="section-title is-inline">{translate(locale, 'grammarHeading')}</label>
            <p class="field-hint">{translate(locale, 'grammarHint')}</p>
          </div>
          <label class="switch" htmlFor="grammar-enabled">
            <input
              id="grammar-enabled" type="checkbox" role="switch" aria-checked={grammarEnabled} checked={grammarEnabled}
              onChange={(e) => onToggleGrammar((e.currentTarget as HTMLInputElement).checked)}
            />
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb" /></span>
          </label>
        </div>
        {grammarEnabled && (
          <>
            <div class="card-divider" />
            <div class="field-group">
              <label class="field-label" htmlFor="grammar-language">{translate(locale, 'explanationLanguage')}</label>
              <SelectField id="grammar-language" value={grammarLanguage} onChange={(v) => onChangeGrammarLanguage(v as LanguageCode)}>
                {SUPPORTED_LANGUAGES.map((lang) => <option key={lang.code} value={lang.code}>{getLanguageDisplayName(lang.code, locale)}</option>)}
              </SelectField>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
