import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import { render, screen } from '@testing-library/preact';
import {
  CONTEXT_MENU_ID,
  DEFAULT_LOCAL_SERVER_URL,
  DEFAULT_MODEL_MATCH,
  DEFAULT_SETTINGS,
  MAX_SELECTION_LENGTH,
  MAX_TARGET_LANGUAGES,
  SUPPORTED_LANGUAGES,
  SUPPORTED_LANGUAGE_CODES,
  V1_STORAGE_KEYS,
} from '@/lib/constants';
import { LOCAL_STREAM_PORT } from '@/lib/messaging/protocol';
import type { Settings } from '@/lib/types';

describe('TransMatrix v2 scaffold smoke tests', () => {
  it('defines expected language and engine constants', () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(10);
    expect(SUPPORTED_LANGUAGE_CODES).toHaveLength(10);
    expect(SUPPORTED_LANGUAGES.map((l) => l.code)).toEqual([...SUPPORTED_LANGUAGE_CODES]);
    expect(MAX_TARGET_LANGUAGES).toBe(3);
    expect(MAX_SELECTION_LENGTH).toBe(2000);
    expect(DEFAULT_LOCAL_SERVER_URL).toBe('http://localhost:1234/v1');
    expect(DEFAULT_MODEL_MATCH).toBe('qwen3.5-4b');
    expect(CONTEXT_MENU_ID).toBe('transmatrix-translate-selection');
    expect(LOCAL_STREAM_PORT).toBe('transmatrix-local-stream');
    expect(V1_STORAGE_KEYS).toEqual({
      SOURCE_LANGUAGE: 'sourceLanguage',
      TARGET_LANGUAGES: 'targetLanguages',
    });
  });

  it('provides valid default settings', () => {
    const defaults: Settings = DEFAULT_SETTINGS;
    expect(defaults.sourceLanguage).toBe('auto');
    expect(defaults.targetLanguages).toEqual(['zh', 'ja', 'ko']);
    expect(defaults.engineMode).toBe('chrome');
    expect(defaults.thinkingMode).toBe('grammar-only');
    expect(defaults.grammarEnabled).toBe(false);
    expect(defaults.localServerUrl).toBe(DEFAULT_LOCAL_SERVER_URL);
  });

  it('renders Preact components in happy-dom', () => {
    function SampleBadge({ label }: { label: string }) {
      return h('span', { 'data-testid': 'badge' }, label);
    }

    render(h(SampleBadge, { label: 'TransMatrix v2' }));
    expect(screen.getByTestId('badge').textContent).toBe('TransMatrix v2');
  });
});
