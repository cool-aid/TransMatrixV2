import { useState } from 'preact/hooks';
import { MAX_TARGET_LANGUAGES, SUPPORTED_LANGUAGES } from '@/lib/constants';
import type { LanguageCode, SourceLanguage } from '@/lib/types';

export interface LanguageSectionProps {
  sourceLanguage: SourceLanguage;
  targetLanguages: LanguageCode[];
  onChangeSourceLanguage: (sourceLanguage: SourceLanguage) => void;
  onChangeTargetLanguages: (targetLanguages: LanguageCode[]) => void;
}

/**
 * Renders source language selector and 1–3 interactive target language toggle pills.
 */
export function LanguageSection({
  sourceLanguage,
  targetLanguages,
  onChangeSourceLanguage,
  onChangeTargetLanguages,
}: LanguageSectionProps) {
  const [targetFeedback, setTargetFeedback] = useState<string | null>(null);

  const handleSourceChange = (event: Event) => {
    const value = (event.currentTarget as HTMLSelectElement).value as SourceLanguage;
    onChangeSourceLanguage(value);
  };

  const handleToggleTarget = (code: LanguageCode) => {
    const isSelected = targetLanguages.includes(code);

    if (isSelected) {
      if (targetLanguages.length <= 1) {
        setTargetFeedback('Select at least 1 target language.');
        return;
      }
      setTargetFeedback(null);
      onChangeTargetLanguages(targetLanguages.filter((item) => item !== code));
      return;
    }

    if (targetLanguages.length >= MAX_TARGET_LANGUAGES) {
      setTargetFeedback(`You can select up to ${MAX_TARGET_LANGUAGES} target languages.`);
      return;
    }

    setTargetFeedback(null);
    onChangeTargetLanguages([...targetLanguages, code]);
  };

  const atMax = targetLanguages.length >= MAX_TARGET_LANGUAGES;

  return (
    <section class="card" aria-labelledby="languages-heading">
      <h2 id="languages-heading" class="section-title">
        Languages
      </h2>

      <div class="field-group">
        <label class="field-label" htmlFor="source-language">
          Source language
        </label>
        <select
          id="source-language"
          class="select-input"
          value={sourceLanguage}
          onChange={handleSourceChange}
        >
          <option value="auto">Auto Detect</option>
          {SUPPORTED_LANGUAGES.map((lang) => (
            <option key={lang.code} value={lang.code}>
              {lang.name}
            </option>
          ))}
        </select>
      </div>

      <div class="field-group">
        <div class="field-header">
          <span id="target-languages-label" class="field-label">
            Target languages
          </span>
          <span class="count-badge" aria-label={`${targetLanguages.length} of ${MAX_TARGET_LANGUAGES} selected`}>
            {targetLanguages.length} / {MAX_TARGET_LANGUAGES}
          </span>
        </div>

        <div
          class="pill-grid"
          role="group"
          aria-labelledby="target-languages-label"
          aria-describedby={targetFeedback ? 'target-languages-feedback' : undefined}
        >
          {SUPPORTED_LANGUAGES.map((lang) => {
            const selected = targetLanguages.includes(lang.code);
            const muted = !selected && atMax;

            return (
              <button
                key={lang.code}
                type="button"
                class={`lang-pill${selected ? ' is-selected' : ''}${muted ? ' is-capped' : ''}`}
                aria-pressed={selected}
                onClick={() => handleToggleTarget(lang.code)}
              >
                <span class="lang-pill-check" aria-hidden="true">
                  {selected ? '✓' : '+'}
                </span>
                <span>{lang.name}</span>
              </button>
            );
          })}
        </div>

        {targetFeedback && (
          <p id="target-languages-feedback" class="inline-feedback is-warning" role="status">
            {targetFeedback}
          </p>
        )}
      </div>
    </section>
  );
}
