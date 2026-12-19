import { useEffect, useRef, useState } from 'preact/hooks';
import { testGoogleConnectionViaBackground } from '@/lib/engines/google';
import { clearGoogleApiKey, getGoogleApiKey, setGoogleApiKey } from '@/lib/settings';
import type { GoogleConnectionTestResult } from '@/lib/types';

function formatVariantLabel(variant: GoogleConnectionTestResult['variant']): string {
  return variant === 'cloud-v2' ? 'Cloud API v2' : 'Free endpoint';
}

/**
 * Renders Google Translate configuration controls:
 * active backend badge, device-local Cloud API v2 key input with show/hide toggle,
 * explicit Save / Clear actions, and background connection test.
 */
export function GoogleModePanel() {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [loadingKey, setLoadingKey] = useState(true);
  const [showApiKey, setShowApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const [connectionResult, setConnectionResult] = useState<GoogleConnectionTestResult | null>(null);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    void getGoogleApiKey()
      .then((key) => {
        if (!mountedRef.current) {
          return;
        }
        setApiKeyInput(key);
        setHasSavedKey(key.length > 0);
        setLoadingKey(false);
      })
      .catch(() => {
        if (!mountedRef.current) {
          return;
        }
        setLoadingKey(false);
      });

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    setSaving(true);
    setKeyFeedback(null);
    setConnectionResult(null);

    try {
      await setGoogleApiKey(trimmed);
      if (!mountedRef.current) {
        return;
      }
      setApiKeyInput(trimmed);
      setHasSavedKey(trimmed.length > 0);
      setKeyFeedback({
        kind: 'success',
        message:
          trimmed.length > 0
            ? 'API key saved locally on this device.'
            : 'Using the free Google Translate endpoint.',
      });
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setKeyFeedback({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : 'Failed to save API key locally.',
      });
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    setKeyFeedback(null);
    setConnectionResult(null);

    try {
      await clearGoogleApiKey();
      if (!mountedRef.current) {
        return;
      }
      setApiKeyInput('');
      setHasSavedKey(false);
      setKeyFeedback({
        kind: 'success',
        message: 'API key cleared. Reverted to Free endpoint.',
      });
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setKeyFeedback({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : 'Failed to clear API key.',
      });
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    setConnectionResult(null);

    try {
      const result = await testGoogleConnectionViaBackground();
      if (!mountedRef.current) {
        return;
      }
      setConnectionResult(result);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setConnectionResult({
        ok: false,
        reachable: false,
        variant: hasSavedKey ? 'cloud-v2' : 'free',
        error:
          err instanceof Error && err.message
            ? err.message
            : 'Could not reach Google Translate.',
      });
    } finally {
      if (mountedRef.current) {
        setTestingConnection(false);
      }
    }
  };

  const modeLabel = hasSavedKey ? 'Cloud API v2' : 'Free endpoint';

  return (
    <div class="tm-card google-panel" aria-label="Google Translate configuration">
      <div class="engine-info-header">
        <span class={`engine-badge${hasSavedKey ? ' is-cloud' : ''}`} role="status">
          {modeLabel}
        </span>
        <span class="engine-info-title">Fast cloud translation</span>
      </div>

      <p class="field-hint">
        Translates in parallel with no local model needed. Grammar explanations and phrase matching
        are disabled in this mode.
      </p>

      <div class="card-divider" />

      <div class="field-group">
        <label class="field-label" htmlFor="google-api-key">
          Google Cloud API Key
        </label>
        <div class="password-input-wrap">
          <input
            id="google-api-key"
            type={showApiKey ? 'text' : 'password'}
            class="text-input text-input-mono"
            value={apiKeyInput}
            placeholder="Optional — leave empty for free endpoint"
            autoComplete="off"
            spellcheck={false}
            disabled={loadingKey || saving}
            aria-describedby="google-api-key-hint"
            onInput={(event) => {
              setApiKeyInput((event.currentTarget as HTMLInputElement).value);
              setKeyFeedback(null);
            }}
          />
          <button
            type="button"
            class="secondary-btn is-compact password-toggle-btn"
            aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
            aria-pressed={showApiKey}
            onClick={() => setShowApiKey((prev) => !prev)}
          >
            {showApiKey ? 'Hide' : 'Show'}
          </button>
        </div>
        <p id="google-api-key-hint" class="field-hint">
          Stored locally on this device only (never synced).
        </p>

        <div class="google-key-actions">
          <button
            type="button"
            class="primary-btn is-compact"
            onClick={handleSaveKey}
            disabled={loadingKey || saving}
          >
            Save
          </button>
          <button
            type="button"
            class="secondary-btn is-compact"
            onClick={handleClearKey}
            disabled={loadingKey || saving || (!hasSavedKey && apiKeyInput.length === 0)}
          >
            Clear
          </button>
        </div>

        {keyFeedback && (
          <p
            class={`inline-feedback ${keyFeedback.kind === 'success' ? 'is-success' : 'is-error'}`}
            role="status"
          >
            {keyFeedback.message}
          </p>
        )}
      </div>

      <div class="connection-row">
        <button
          type="button"
          class="secondary-btn connection-btn"
          onClick={handleTestConnection}
          disabled={loadingKey || saving || testingConnection}
        >
          {testingConnection ? 'Testing…' : 'Test connection'}
        </button>
      </div>

      {connectionResult && (
        <p
          class={`inline-feedback ${connectionResult.ok ? 'is-success' : 'is-error'}`}
          role="status"
        >
          {connectionResult.ok
            ? `Connected — ${formatVariantLabel(connectionResult.variant)} is reachable and ready.`
            : `${formatVariantLabel(connectionResult.variant)}: ${
                connectionResult.error ?? 'Could not reach Google Translate.'
              }`}
        </p>
      )}
    </div>
  );
}
