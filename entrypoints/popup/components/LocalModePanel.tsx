import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { listModelsViaBackground, selectDefaultModel, testConnectionViaBackground } from '@/lib/engines/local';
import { type Locale, translate } from '@/lib/i18n';
import { isValidLocalServerUrl, normalizeLocalServerUrl } from '@/lib/settings';
import type { ConnectionTestResult, LocalModelInfo } from '@/lib/types';

export interface LocalModePanelProps {
  locale: Locale;
  serverUrl: string;
  localModel: string;
  onSaveServerUrl: (serverUrl: string) => void;
  onSelectModel: (model: string) => void;
}

function formatConnectionMessage(locale: Locale, result: ConnectionTestResult): string {
  if (result.ok && result.modelLoaded) {
    return translate(locale, 'connectedReady', result.selectedModel ?? '');
  }
  if (result.reachable) {
    const notLoadedMatch = result.error?.match(/^Model "(.+)" is not loaded on the local server\.$/);
    if (notLoadedMatch?.[1]) {
      return translate(locale, 'modelNotLoadedOnServer', notLoadedMatch[1]);
    }
    if (result.error === 'No models are currently loaded on the local server.') {
      return translate(locale, 'noModelsOnServer');
    }
    return result.error ?? translate(locale, 'serverReachableModelNotLoaded');
  }
  return result.error
    ? translate(locale, 'couldNotReachServerDetail', result.error)
    : translate(locale, 'couldNotReachServer');
}

/**
 * Renders OpenAI-compatible local server configuration controls:
 * URL validation, setup instructions, model discovery & selection, and connection test.
 */
