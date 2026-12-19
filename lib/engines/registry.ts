import { hasGoogleApiKey } from '@/lib/settings';
import type {
  ConnectionTestResult,
  Detector,
  EngineResolution,
  GoogleTranslateVariant,
  Reasoner,
  Settings,
} from '@/lib/types';
import { ChromeDetector, ChromeReasoner, ChromeTranslator, getBuiltInAiBrand } from './chrome';
import { GoogleDetector, GoogleTranslator } from './google';
import {
  LocalReasoner,
  LocalTranslator,
  assertLocalServerUrl,
  isLocalServerUrl,
  isTranslateGemmaModel,
  testConnectionViaBackground,
} from './local';

export interface ResolveEnginesOptions {
  detector?: Detector;
  chromeTranslator?: ChromeTranslator;
  chromeReasoner?: ChromeReasoner;
}

function buildLocalFallbackNotice(
  settings: Settings,
  connection: ConnectionTestResult,
): string {
  const builtInAiLabel = `${getBuiltInAiBrand().builtInLabel} AI`;
  const preferredModel = settings.localModel.trim();
  if (!isLocalServerUrl(settings.localServerUrl)) {
    return `Local server URL "${settings.localServerUrl}" is invalid (must be localhost or 127.0.0.1). Falling back to ${builtInAiLabel}.`;
  }
  if (!connection.reachable) {
    const detail = connection.error ? ` (${connection.error})` : '';
    return `Local server at ${settings.localServerUrl} is unreachable${detail}. Falling back to ${builtInAiLabel}.`;
  }
  if (preferredModel) {
    return `Local model "${preferredModel}" is not loaded on ${settings.localServerUrl}. Falling back to ${builtInAiLabel}.`;
  }
  return `No local model is loaded on ${settings.localServerUrl}. Falling back to ${builtInAiLabel}.`;
}

function selectLocalReasonerModel(
  models: ConnectionTestResult['models'],
  selectedModel: string,
): string | null {
  if (!isTranslateGemmaModel(selectedModel)) {
    return selectedModel;
  }
  const companion = models.find((m) => {
    const lower = m.id.toLowerCase();
    return !lower.includes('embed') && !isTranslateGemmaModel(m.id);
  });
  return companion?.id ?? null;
}

async function resolveChromeReasoner(chromeReasoner: ChromeReasoner): Promise<Reasoner | null> {
  try {
    const available = await chromeReasoner.isAvailable();
    return available ? chromeReasoner : null;
  } catch {
    return null;
  }
}

async function resolveEnginesInternal(
  settings: Settings,
  deps: {
    detector: Detector;
    googleDetector: Detector;
    chromeTranslator: ChromeTranslator;
    chromeReasoner: ChromeReasoner;
  },
): Promise<EngineResolution> {
  if (settings.engineMode === 'google') {
    const variant: GoogleTranslateVariant = (await hasGoogleApiKey()) ? 'cloud-v2' : 'free';
    return {
      requestedEngine: 'google',
      activeEngine: 'google',
      modelName: variant,
      detector: deps.googleDetector,
      translator: new GoogleTranslator({ variant }),
      reasoner: null,
    };
  }

  if (settings.engineMode === 'local') {
    const preferredModel = settings.localModel.trim() || undefined;
    const connection = await testConnectionViaBackground(settings.localServerUrl, preferredModel);

    if (
      connection.ok &&
      connection.reachable &&
      connection.modelLoaded &&
      connection.selectedModel
    ) {
      const serverUrl = assertLocalServerUrl(settings.localServerUrl);
      const modelName = connection.selectedModel;
      const reasonerModel = selectLocalReasonerModel(connection.models, modelName);
      const reasoner = reasonerModel
        ? new LocalReasoner({
            serverUrl,
            modelName: reasonerModel,
          })
        : await resolveChromeReasoner(deps.chromeReasoner);
      return {
        requestedEngine: 'local',
        activeEngine: 'local',
        modelName,
        detector: deps.detector,
        translator: new LocalTranslator({
          serverUrl,
          modelName,
        }),
        reasoner,
      };
    }

    const reasoner = await resolveChromeReasoner(deps.chromeReasoner);
    return {
      requestedEngine: 'local',
      activeEngine: 'chrome',
      fallbackNotice: buildLocalFallbackNotice(settings, connection),
      detector: deps.detector,
      translator: deps.chromeTranslator,
      reasoner,
    };
  }

  const reasoner = await resolveChromeReasoner(deps.chromeReasoner);
  return {
    requestedEngine: 'chrome',
    activeEngine: 'chrome',
    detector: deps.detector,
    translator: deps.chromeTranslator,
    reasoner,
  };
}

/**
 * Resolves the active detector, translator, and reasoner for a single request,
 * handling local server validation, model selection, and per-request fallback to Chrome AI.
 */
export async function resolveEngines(
  settings: Settings,
  options?: ResolveEnginesOptions,
): Promise<EngineResolution> {
  return resolveEnginesInternal(settings, {
    detector: options?.detector ?? new ChromeDetector(),
    googleDetector: options?.detector ?? new GoogleDetector(),
    chromeTranslator: options?.chromeTranslator ?? new ChromeTranslator(),
    chromeReasoner: options?.chromeReasoner ?? new ChromeReasoner(),
  });
}

/**
 * Stateful engine registry that reuses Chrome detector/translator/reasoner instances across
 * requests while resolving local vs Chrome engines per request.
 */
export class EngineRegistry {
  private readonly detector = new ChromeDetector();
  private readonly googleDetector = new GoogleDetector();
  private readonly chromeTranslator = new ChromeTranslator();
  private readonly chromeReasoner = new ChromeReasoner();

  async resolve(
    settings: Settings,
    options?: ResolveEnginesOptions,
  ): Promise<EngineResolution> {
    return resolveEnginesInternal(settings, {
      detector: options?.detector ?? this.detector,
      googleDetector: options?.detector ?? this.googleDetector,
      chromeTranslator: options?.chromeTranslator ?? this.chromeTranslator,
      chromeReasoner: options?.chromeReasoner ?? this.chromeReasoner,
    });
  }

  dispose(): void {
    this.chromeTranslator.dispose();
  }
}
