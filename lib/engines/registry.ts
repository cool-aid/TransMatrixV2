import { resolveLocale, translate } from '@/lib/i18n';
import type { ConnectionTestResult, Detector, EngineResolution, Reasoner, Settings } from '@/lib/types';
import { ChromeDetector, ChromeReasoner, ChromeTranslator } from './chrome';
import {
  LocalReasoner, LocalTranslator, assertLocalServerUrl,
  isLocalServerUrl, isTranslateGemmaModel, testConnectionViaBackground,
} from './local';

export interface ResolveEnginesOptions {
  detector?: Detector;
  chromeTranslator?: ChromeTranslator;
  chromeReasoner?: ChromeReasoner;
}

function buildLocalFallbackNotice(settings: Settings, conn: ConnectionTestResult): string {
  const locale = resolveLocale(settings.uiLanguage);
  const builtIn = translate(locale, 'engineChrome');
  const url = settings.localServerUrl;
  if (!isLocalServerUrl(url)) return translate(locale, 'fallbackInvalidUrl', url, builtIn);
  if (!conn.reachable) {
    return conn.error
      ? translate(locale, 'fallbackUnreachableDetail', url, conn.error, builtIn)
      : translate(locale, 'fallbackUnreachable', url, builtIn);
  }
  const preferred = settings.localModel.trim();
  return preferred
    ? translate(locale, 'fallbackModelNotLoaded', preferred, url, builtIn)
    : translate(locale, 'fallbackNoModel', url, builtIn);
}

async function resolveChromeReasoner(r: ChromeReasoner): Promise<Reasoner | null> {
  try { return (await r.isAvailable()) ? r : null; } catch { return null; }
}

async function resolveEnginesInternal(
  settings: Settings,
  deps: { detector: Detector; chromeTranslator: ChromeTranslator; chromeReasoner: ChromeReasoner },
): Promise<EngineResolution> {
  let fallbackNotice: string | undefined;
  if (settings.engineMode === 'local') {
    const conn = await testConnectionViaBackground(settings.localServerUrl, settings.localModel.trim() || undefined);
    if (conn.ok && conn.reachable && conn.modelLoaded && conn.selectedModel) {
      const serverUrl = assertLocalServerUrl(settings.localServerUrl);
      const modelName = conn.selectedModel;
      const reasonerModel = !isTranslateGemmaModel(modelName)
        ? modelName
        : (conn.models.find((m) => !m.id.toLowerCase().includes('embed') && !isTranslateGemmaModel(m.id))?.id ?? null);
      return {
        requestedEngine: 'local', activeEngine: 'local', modelName, detector: deps.detector,
        translator: new LocalTranslator({ serverUrl, modelName }),
        reasoner: reasonerModel
          ? new LocalReasoner({ serverUrl, modelName: reasonerModel })
          : await resolveChromeReasoner(deps.chromeReasoner),
      };
    }
    fallbackNotice = buildLocalFallbackNotice(settings, conn);
  }
  return {
    requestedEngine: settings.engineMode, activeEngine: 'chrome',
    ...(fallbackNotice ? { fallbackNotice } : {}),
    detector: deps.detector, translator: deps.chromeTranslator,
    reasoner: await resolveChromeReasoner(deps.chromeReasoner),
  };
}

export const resolveEngines = (settings: Settings, options?: ResolveEnginesOptions): Promise<EngineResolution> =>
  resolveEnginesInternal(settings, {
    detector: options?.detector ?? new ChromeDetector(),
    chromeTranslator: options?.chromeTranslator ?? new ChromeTranslator(),
    chromeReasoner: options?.chromeReasoner ?? new ChromeReasoner(),
  });

export class EngineRegistry {
  private readonly detector = new ChromeDetector();
  private readonly chromeTranslator = new ChromeTranslator();
  private readonly chromeReasoner = new ChromeReasoner();

  resolve(settings: Settings, options?: ResolveEnginesOptions): Promise<EngineResolution> {
    return resolveEnginesInternal(settings, {
      detector: options?.detector ?? this.detector,
      chromeTranslator: options?.chromeTranslator ?? this.chromeTranslator,
      chromeReasoner: options?.chromeReasoner ?? this.chromeReasoner,
    });
  }

  dispose(): void { this.chromeTranslator.dispose(); }
}
