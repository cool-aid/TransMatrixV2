import type { JSX } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DEFAULT_SETTINGS } from '@/lib/constants';
import { resolveLocale, setActiveUiLanguage } from '@/lib/i18n';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import {
  TranslationOrchestrator,
  createTranslationOrchestrator,
} from '@/lib/pipeline';
import { loadSettings, saveSettings, subscribeSettings } from '@/lib/settings';
import {
  TtsClient,
  type TtsState,
  detectSpeechLanguageHeuristic,
  isInstalledAudioLanguage,
  loadTtsModelInstalled,
  subscribeTtsModelInstalled,
} from '@/lib/tts';
import type {
  EngineMode,
  LanguageCode,
  SelectedPhraseInput,
  Settings,
  TranslationSessionState,
} from '@/lib/types';
import { FloatingTrigger } from './components/FloatingTrigger';
import { TranslationWindow } from './components/TranslationWindow';
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  type SelectionRect,
  VIEWPORT_MARGIN,
  type ViewportPoint,
  clampPosition,
  computeTriggerPosition,
  computeWindowPosition,
  getViewportSize,
} from './positioning';
import { getSelectionDetails, isNodeInsideContainer } from './selection';

export interface AppProps {
  orchestrator?: TranslationOrchestrator;
  ttsClient?: TtsClient;
  shadowHost?: HTMLElement | null;
  ensureMounted?: () => void;
}

interface TriggerState {
  text: string;
  rect: SelectionRect | null;
  position: ViewportPoint;
}

function getIconUrl(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      return chrome.runtime.getURL('icon/48.png');
    }
  } catch {
    // Fallback outside extension runtime.
  }
  return '/icon/48.png';
}

/**
 * Root content-script UI mounted inside the Shadow DOM.
 * Coordinates selection watching, context-menu triggers, draggable viewport-clamped window,
 * live settings sync, engine switching, cross-language hover alignment, and grammar explanations.
 */
