import type { LanguageCode, RowGrammarState } from '@/lib/types';

export interface GrammarPanelProps {
  targetLanguage: LanguageCode;
  languageName: string;
  grammar: RowGrammarState;
  collapsed: boolean;
  onExplain: (targetLanguage: LanguageCode) => void;
  onToggleCollapse: (targetLanguage: LanguageCode) => void;
}

/**
 * Renders the on-demand "Explain grammar" trigger, loading/thinking indicators,
 * collapsible grammar points with examples, and retry support for a target row.
 */
export function GrammarPanel({
  targetLanguage,
  languageName,
  grammar,
  collapsed,
  onExplain,
  onToggleCollapse,
}: GrammarPanelProps) {
  if (grammar.status === 'idle') {
    return (
      <div class="tm-grammar-actions">
        <button
          type="button"
          class="tm-grammar-btn"
          onClick={() => onExplain(targetLanguage)}
          aria-label={`Explain grammar for ${languageName}`}
        >
          Explain grammar
        </button>
      </div>
    );
  }

  if (grammar.status === 'loading' || grammar.status === 'thinking') {
    return (
      <div class="tm-grammar-panel" role="status" aria-live="polite">
        <span class="tm-status-indicator">
          <span class="tm-pulse-dot" aria-hidden="true" />
          {grammar.status === 'thinking' ? 'Thinking…' : 'Analyzing grammar…'}
        </span>
      </div>
    );
  }

  if (grammar.status === 'error') {
    return (
      <div class="tm-grammar-panel is-error" role="alert">
        <span class="tm-grammar-error-text">
          {grammar.error ?? 'Failed to explain grammar.'}
        </span>
        <button
          type="button"
          class="tm-grammar-retry-btn"
          onClick={() => onExplain(targetLanguage)}
        >
          Retry
        </button>
      </div>
    );
  }

  const points = grammar.data?.points ?? [];

  return (
    <div class="tm-grammar-panel">
      <div class="tm-grammar-header">
        <span class="tm-grammar-heading">Grammar breakdown</span>
        <button
          type="button"
          class="tm-grammar-toggle-btn"
          onClick={() => onToggleCollapse(targetLanguage)}
          aria-expanded={!collapsed}
        >
          {collapsed ? 'Show grammar' : 'Hide grammar'}
        </button>
      </div>

      {!collapsed && (
        <ul class="tm-grammar-list">
          {points.map((point, index) => (
            <li key={`${point.title}-${index}`} class="tm-grammar-point">
              <div class="tm-grammar-point-title">{point.title}</div>
              <p class="tm-grammar-point-explanation">{point.explanation}</p>
              {point.examples.length > 0 && (
                <ul class="tm-grammar-examples">
                  {point.examples.map((example, exIdx) => (
                    <li key={exIdx} class="tm-grammar-example">
                      <span class="tm-grammar-example-sentence">{example.sentence}</span>
                      {example.translation && (
                        <span class="tm-grammar-example-translation">
                          {example.translation}
                        </span>
                      )}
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
