import { useState } from 'preact/hooks';
import { MAX_TARGET_LANGUAGES, SUPPORTED_LANGUAGES } from '@/lib/constants';
import { type Locale, getLanguageDisplayName, translate } from '@/lib/i18n';
import type { LanguageCode, SourceLanguage } from '@/lib/types';
import { SelectField } from './ui';

export interface LanguageSectionProps {
  locale: Locale;
  sourceLanguage: SourceLanguage;
  targetLanguages: LanguageCode[];
  onChangeSourceLanguage: (sourceLanguage: SourceLanguage) => void;
  onChangeTargetLanguages: (targetLanguages: LanguageCode[]) => void;
}

export function LanguageSection({ locale, sourceLanguage, targetLanguages, onChangeSourceLanguage, onChangeTargetLanguages }: LanguageSectionProps) {
  const [targetFeedback, setTargetFeedback] = useState<'min' | 'max' | null>(null);

  const handleToggleTarget = (code: LanguageCode) => {
    if (targetLanguages.includes(code)) {
      if (targetLanguages.length <= 1) return setTargetFeedback('min');
      setTargetFeedback(null);
      return onChangeTargetLanguages(targetLanguages.filter((item) => item !== code));
    }
    if (targetLanguages.length >= MAX_TARGET_LANGUAGES) return setTargetFeedback('max');
    setTargetFeedback(null);
    onChangeTargetLanguages([...targetLanguages, code]);
  };

  const atMax = targetLanguages.length >= MAX_TARGET_LANGUAGES;
  const feedbackText = targetFeedback === 'min' ? translate(locale, 'targetMinWarning') : targetFeedback === 'max' ? translate(locale, 'targetMaxWarning', MAX_TARGET_LANGUAGES) : null;

  return (
    <section class="settings-section" aria-labelledby="languages-heading">
      <div class="section-header">
        <h2 id="languages-heading" class="section-title">{translate(locale, 'languagesHeading')}</h2>
        <span class={`count-pill${atMax ? ' is-full' : ''}`} aria-label={translate(locale, 'targetCountAria', targetLanguages.length, MAX_TARGET_LANGUAGES)}>
          {translate(locale, 'targetCountActive', targetLanguages.length, MAX_TARGET_LANGUAGES)}
        </span>
      </div>
      <div class="tm-card">
        <div class="field-group">
          <label class="field-label" htmlFor="source-language">{translate(locale, 'sourceLanguage')}</label>
          <SelectField id="source-language" value={sourceLanguage} onChange={(v) => onChangeSourceLanguage(v as SourceLanguage)}>
            <option value="auto">{translate(locale, 'autoDetect')}</option>
            {SUPPORTED_LANGUAGES.map((lang) => <option key={lang.code} value={lang.code}>{getLanguageDisplayName(lang.code, locale)}</option>)}
          </SelectField>
        </div>
        <div class="card-divider" />
        <div class="field-group">
          <div class="field-header">
            <span id="target-languages-label" class="field-label">{translate(locale, 'targetLanguages')}</span>
            <span class="field-submeta">{translate(locale, 'pickRange', MAX_TARGET_LANGUAGES)}</span>
          </div>
          <div class="lang-grid" role="group" aria-labelledby="target-languages-label" aria-describedby={feedbackText ? 'target-languages-feedback' : undefined}>
            {SUPPORTED_LANGUAGES.map((lang) => {
              const selected = targetLanguages.includes(lang.code);
              return (
                <button
                  key={lang.code} type="button" aria-pressed={selected}
                  class={`lang-tile${selected ? ' is-selected' : ''}${!selected && atMax ? ' is-capped' : ''}`}
                  onClick={() => handleToggleTarget(lang.code)}
                >
                  <span class="lang-tile-left">
                    <span class="lang-code-badge" aria-hidden="true">{lang.code.toUpperCase()}</span>
                    <span class="lang-tile-name">{getLanguageDisplayName(lang.code, locale)}</span>
                  </span>
                  <span class="lang-tile-mark" aria-hidden="true">
                    {selected && (
                      <svg width="11" height="11" viewBox="0 0 13 13" fill="none">
                        <path d="M2.5 6.75L5.25 9.5L10.5 3.75" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          {feedbackText && <p id="target-languages-feedback" class="inline-feedback is-warning" role="status">{feedbackText}</p>}
        </div>
      </div>
    </section>
  );
}
