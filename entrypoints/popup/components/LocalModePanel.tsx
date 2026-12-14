import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { listModelsViaBackground, selectDefaultModel, testConnectionViaBackground } from '@/lib/engines/local';
import { isValidLocalServerUrl, normalizeLocalServerUrl } from '@/lib/settings';
import type { ConnectionTestResult, LocalModelInfo, ThinkingMode } from '@/lib/types';

export interface LocalModePanelProps {
  serverUrl: string;
  localModel: string;
  thinkingMode: ThinkingMode;
  onSaveServerUrl: (serverUrl: string) => void;
  onSelectModel: (model: string) => void;
  onSelectThinkingMode: (thinkingMode: ThinkingMode) => void;
}

const LOCALHOST_ERROR_MESSAGE = 'Server address must use localhost or 127.0.0.1';

const THINKING_OPTIONS: ReadonlyArray<{
  value: ThinkingMode;
  label: string;
  hint: string;
}> = [
  {
    value: 'off',
    label: 'Off',
    hint: 'Never thinks before answering. Fastest responses.',
  },
  {
    value: 'grammar-only',
    label: 'Grammar only',
    hint: 'Thinks only for grammar explanations (default).',
  },
  {
    value: 'always',
    label: 'Always',
    hint: 'Thinks for translations, word matching, and grammar. Slower, best for idioms.',
  },
];

/**
 * Renders LM Studio / OpenAI-compatible local server configuration controls:
 * URL validation, model discovery & selection, connection test, and Qwen thinking mode.
 */
