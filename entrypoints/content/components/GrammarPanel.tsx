import { type Locale, resolveLocale, translate } from '@/lib/i18n';
import type { RowGrammarState } from '@/lib/types';

export interface GrammarPanelProps {
  locale?: Locale;
  languageName: string;
  grammar: RowGrammarState;
  collapsed: boolean;
  onExplain: () => void;
  onToggleCollapse: () => void;
}

export function GrammarPanel({ locale, languageName, grammar, collapsed, onExplain, onToggleCollapse }: GrammarPanelProps) {
  const activeLocale = locale ?? resolveLocale('auto');
  if (grammar.status === 'idle') {
    return (
      <div class="tm-grammar-actions">
        <button type="button" class="tm-grammar-btn" onClick={onExplain} aria-label={translate(activeLocale, 'explainGrammarAria', languageName)}>
          {translate(activeLocale, 'explainGrammar')}
        </button>
      </div>
    );
  }
  if (grammar.status === 'loading' || grammar.status === 'thinking') {
    return (
      <div class="tm-grammar-panel" role="status" aria-live="polite">
        <span class="tm-status-indicator">
          <span class="tm-pulse-dot" aria-hidden="true" />
          {translate(activeLocale, grammar.status === 'thinking' ? 'thinking' : 'analyzingGrammar')}
        </span>
      </div>
    );
  }
  if (grammar.status === 'error') {
    return (
      <div class="tm-grammar-panel is-error" role="alert">
        <span class="tm-grammar-error-text">{grammar.error ?? translate(activeLocale, 'grammarFailed')}</span>
        <button type="button" class="tm-grammar-retry-btn" onClick={onExplain}>{translate(activeLocale, 'retry')}</button>
      </div>
    );
  }
  return (
    <div class="tm-grammar-panel">
      <div class="tm-grammar-header">
        <span class="tm-grammar-heading">{translate(activeLocale, 'grammarBreakdown')}</span>
        <button type="button" class="tm-grammar-toggle-btn" onClick={onToggleCollapse} aria-expanded={!collapsed}>
          {translate(activeLocale, collapsed ? 'showGrammar' : 'hideGrammar')}
        </button>
      </div>
      {!collapsed && (
        <ul class="tm-grammar-list">
          {(grammar.data?.points ?? []).map((point, i) => (
            <li key={`${point.title}-${i}`} class="tm-grammar-point">
              <div class="tm-grammar-point-title">{point.title}</div>
              <p class="tm-grammar-point-explanation">{point.explanation}</p>
              {point.examples.length > 0 && (
                <ul class="tm-grammar-examples">
                  {point.examples.map((ex, j) => (
                    <li key={j} class="tm-grammar-example">
                      <span class="tm-grammar-example-sentence">{ex.sentence}</span>
                      {ex.translation && <span class="tm-grammar-example-translation">{ex.translation}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
