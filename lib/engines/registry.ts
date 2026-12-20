import { resolveLocale, translate } from '@/lib/i18n';
import type {
  ConnectionTestResult,
  Detector,
  EngineResolution,
  Reasoner,
  Settings,
} from '@/lib/types';
import { ChromeDetector, ChromeReasoner, ChromeTranslator } from './chrome';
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
  const locale = resolveLocale(settings.uiLanguage);
  const builtInLabel = translate(locale, 'engineChrome');
  const preferredModel = settings.localModel.trim();
  if (!isLocalServerUrl(settings.localServerUrl)) {
    return translate(locale, 'fallbackInvalidUrl', settings.localServerUrl, builtInLabel);
  }
  if (!connection.reachable) {
    if (connection.error) {
      return translate(
        locale,
        'fallbackUnreachableDetail',
        settings.localServerUrl,
        connection.error,
        builtInLabel,
      );
    }
    return translate(locale, 'fallbackUnreachable', settings.localServerUrl, builtInLabel);
  }
  if (preferredModel) {
    return translate(
      locale,
      'fallbackModelNotLoaded',
      preferredModel,
      settings.localServerUrl,
      builtInLabel,
    );
  }
  return translate(locale, 'fallbackNoModel', settings.localServerUrl, builtInLabel);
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
    chromeTranslator: ChromeTranslator;
    chromeReasoner: ChromeReasoner;
  },
): Promise<EngineResolution> {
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
  private readonly chromeTranslator = new ChromeTranslator();
  private readonly chromeReasoner = new ChromeReasoner();

  async resolve(
    settings: Settings,
    options?: ResolveEnginesOptions,
  ): Promise<EngineResolution> {
    return resolveEnginesInternal(settings, {
      detector: options?.detector ?? this.detector,
      chromeTranslator: options?.chromeTranslator ?? this.chromeTranslator,
      chromeReasoner: options?.chromeReasoner ?? this.chromeReasoner,
    });
  }

  dispose(): void {
    this.chromeTranslator.dispose();
  }
}