export function LocalModePanel({
  serverUrl,
  localModel,
  thinkingMode,
  onSaveServerUrl,
  onSelectModel,
  onSelectThinkingMode,
}: LocalModePanelProps) {
  const [urlInput, setUrlInput] = useState(serverUrl);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [models, setModels] = useState<LocalModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [hasFetchedModels, setHasFetchedModels] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionResult, setConnectionResult] = useState<ConnectionTestResult | null>(null);

  const localModelRef = useRef(localModel);
  localModelRef.current = localModel;

  const urlInputRef = useRef(urlInput);
  urlInputRef.current = urlInput;

  const lastFetchedUrlRef = useRef<string | null>(null);
  const fetchSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Sync external storage updates into the input when the current input is not in an invalid draft state.
  useEffect(() => {
    if (isValidLocalServerUrl(urlInputRef.current)) {
      const normalizedDraft = normalizeLocalServerUrl(urlInputRef.current);
      if (normalizedDraft !== serverUrl) {
        setUrlInput(serverUrl);
        setUrlError(null);
      }
    }
  }, [serverUrl]);

  const fetchModels = useCallback(
    async (targetUrl: string) => {
      const seq = ++fetchSeqRef.current;
      lastFetchedUrlRef.current = targetUrl;
      setModelsLoading(true);
      setModelsError(null);

      try {
        const fetched = await listModelsViaBackground(targetUrl);
        if (!mountedRef.current || seq !== fetchSeqRef.current) {
          return;
        }

        setModels(fetched);
        setHasFetchedModels(true);
        setModelsLoading(false);

        if (!localModelRef.current && fetched.length > 0) {
          const autoSelected = selectDefaultModel(fetched);
          if (autoSelected) {
            onSelectModel(autoSelected);
          }
        }
      } catch (err) {
        if (!mountedRef.current || seq !== fetchSeqRef.current) {
          return;
        }

        setModels([]);
        setHasFetchedModels(true);
        setModelsLoading(false);
        setModelsError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not reach local server to list loaded models.',
        );
      }
    },
    [onSelectModel],
  );

  useEffect(() => {
    if (!isValidLocalServerUrl(serverUrl)) {
      return;
    }
    const normalized = normalizeLocalServerUrl(serverUrl);
    if (lastFetchedUrlRef.current !== normalized) {
      void fetchModels(normalized);
    }
  }, [serverUrl, fetchModels]);

  const handleUrlUpdate = (event: Event) => {
    const nextValue = (event.currentTarget as HTMLInputElement).value;
    if (nextValue === urlInputRef.current) {
      return;
    }

    setUrlInput(nextValue);
    setConnectionResult(null);

    if (!isValidLocalServerUrl(nextValue)) {
      setUrlError(LOCALHOST_ERROR_MESSAGE);
      return;
    }

    setUrlError(null);
    const normalized = normalizeLocalServerUrl(nextValue);

    if (normalized !== serverUrl) {
      onSaveServerUrl(normalized);
    } else if (lastFetchedUrlRef.current !== normalized) {
      void fetchModels(normalized);
    }
  };

  const handleRefreshModels = () => {
    if (!isValidLocalServerUrl(urlInput)) {
      setUrlError(LOCALHOST_ERROR_MESSAGE);
      return;
    }
    setUrlError(null);
    setConnectionResult(null);
    const normalized = normalizeLocalServerUrl(urlInput);
    void fetchModels(normalized);
  };

  const handleModelChange = (event: Event) => {
    const nextModel = (event.currentTarget as HTMLSelectElement).value;
    setConnectionResult(null);
    onSelectModel(nextModel);
  };

  const handleTestConnection = async () => {
    if (!isValidLocalServerUrl(urlInput)) {
      setUrlError(LOCALHOST_ERROR_MESSAGE);
      setConnectionResult(null);
      return;
    }

    setUrlError(null);
    const normalized = normalizeLocalServerUrl(urlInput);
    setTestingConnection(true);

    try {
      const result = await testConnectionViaBackground(normalized, localModel || undefined);
      if (!mountedRef.current) {
        return;
      }

      setConnectionResult(result);
      if (result.models.length > 0) {
        setModels(result.models);
        setModelsError(null);
        setHasFetchedModels(true);
      }
      if (!localModelRef.current && result.selectedModel) {
        onSelectModel(result.selectedModel);
      }
    } finally {
      if (mountedRef.current) {
        setTestingConnection(false);
      }
    }
  };

  const urlValid = !urlError && isValidLocalServerUrl(urlInput);
  const savedModelMissingFromList =
    localModel.length > 0 && !models.some((model) => model.id === localModel);

  return (
    <div class="local-panel" aria-label="Local mode configuration">
      <div class="field-group">
        <label class="field-label" htmlFor="local-server-url">
          Local Server URL
        </label>
        <input
          id="local-server-url"
          type="url"
          class={`text-input${urlError ? ' is-invalid' : ''}`}
          value={urlInput}
          placeholder="http://localhost:1234/v1"
          spellcheck={false}
          aria-invalid={urlError ? 'true' : 'false'}
          aria-describedby={urlError ? 'local-url-error' : 'local-url-hint'}
          onInput={handleUrlUpdate}
          onChange={handleUrlUpdate}
        />
        {urlError ? (
          <p id="local-url-error" class="inline-feedback is-error" role="alert">
            {urlError}
          </p>
        ) : (
          <p id="local-url-hint" class="field-hint">
            Requests stay on-device via localhost or 127.0.0.1.
          </p>
        )}
      </div>

      <div class="field-group">
        <div class="field-header">
          <label class="field-label" htmlFor="local-model-select">
            Loaded Model
          </label>
          <button
            type="button"
            class="secondary-btn is-compact"
            onClick={handleRefreshModels}
            disabled={!urlValid || modelsLoading}
          >
            {modelsLoading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        <select
          id="local-model-select"
          class="select-input"
          value={localModel}
          disabled={!urlValid || (modelsLoading && models.length === 0)}
          aria-describedby="local-model-status"
          onChange={handleModelChange}
        >
          {models.length === 0 ? (
            localModel ? (
              <option value={localModel}>{localModel} (not loaded)</option>
            ) : (
              <option value="">
                {modelsLoading ? 'Loading models…' : 'No models loaded'}
              </option>
            )
          ) : (
            <>
              {savedModelMissingFromList && (
                <option value={localModel}>{localModel} (not loaded)</option>
              )}
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.id}
                </option>
              ))}
            </>
          )}
        </select>

        {modelsError ? (
          <p id="local-model-status" class="inline-feedback is-error" role="status">
            {modelsError}
          </p>
        ) : hasFetchedModels && !modelsLoading && models.length === 0 ? (
          <p id="local-model-status" class="inline-feedback is-warning" role="status">
            No models loaded in LM Studio. Load a model and click Refresh.
          </p>
        ) : (
          <span id="local-model-status" class="sr-only">
            {models.length} local model{models.length === 1 ? '' : 's'} available.
          </span>
        )}
      </div>

      <div class="connection-row">
        <button
          type="button"
          class="secondary-btn"
          onClick={handleTestConnection}
          disabled={testingConnection}
        >
          {testingConnection ? 'Testing…' : 'Test connection'}
        </button>
      </div>

      {connectionResult && (
        <p
          class={`inline-feedback ${
            connectionResult.ok && connectionResult.modelLoaded
              ? 'is-success'
              : connectionResult.reachable
                ? 'is-warning'
                : 'is-error'
          }`}
          role="status"
        >
          {connectionResult.ok && connectionResult.modelLoaded
            ? `Connected — ${connectionResult.selectedModel} is loaded and ready.`
            : connectionResult.reachable
              ? (connectionResult.error ??
                'Server reachable, but the selected model is not loaded.')
              : (connectionResult.error ?? 'Could not reach local server.')}
        </p>
      )}

      <div class="field-group">
        <span id="thinking-mode-label" class="field-label">
          Qwen Thinking Mode
        </span>
        <div class="segmented-control" role="radiogroup" aria-labelledby="thinking-mode-label">
          {THINKING_OPTIONS.map((option) => {
            const active = thinkingMode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                class={`segmented-btn${active ? ' is-active' : ''}`}
                onClick={() => onSelectThinkingMode(option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <ul class="thinking-hints">
          {THINKING_OPTIONS.map((option) => (
            <li
              key={option.value}
              class={thinkingMode === option.value ? 'is-current' : undefined}
            >
              <strong>{option.label}:</strong> {option.hint}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