export function LocalModePanel({
  locale,
  serverUrl,
  localModel,
  onSaveServerUrl,
  onSelectModel,
}: LocalModePanelProps) {
  const [urlInput, setUrlInput] = useState(serverUrl);
  const [hasUrlError, setHasUrlError] = useState(false);
  const [models, setModels] = useState<LocalModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [hasFetchedModels, setHasFetchedModels] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionResult, setConnectionResult] = useState<ConnectionTestResult | null>(null);
  const [setupInfoHover, setSetupInfoHover] = useState(false);
  const [setupInfoPinned, setSetupInfoPinned] = useState(false);
  const setupInfoOpen = setupInfoHover || setupInfoPinned;
  const setupInfoWrapRef = useRef<HTMLDivElement>(null);

  const urlError = hasUrlError ? translate(locale, 'localUrlError') : null;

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

  useEffect(() => {
    if (!setupInfoOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (
        setupInfoWrapRef.current &&
        !setupInfoWrapRef.current.contains(event.target as Node)
      ) {
        setSetupInfoPinned(false);
        setSetupInfoHover(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSetupInfoPinned(false);
        setSetupInfoHover(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [setupInfoOpen]);

  const handleToggleSetupInfo = () => {
    if (setupInfoPinned) {
      setSetupInfoPinned(false);
      setSetupInfoHover(false);
    } else {
      setSetupInfoPinned(true);
    }
  };

  // Sync external storage updates into the input when the current input is not in an invalid draft state.
  useEffect(() => {
    if (isValidLocalServerUrl(urlInputRef.current)) {
      const normalizedDraft = normalizeLocalServerUrl(urlInputRef.current);
      if (normalizedDraft !== serverUrl) {
        setUrlInput(serverUrl);
        setHasUrlError(false);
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
            : translate(locale, 'listModelsFailed'),
        );
      }
    },
    [locale, onSelectModel],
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
      setHasUrlError(true);
      return;
    }

    setHasUrlError(false);
    const normalized = normalizeLocalServerUrl(nextValue);

    if (normalized !== serverUrl) {
      onSaveServerUrl(normalized);
    } else if (lastFetchedUrlRef.current !== normalized) {
      void fetchModels(normalized);
    }
  };

  const handleRefreshModels = () => {
    if (!isValidLocalServerUrl(urlInput)) {
      setHasUrlError(true);
      return;
    }
    setHasUrlError(false);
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
      setHasUrlError(true);
      setConnectionResult(null);
      return;
    }

    setHasUrlError(false);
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
    <div class="tm-card local-panel" aria-label={translate(locale, 'localPanelAria')}>
      <div class="field-group">
        <div
          class="local-url-header-wrap"
          ref={setupInfoWrapRef}
          onMouseLeave={() => setSetupInfoHover(false)}
        >
          <div class="field-label-row">
            <label class="field-label" htmlFor="local-server-url">
              {translate(locale, 'localServerUrl')}
            </label>
            <button
              type="button"
              class={`info-icon-btn${setupInfoOpen ? ' is-open' : ''}`}
              aria-label={translate(locale, 'localSetupInfoAria')}
              aria-expanded={setupInfoOpen}
              aria-controls="local-setup-popover"
              onMouseEnter={() => setSetupInfoHover(true)}
              onClick={handleToggleSetupInfo}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.35" />
                <path
                  d="M8 7.25v3.5"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
                <circle cx="8" cy="4.75" r="0.85" fill="currentColor" />
              </svg>
            </button>
          </div>

          {setupInfoOpen && (
            <div
              id="local-setup-popover"
              class="setup-popover"
              role="region"
              aria-label={translate(locale, 'localSetupTitle')}
              onMouseEnter={() => setSetupInfoHover(true)}
            >
              <div class="setup-popover-title">{translate(locale, 'localSetupTitle')}</div>
              <p class="setup-popover-intro">{translate(locale, 'localSetupIntro')}</p>
              <ul class="setup-popover-list">
                <li class="setup-popover-item">
                  <div class="setup-server-head">
                    <span class="setup-server-name">
                      <a
                        class="setup-server-link"
                        href="https://lmstudio.ai/"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        LM Studio
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path
                            d="M3.5 8.5L8.5 3.5M4.5 3.5H8.5V7.5"
                            stroke="currentColor"
                            stroke-width="1.4"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      </a>
                    </span>
                    <code class="setup-server-url">http://localhost:1234/v1</code>
                  </div>
                  <span class="setup-server-tip">{translate(locale, 'localSetupLmStudioTip')}</span>
                </li>
                <li class="setup-popover-item">
                  <div class="setup-server-head">
                    <span class="setup-server-name">
                      <a
                        class="setup-server-link"
                        href="https://ollama.com/download"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Ollama
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path
                            d="M3.5 8.5L8.5 3.5M4.5 3.5H8.5V7.5"
                            stroke="currentColor"
                            stroke-width="1.4"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      </a>
                    </span>
                    <code class="setup-server-url">http://localhost:11434/v1</code>
                  </div>
                  <span class="setup-server-tip">{translate(locale, 'localSetupOllamaTip')}</span>
                </li>
                <li class="setup-popover-item">
                  <div class="setup-server-head">
                    <span class="setup-server-name">
                      <a
                        class="setup-server-link"
                        href="https://github.com/ggml-org/llama.cpp"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        llama.cpp
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path
                            d="M3.5 8.5L8.5 3.5M4.5 3.5H8.5V7.5"
                            stroke="currentColor"
                            stroke-width="1.4"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      </a>
                      <span class="setup-server-suffix"> / {translate(locale, 'localSetupOthers')}</span>
                    </span>
                    <code class="setup-server-url">http://localhost:8080/v1</code>
                  </div>
                  <span class="setup-server-tip">{translate(locale, 'localSetupOtherTip')}</span>
                </li>
              </ul>
              <p class="setup-popover-footer">{translate(locale, 'localSetupFooter')}</p>
            </div>
          )}
        </div>
        <input
          id="local-server-url"
          type="url"
          class={`text-input text-input-mono${urlError ? ' is-invalid' : ''}`}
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
            {translate(locale, 'localUrlHint')}
          </p>
        )}
      </div>

      <div class="card-divider" />

      <div class="field-group">
        <div class="field-header">
          <label class="field-label" htmlFor="local-model-select">
            {translate(locale, 'loadedModel')}
          </label>
          <button
            type="button"
            class="secondary-btn is-compact"
            onClick={handleRefreshModels}
            disabled={!urlValid || modelsLoading}
          >
            {modelsLoading ? translate(locale, 'refreshing') : translate(locale, 'refresh')}
          </button>
        </div>

        <div class="select-wrap">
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
                <option value={localModel}>{translate(locale, 'modelNotLoadedOption', localModel)}</option>
              ) : (
                <option value="">
                  {modelsLoading ? translate(locale, 'loadingModels') : translate(locale, 'noModelsLoaded')}
                </option>
              )
            ) : (
              <>
                {savedModelMissingFromList && (
                  <option value={localModel}>{translate(locale, 'modelNotLoadedOption', localModel)}</option>
                )}
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.id}
                  </option>
                ))}
              </>
            )}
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

        {modelsError ? (
          <p id="local-model-status" class="inline-feedback is-error" role="status">
            {modelsError}
          </p>
        ) : hasFetchedModels && !modelsLoading && models.length === 0 ? (
          <p id="local-model-status" class="inline-feedback is-warning" role="status">
            {translate(locale, 'noModelsOnServerRefresh')}
          </p>
        ) : (
          <span id="local-model-status" class="sr-only">
            {translate(locale, 'modelsAvailable', models.length)}
          </span>
        )}
      </div>

      <div class="connection-row">
        <button
          type="button"
          class="secondary-btn connection-btn"
          onClick={handleTestConnection}
          disabled={testingConnection}
        >
          {testingConnection ? translate(locale, 'testingConnection') : translate(locale, 'testConnection')}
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
          {formatConnectionMessage(locale, connectionResult)}
        </p>
      )}
    </div>
  );
}
