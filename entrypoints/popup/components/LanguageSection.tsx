import { useState } from 'preact/hooks';
import { MAX_TARGET_LANGUAGES, SUPPORTED_LANGUAGES } from '@/lib/constants';
import { type Locale, getLanguageDisplayName, translate } from '@/lib/i18n';
import type { LanguageCode, SourceLanguage } from '@/lib/types';

export interface LanguageSectionProps {
  locale: Locale;
  sourceLanguage: SourceLanguage;
  targetLanguages: LanguageCode[];
  onChangeSourceLanguage: (sourceLanguage: SourceLanguage) => void;
  onChangeTargetLanguages: (targetLanguages: LanguageCode[]) => void;
}

/**
 * Renders source language selector and 1–3 interactive target language toggle pills.
 */
export function LanguageSection({
  locale,
  sourceLanguage,
  targetLanguages,
  onChangeSourceLanguage,
  onChangeTargetLanguages,
}: LanguageSectionProps) {
  const [targetFeedback, setTargetFeedback] = useState<'min' | 'max' | null>(null);

  const handleSourceChange = (event: Event) => {
    const value = (event.currentTarget as HTMLSelectElement).value as SourceLanguage;
    onChangeSourceLanguage(value);
  };

  const handleToggleTarget = (code: LanguageCode) => {
    const isSelected = targetLanguages.includes(code);

    if (isSelected) {
      if (targetLanguages.length <= 1) {
        setTargetFeedback('min');
        return;
      }
      setTargetFeedback(null);
      onChangeTargetLanguages(targetLanguages.filter((item) => item !== code));
      return;
    }

    if (targetLanguages.length >= MAX_TARGET_LANGUAGES) {
      setTargetFeedback('max');
      return;
    }

    setTargetFeedback(null);
    onChangeTargetLanguages([...targetLanguages, code]);
  };

  const atMax = targetLanguages.length >= MAX_TARGET_LANGUAGES;
  const feedbackText =
    targetFeedback === 'min'
      ? translate(locale, 'targetMinWarning')
      : targetFeedback === 'max'
        ? translate(locale, 'targetMaxWarning', MAX_TARGET_LANGUAGES)
        : null;

  return (
    <section class="settings-section" aria-labelledby="languages-heading">
      <div class="section-header">
        <h2 id="languages-heading" class="section-title">
          {translate(locale, 'languagesHeading')}
        </h2>
        <span
          class={`count-pill${atMax ? ' is-full' : ''}`}
          aria-label={translate(locale, 'targetCountAria', targetLanguages.length, MAX_TARGET_LANGUAGES)}
        >
          {translate(locale, 'targetCountActive', targetLanguages.length, MAX_TARGET_LANGUAGES)}
        </span>
      </div>

      <div class="tm-card">
        <div class="field-group">
          <label class="field-label" htmlFor="source-language">
            {translate(locale, 'sourceLanguage')}
          </label>
          <div class="select-wrap">
            <select
              id="source-language"
              class="select-input"
              value={sourceLanguage}
              onChange={handleSourceChange}
            >
              <option value="auto">{translate(locale, 'autoDetect')}</option>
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

        <div class="card-divider" />

        <div class="field-group">
          <div class="field-header">
            <span id="target-languages-label" class="field-label">
              {translate(locale, 'targetLanguages')}
            </span>
            <span class="field-submeta">{translate(locale, 'pickRange', MAX_TARGET_LANGUAGES)}</span>
          </div>

          <div
            class="lang-grid"
            role="group"
            aria-labelledby="target-languages-label"
            aria-describedby={feedbackText ? 'target-languages-feedback' : undefined}
          >
            {SUPPORTED_LANGUAGES.map((lang) => {
              const selected = targetLanguages.includes(lang.code);
              const muted = !selected && atMax;

              return (
                <button
                  key={lang.code}
                  type="button"
                  class={`lang-tile${selected ? ' is-selected' : ''}${muted ? ' is-capped' : ''}`}
                  aria-pressed={selected}
                  onClick={() => handleToggleTarget(lang.code)}
                >
                  <span class="lang-tile-left">
                    <span class="lang-code-badge" aria-hidden="true">
                      {lang.code.toUpperCase()}
                    </span>
                    <span class="lang-tile-name">{getLanguageDisplayName(lang.code, locale)}</span>
                  </span>
                  <span class="lang-tile-mark" aria-hidden="true">
                    {selected && (
                      <svg width="11" height="11" viewBox="0 0 13 13" fill="none">
                        <path
                          d="M2.5 6.75L5.25 9.5L10.5 3.75"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {feedbackText && (
            <p id="target-languages-feedback" class="inline-feedback is-warning" role="status">
              {feedbackText}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