export function App({
  orchestrator: providedOrchestrator,
  ttsClient: providedTtsClient,
  shadowHost,
  ensureMounted,
}: AppProps) {
  const orchestrator = useMemo(
    () => providedOrchestrator ?? createTranslationOrchestrator(),
    [providedOrchestrator],
  );
  const ttsClient = useMemo(
    () => providedTtsClient ?? new TtsClient(),
    [providedTtsClient],
  );
  const iconUrl = useMemo(() => getIconUrl(), []);

  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [trigger, setTrigger] = useState<TriggerState | null>(null);
  const [windowOpen, setWindowOpen] = useState(false);
  const [windowPosition, setWindowPosition] = useState<ViewportPoint>({ x: 24, y: 24 });
  const [sessionState, setSessionState] = useState<TranslationSessionState | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<number | null>(null);
  const [copiedRow, setCopiedRow] = useState<string | null>(null);
  const [grammarCollapsed, setGrammarCollapsed] = useState(false);
  const [ttsState, setTtsState] = useState<TtsState>(() => ttsClient.getState());
  const [ttsModelInstalled, setTtsModelInstalled] = useState(false);

  useEffect(() => {
    setActiveUiLanguage(settings.uiLanguage);
  }, [settings.uiLanguage]);

  const mountedRef = useRef(true);
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const ttsModelInstalledRef = useRef(false);
  ttsModelInstalledRef.current = ttsModelInstalled;
  const settingsReadyRef = useRef(false);
  const loadPromiseRef = useRef<Promise<Settings> | null>(null);

  const windowOpenRef = useRef(false);
  windowOpenRef.current = windowOpen;
  const windowPositionRef = useRef<ViewportPoint>(windowPosition);
  windowPositionRef.current = windowPosition;

  const currentQueryTextRef = useRef('');
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const uiRootRef = useRef<HTMLDivElement | null>(null);
  const windowElRef = useRef<HTMLDivElement | null>(null);
  const triggerElRef = useRef<HTMLElement | null>(null);

  const dragKindRef = useRef<'pointer' | 'mouse' | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const justDraggedRef = useRef(false);
  const justDragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const getEffectiveShadowHost = useCallback((): Element | null => {
    if (shadowHost) return shadowHost;
    const rootNode = uiRootRef.current?.getRootNode?.();
    if (typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot) {
      return rootNode.host;
    }
    return null;
  }, [shadowHost]);

  const getMeasuredWindowSize = useCallback(() => {
    const rect = windowElRef.current?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
  }, []);

  const isEventInsideUi = useCallback(
    (event: Event): boolean => {
      const host = getEffectiveShadowHost();
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];

      if (windowElRef.current && path.includes(windowElRef.current)) return true;
      if (triggerElRef.current && path.includes(triggerElRef.current)) return true;
      if (uiRootRef.current && path.includes(uiRootRef.current)) return true;
      if (host && (path.includes(host) || event.target === host)) return true;

      const targetNode = event.target instanceof Node ? event.target : null;
      return (
        isNodeInsideContainer(targetNode, windowElRef.current) ||
        isNodeInsideContainer(targetNode, triggerElRef.current) ||
        isNodeInsideContainer(targetNode, uiRootRef.current) ||
        isNodeInsideContainer(targetNode, host)
      );
    },
    [getEffectiveShadowHost],
  );

  // Load initial settings and subscribe to live updates across open tabs.
  useEffect(() => {
    mountedRef.current = true;

    const loadInitial = async (): Promise<Settings> => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const loaded = await loadSettings();
          if (mountedRef.current) {
            settingsRef.current = loaded;
            settingsReadyRef.current = true;
            setSettings(loaded);
          }
          return loaded;
        }
      } catch {
        // Fallback to defaults if storage is unavailable.
      }
      settingsReadyRef.current = true;
      return settingsRef.current;
    };

    loadPromiseRef.current = loadInitial();

    void loadTtsModelInstalled()
      .then((installed) => {
        if (mountedRef.current) {
          ttsModelInstalledRef.current = installed;
          setTtsModelInstalled(installed);
        }
      })
      .catch(() => undefined);

    const unsubscribeInstalled = subscribeTtsModelInstalled((installed) => {
      if (mountedRef.current) {
        ttsModelInstalledRef.current = installed;
        setTtsModelInstalled(installed);
      }
    });

    let unsubscribe: (() => void) | undefined;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        unsubscribe = subscribeSettings((updated) => {
          if (!mountedRef.current) return;
          settingsRef.current = updated;
          settingsReadyRef.current = true;
          setSettings(updated);
        });
      }
    } catch {
      // Ignore storage subscription errors in unsupported environments.
    }

    return () => {
      mountedRef.current = false;
      unsubscribe?.();
      unsubscribeInstalled();
      dragCleanupRef.current?.();
      if (justDragTimerRef.current !== null) {
        clearTimeout(justDragTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      if (typeof orchestrator.dispose === 'function') {
        orchestrator.dispose();
      } else {
        orchestrator.cancel();
      }
      ttsClient.dispose();
    };
  }, [orchestrator, ttsClient]);

  useEffect(() => {
    setTtsState(ttsClient.getState());
    return ttsClient.subscribe((next) => {
      if (mountedRef.current) {
        setTtsState(next);
      }
    });
  }, [ttsClient]);

  const ensureSettings = useCallback(async (): Promise<Settings> => {
    if (settingsReadyRef.current) {
      return settingsRef.current;
    }
    if (loadPromiseRef.current) {
      return await loadPromiseRef.current;
    }
    return settingsRef.current;
  }, []);

  const closeWindow = useCallback(() => {
    dragCleanupRef.current?.();
    requestSeqRef.current += 1;
    orchestrator.cancel();
    ttsClient.stop();
    windowOpenRef.current = false;
    setWindowOpen(false);
    setSessionState(null);
    setActiveGroupId(null);
    setCopiedRow(null);
    setGrammarCollapsed(false);
  }, [orchestrator, ttsClient]);

  const runTranslation = useCallback(
    async (rawText: string, activeSettings: Settings) => {
      const requestSeq = ++requestSeqRef.current;
      currentQueryTextRef.current = rawText;

      try {
        await orchestrator.translate(rawText, activeSettings, (nextState) => {
          if (!mountedRef.current || requestSeq !== requestSeqRef.current) {
            return;
          }
          setSessionState(nextState);
        });
      } catch {
        // Orchestrator reports row/session errors through state; ignore unexpected rejections.
      }
    },
    [orchestrator],
  );

  const openAndTranslate = useCallback(
    async (rawText: string, anchorRect: SelectionRect | null) => {
      ensureMounted?.();
      const requestSeq = ++requestSeqRef.current;
      currentQueryTextRef.current = rawText;
      ttsClient.stop();

      setTrigger(null);
      setSessionState(null);
      setActiveGroupId(null);
      setCopiedRow(null);
      setGrammarCollapsed(false);
      setWindowPosition(
        computeWindowPosition(anchorRect, getMeasuredWindowSize(), getViewportSize()),
      );
      setWindowOpen(true);

      const activeSettings = await ensureSettings();
      if (!mountedRef.current || requestSeq !== requestSeqRef.current) {
        return;
      }

      try {
        await orchestrator.translate(rawText, activeSettings, (nextState) => {
          if (!mountedRef.current || requestSeq !== requestSeqRef.current) {
            return;
          }
          setSessionState(nextState);
        });
      } catch {
        // Ignore unexpected pipeline rejection.
      }
    },
    [ensureMounted, ensureSettings, getMeasuredWindowSize, orchestrator, ttsClient],
  );

  // Selection watcher on host document (uses window capture + pointerup so anti-copy/copy-enabler
  // extensions that call stopImmediatePropagation on document mouseup cannot block selection detection).
  useEffect(() => {
    const syncSelection = (fallbackPoint?: ViewportPoint): void => {
      const ignoreContainer = getEffectiveShadowHost() ?? uiRootRef.current;
      const details = getSelectionDetails(ignoreContainer);

      if (!details) {
        setTrigger(null);
        return;
      }

      ensureMounted?.();

      const anchorRect: SelectionRect | null =
        details.rect ??
        (fallbackPoint
          ? {
              top: fallbackPoint.y,
              left: fallbackPoint.x,
              right: fallbackPoint.x,
              bottom: fallbackPoint.y,
              width: 0,
              height: 0,
            }
          : null);

      setTrigger({
        text: details.text,
        rect: anchorRect,
        position: computeTriggerPosition(anchorRect, getViewportSize()),
      });
    };

    let releaseTimer: ReturnType<typeof setTimeout> | null = null;

    const handleRelease = (event: MouseEvent | PointerEvent): void => {
      if (isEventInsideUi(event)) return;
      const point = { x: event.clientX, y: event.clientY };
      syncSelection(point);
      if (releaseTimer !== null) {
        clearTimeout(releaseTimer);
      }
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (!mountedRef.current || windowOpenRef.current) return;
        syncSelection(point);
      }, 20);
    };

    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') return;
      if (isEventInsideUi(event)) return;
      syncSelection();
    };

    const handleSelectionChange = (): void => {
      const ignoreContainer = getEffectiveShadowHost() ?? uiRootRef.current;
      const selection = window.getSelection?.();
      if (
        selection &&
        (isNodeInsideContainer(selection.anchorNode, ignoreContainer) ||
          isNodeInsideContainer(selection.focusNode, ignoreContainer))
      ) {
        return;
      }

      if (windowOpenRef.current) {
        const details = getSelectionDetails(ignoreContainer);
        if (!details) {
          setTrigger(null);
        }
        return;
      }

      syncSelection();
    };

    window.addEventListener('pointerup', handleRelease, true);
    window.addEventListener('mouseup', handleRelease, true);
    window.addEventListener('keyup', handleKeyUp, true);
    document.addEventListener('selectionchange', handleSelectionChange, true);

    return () => {
      if (releaseTimer !== null) {
        clearTimeout(releaseTimer);
      }
      window.removeEventListener('pointerup', handleRelease, true);
      window.removeEventListener('mouseup', handleRelease, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      document.removeEventListener('selectionchange', handleSelectionChange, true);
    };
  }, [ensureMounted, getEffectiveShadowHost, isEventInsideUi]);

  // Context menu runtime message listener (`TRANSLATE_SELECTION`).
  useEffect(() => {
    let onMessage: typeof chrome.runtime.onMessage | undefined;
    try {
      onMessage = typeof chrome !== 'undefined' ? chrome.runtime?.onMessage : undefined;
      if (!onMessage?.addListener) {
        return;
      }
    } catch {
      return;
    }

    const handleRuntimeMessage = (message: unknown): void => {
      if (!message || typeof message !== 'object') return;
      const msg = message as Partial<RuntimeMessage>;
      if (
        msg.type === 'TRANSLATE_SELECTION' &&
        typeof msg.text === 'string' &&
        msg.text.trim().length > 0
      ) {
        const ignoreContainer = getEffectiveShadowHost() ?? uiRootRef.current;
        const details = getSelectionDetails(ignoreContainer);
        void openAndTranslate(msg.text, details?.rect ?? null);
      }
    };

    try {
      onMessage.addListener(handleRuntimeMessage);
    } catch {
      return;
    }

    return () => {
      try {
        chrome.runtime?.onMessage?.removeListener?.(handleRuntimeMessage);
      } catch {
        // Ignore Extension context invalidated errors when unmounting on extension reload.
      }
    };
  }, [getEffectiveShadowHost, openAndTranslate]);

  // Close window on Escape key or outside click/pointerdown, and re-clamp on viewport resize.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && windowOpenRef.current) {
        event.stopPropagation();
        closeWindow();
      }
    };

    const handleOutsideEvent = (event: Event): void => {
      if (!windowOpenRef.current || dragKindRef.current !== null) {
        return;
      }
      if (event.type === 'click' && justDraggedRef.current) {
        return;
      }
      if (!isEventInsideUi(event)) {
        closeWindow();
      }
    };

    const handleResize = (): void => {
      const viewport = getViewportSize();
      if (windowOpenRef.current) {
        const size = getMeasuredWindowSize();
        setWindowPosition((prev) =>
          clampPosition(prev.x, prev.y, size.width, size.height, viewport, VIEWPORT_MARGIN),
        );
      }
      setTrigger((prev) =>
        prev
          ? {
              ...prev,
              position: computeTriggerPosition(prev.rect, viewport),
            }
          : null,
      );
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handleOutsideEvent, true);
    document.addEventListener('mousedown', handleOutsideEvent, true);
    document.addEventListener('click', handleOutsideEvent, true);
    window.addEventListener('resize', handleResize);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handleOutsideEvent, true);
      document.removeEventListener('mousedown', handleOutsideEvent, true);
      document.removeEventListener('click', handleOutsideEvent, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [closeWindow, getMeasuredWindowSize, isEventInsideUi]);

  const startDrag = useCallback(
    (kind: 'pointer' | 'mouse', clientX: number, clientY: number, target: EventTarget | null) => {
      if (dragKindRef.current !== null) return;
      if (target instanceof Element && target.closest('button, a, input, select, textarea')) {
        return;
      }

      if (justDragTimerRef.current !== null) {
        clearTimeout(justDragTimerRef.current);
        justDragTimerRef.current = null;
      }

      dragKindRef.current = kind;
      justDraggedRef.current = true;

      const startX = clientX;
      const startY = clientY;
      const origin = windowPositionRef.current;
      const size = getMeasuredWindowSize();

      const moveEventName = kind === 'pointer' ? 'pointermove' : 'mousemove';
      const upEventName = kind === 'pointer' ? 'pointerup' : 'mouseup';

      const handleMove = (moveEvent: Event): void => {
        const ptr = moveEvent as MouseEvent;
        const nextX = origin.x + (ptr.clientX - startX);
        const nextY = origin.y + (ptr.clientY - startY);
        const clamped = clampPosition(
          nextX,
          nextY,
          size.width,
          size.height,
          getViewportSize(),
          VIEWPORT_MARGIN,
        );
        setWindowPosition(clamped);
      };

      const cleanup = (immediateReset: boolean): void => {
        window.removeEventListener(moveEventName, handleMove);
        window.removeEventListener(upEventName, handleUp);
        if (kind === 'pointer') {
          window.removeEventListener('pointercancel', handleCancel);
        }
        window.removeEventListener('blur', handleCancel);
        dragKindRef.current = null;
        dragCleanupRef.current = null;
        if (justDragTimerRef.current !== null) {
          clearTimeout(justDragTimerRef.current);
          justDragTimerRef.current = null;
        }
        if (immediateReset) {
          justDraggedRef.current = false;
        } else {
          justDragTimerRef.current = setTimeout(() => {
            justDragTimerRef.current = null;
            justDraggedRef.current = false;
          }, 0);
        }
      };

      const handleUp = (): void => {
        cleanup(false);
      };

      const handleCancel = (): void => {
        cleanup(true);
      };

      dragCleanupRef.current = () => cleanup(true);
      window.addEventListener(moveEventName, handleMove);
      window.addEventListener(upEventName, handleUp);
      if (kind === 'pointer') {
        window.addEventListener('pointercancel', handleCancel);
      }
      window.addEventListener('blur', handleCancel);
    },
    [getMeasuredWindowSize],
  );

  const handleStartDragPointer = useCallback(
    (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || dragKindRef.current !== null) return;
      event.preventDefault();
      startDrag('pointer', event.clientX, event.clientY, event.target);
    },
    [startDrag],
  );

  const handleStartDragMouse = useCallback(
    (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0 || dragKindRef.current !== null) return;
      event.preventDefault();
      startDrag('mouse', event.clientX, event.clientY, event.target);
    },
    [startDrag],
  );

  const handleTriggerClick = useCallback(() => {
    if (!trigger) return;
    void openAndTranslate(trigger.text, trigger.rect);
  }, [openAndTranslate, trigger]);

  const handleSpeakRow = useCallback(
    (targetKey: string, text: string, language: LanguageCode) => {
      if (!isInstalledAudioLanguage(language, ttsModelInstalledRef.current)) return;
      ttsClient.speak({
        targetKey,
        text,
        language,
        speed: settingsRef.current.ttsSpeed,
        voice: settingsRef.current.ttsVoice,
      });
    },
    [ttsClient],
  );

  const triggerSpeechLanguage: LanguageCode | null = trigger
    ? settings.sourceLanguage !== 'auto'
      ? settings.sourceLanguage
      : detectSpeechLanguageHeuristic(trigger.text)
    : null;

  const handleTriggerSpeak = useCallback(() => {
    if (!trigger) return;
    const currentSettings = settingsRef.current;
    const language: LanguageCode =
      currentSettings.sourceLanguage !== 'auto'
        ? currentSettings.sourceLanguage
        : detectSpeechLanguageHeuristic(trigger.text);
    if (!isInstalledAudioLanguage(language, ttsModelInstalledRef.current)) return;
    ttsClient.speak({
      targetKey: 'selection',
      text: trigger.text,
      language,
      speed: currentSettings.ttsSpeed,
      voice: currentSettings.ttsVoice,
    });
  }, [trigger, ttsClient]);

  const handleSwitchEngine = useCallback(() => {
    const currentEngine = sessionState?.activeEngine ?? settingsRef.current.engineMode;
    const nextEngine: EngineMode = currentEngine === 'chrome' ? 'local' : 'chrome';
    const nextSettings: Settings = {
      ...settingsRef.current,
      engineMode: nextEngine,
    };

    settingsRef.current = nextSettings;
    setSettings(nextSettings);

    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        void saveSettings({ engineMode: nextEngine }).catch(() => undefined);
      }
    } catch {
      // Ignore storage persistence errors.
    }

    if (currentQueryTextRef.current.trim().length > 0) {
      void runTranslation(currentQueryTextRef.current, nextSettings);
    }
  }, [runTranslation, sessionState?.activeEngine]);

  const handleCopyRow = useCallback((targetLanguage: LanguageCode, text: string) => {
    if (!text) return;

    try {
      void Promise.resolve(navigator.clipboard?.writeText?.(text)).catch(() => undefined);
    } catch {
      // Ignore clipboard write errors.
    }

    setCopiedRow(targetLanguage);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setCopiedRow(null);
      }
    }, 1600);
  }, []);

  const handleExplainGrammar = useCallback(() => {
    setGrammarCollapsed(false);

    void orchestrator
      .explainGrammar(settingsRef.current, (nextState) => {
        if (mountedRef.current) {
          setSessionState(nextState);
        }
      })
      .catch(() => undefined);
  }, [orchestrator]);

  const handleRetryTranslation = useCallback(() => {
    if (currentQueryTextRef.current.trim().length > 0) {
      void runTranslation(currentQueryTextRef.current, settingsRef.current);
    }
  }, [runTranslation]);

  const handleToggleGrammarCollapse = useCallback(() => {
    setGrammarCollapsed((prev) => !prev);
  }, []);

  const handleSelectPhrase = useCallback(
    (selection: SelectedPhraseInput) => {
      if (typeof orchestrator.matchPhrase !== 'function') {
        return;
      }
      setActiveGroupId(1);
      void orchestrator
        .matchPhrase(selection, (nextState) => {
          if (mountedRef.current) {
            setSessionState(nextState);
          }
        })
        .catch(() => undefined);
    },
    [orchestrator],
  );

  const handleClearSelection = useCallback(() => {
    setActiveGroupId(null);
    if (typeof orchestrator.clearPhraseMatch === 'function') {
      orchestrator.clearPhraseMatch((nextState) => {
        if (mountedRef.current) {
          setSessionState(nextState);
        }
      });
    }
  }, [orchestrator]);

  return (
    <div ref={uiRootRef} class="tm-root">
      {trigger && !windowOpen && (
        <FloatingTrigger
          locale={resolveLocale(settings.uiLanguage)}
          buttonRef={(el) => {
            triggerElRef.current = el;
          }}
          position={trigger.position}
          iconUrl={iconUrl}
          onTrigger={handleTriggerClick}
          onSpeak={
            isInstalledAudioLanguage(triggerSpeechLanguage, ttsModelInstalled)
              ? handleTriggerSpeak
              : undefined
          }
          speakStatus={ttsState.targetKey === 'selection' ? ttsState.status : 'idle'}
        />
      )}

      {windowOpen && (
        <TranslationWindow
          windowRef={(el) => {
            windowElRef.current = el;
          }}
          position={windowPosition}
          iconUrl={iconUrl}
          settings={settings}
          sessionState={sessionState}
          activeGroupId={activeGroupId}
          copiedRow={copiedRow}
          grammarCollapsed={grammarCollapsed}
          ttsState={ttsState}
          ttsModelInstalled={ttsModelInstalled}
          onClose={closeWindow}
          onStartDragPointer={handleStartDragPointer}
          onStartDragMouse={handleStartDragMouse}
          onSwitchEngine={handleSwitchEngine}
          onCopyRow={handleCopyRow}
          onSpeakRow={handleSpeakRow}
          onHoverGroup={setActiveGroupId}
          onSelectPhrase={handleSelectPhrase}
          onClearSelection={handleClearSelection}
          onExplainGrammar={handleExplainGrammar}
          onToggleGrammarCollapse={handleToggleGrammarCollapse}
          onRetry={handleRetryTranslation}
        />
      )}
    </div>
  );
}
