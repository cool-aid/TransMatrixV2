import type { JSX } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { resolveLocale } from '@/lib/i18n';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import type { TranslationOrchestrator } from '@/lib/pipeline';
import { type TtsClient, detectSpeechLanguageHeuristic, isInstalledAudioLanguage } from '@/lib/tts';
import type { LanguageCode } from '@/lib/types';
import { FloatingTrigger } from './components/FloatingTrigger';
import { TranslationWindow } from './components/TranslationWindow';
import {
  DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, type SelectionRect, VIEWPORT_MARGIN,
  type ViewportPoint, clampPosition, computeTriggerPosition, computeWindowPosition, getViewportSize,
} from './positioning';
import { getSelectionDetails, isNodeInsideContainer } from './selection';
import { useTranslationSession } from './useTranslationSession';

export interface AppProps {
  orchestrator?: TranslationOrchestrator;
  ttsClient?: TtsClient;
  shadowHost?: HTMLElement | null;
  ensureMounted?: () => void;
}

interface TriggerState { text: string; rect: SelectionRect | null; position: ViewportPoint; }

export function App({ orchestrator, ttsClient, shadowHost, ensureMounted }: AppProps) {
  const session = useTranslationSession(orchestrator, ttsClient);
  const { settings, settingsRef, ttsState, ttsModelInstalled, mountedRef, startTranslation, resetSession, handleSpeakRow } = session;

  const [trigger, setTrigger] = useState<TriggerState | null>(null);
  const [windowOpen, setWindowOpen] = useState(false);
  const [windowPosition, setWindowPosition] = useState<ViewportPoint>({ x: 24, y: 24 });

  const windowOpenRef = useRef(false);
  windowOpenRef.current = windowOpen;
  const windowPositionRef = useRef<ViewportPoint>(windowPosition);
  windowPositionRef.current = windowPosition;

  const uiRootRef = useRef<HTMLDivElement | null>(null);
  const windowElRef = useRef<HTMLDivElement | null>(null);
  const triggerElRef = useRef<HTMLElement | null>(null);
  const dragKindRef = useRef<'pointer' | 'mouse' | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const justDraggedRef = useRef(false);
  const justDragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    dragCleanupRef.current?.();
    if (justDragTimerRef.current !== null) clearTimeout(justDragTimerRef.current);
  }, []);

  const getHost = useCallback((): Element | null => {
    if (shadowHost) return shadowHost;
    const rootNode = uiRootRef.current?.getRootNode?.();
    return typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot ? rootNode.host : null;
  }, [shadowHost]);

  const getWindowSize = useCallback(() => {
    const r = windowElRef.current?.getBoundingClientRect?.();
    return r && r.width > 0 && r.height > 0 ? { width: r.width, height: r.height } : { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
  }, []);

  const isEventInsideUi = useCallback((event: Event): boolean => {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const target = event.target instanceof Node ? event.target : null;
    return [windowElRef.current, triggerElRef.current, uiRootRef.current, getHost()].some(
      (el) => Boolean(el && (path.includes(el) || event.target === el || isNodeInsideContainer(target, el))),
    );
  }, [getHost]);

  const closeWindow = useCallback(() => {
    dragCleanupRef.current?.();
    resetSession();
    windowOpenRef.current = false;
    setWindowOpen(false);
  }, [resetSession]);

  const openAndTranslate = useCallback((rawText: string, anchorRect: SelectionRect | null) => {
    ensureMounted?.();
    setTrigger(null);
    setWindowPosition(computeWindowPosition(anchorRect, getWindowSize(), getViewportSize()));
    setWindowOpen(true);
    void startTranslation(rawText, { reset: true });
  }, [ensureMounted, getWindowSize, startTranslation]);

  useEffect(() => {
    const syncSelection = (pt?: ViewportPoint): void => {
      const details = getSelectionDetails(getHost() ?? uiRootRef.current);
      if (!details) { setTrigger(null); return; }
      ensureMounted?.();
      const rect: SelectionRect | null = details.rect ?? (pt ? { top: pt.y, left: pt.x, right: pt.x, bottom: pt.y, width: 0, height: 0 } : null);
      setTrigger({ text: details.text, rect, position: computeTriggerPosition(rect, getViewportSize()) });
    };

    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    const onRelease = (e: MouseEvent | PointerEvent): void => {
      if (isEventInsideUi(e)) return;
      const pt = { x: e.clientX, y: e.clientY };
      syncSelection(pt);
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => { releaseTimer = null; if (mountedRef.current && !windowOpenRef.current) syncSelection(pt); }, 20);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key !== 'Escape' && !isEventInsideUi(e)) syncSelection(); };
    const onSelChange = () => {
      const ignore = getHost() ?? uiRootRef.current;
      const sel = window.getSelection?.();
      if (sel && (isNodeInsideContainer(sel.anchorNode, ignore) || isNodeInsideContainer(sel.focusNode, ignore))) return;
      if (windowOpenRef.current) { if (!getSelectionDetails(ignore)) setTrigger(null); return; }
      syncSelection();
    };

    window.addEventListener('pointerup', onRelease, true);
    window.addEventListener('mouseup', onRelease, true);
    window.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('selectionchange', onSelChange, true);
    return () => {
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      window.removeEventListener('pointerup', onRelease, true);
      window.removeEventListener('mouseup', onRelease, true);
      window.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('selectionchange', onSelChange, true);
    };
  }, [ensureMounted, getHost, isEventInsideUi, mountedRef]);

  useEffect(() => {
    let onMessage: typeof chrome.runtime.onMessage | undefined;
    try { onMessage = typeof chrome !== 'undefined' ? chrome.runtime?.onMessage : undefined; } catch { return; }
    if (!onMessage?.addListener) return;
    const onRuntime = (message: unknown): void => {
      const msg = message && typeof message === 'object' ? (message as Partial<RuntimeMessage>) : null;
      if (msg?.type === 'TRANSLATE_SELECTION' && typeof msg.text === 'string' && msg.text.trim()) {
        openAndTranslate(msg.text, getSelectionDetails(getHost() ?? uiRootRef.current)?.rect ?? null);
      }
    };
    try { onMessage.addListener(onRuntime); } catch { return; }
    return () => { try { chrome.runtime?.onMessage?.removeListener?.(onRuntime); } catch { /* ignore */ } };
  }, [getHost, openAndTranslate]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && windowOpenRef.current) { e.stopPropagation(); closeWindow(); }
    };
    const onOutside = (e: Event) => {
      if (!windowOpenRef.current || dragKindRef.current !== null || (e.type === 'click' && justDraggedRef.current)) return;
      if (!isEventInsideUi(e)) closeWindow();
    };
    const onResize = () => {
      const vp = getViewportSize();
      if (windowOpenRef.current) {
        const s = getWindowSize();
        setWindowPosition((p) => clampPosition(p.x, p.y, s.width, s.height, vp, VIEWPORT_MARGIN));
      }
      setTrigger((p) => (p ? { ...p, position: computeTriggerPosition(p.rect, vp) } : null));
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('click', onOutside, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('mousedown', onOutside, true);
      document.removeEventListener('click', onOutside, true);
      window.removeEventListener('resize', onResize);
    };
  }, [closeWindow, getWindowSize, isEventInsideUi]);

  const startDrag = useCallback((kind: 'pointer' | 'mouse', e: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragKindRef.current !== null) return;
    e.preventDefault();
    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea')) return;
    if (justDragTimerRef.current !== null) { clearTimeout(justDragTimerRef.current); justDragTimerRef.current = null; }

    dragKindRef.current = kind;
    justDraggedRef.current = true;
    const { clientX: sx, clientY: sy } = e;
    const origin = windowPositionRef.current;
    const size = getWindowSize();
    const moveEvt = kind === 'pointer' ? 'pointermove' : 'mousemove';
    const upEvt = kind === 'pointer' ? 'pointerup' : 'mouseup';

    const onMove = (ev: Event) => {
      const ptr = ev as MouseEvent;
      setWindowPosition(clampPosition(origin.x + ptr.clientX - sx, origin.y + ptr.clientY - sy, size.width, size.height, getViewportSize(), VIEWPORT_MARGIN));
    };
    const cleanup = (immediate: boolean) => {
      window.removeEventListener(moveEvt, onMove);
      window.removeEventListener(upEvt, onUp);
      if (kind === 'pointer') window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      dragKindRef.current = null;
      dragCleanupRef.current = null;
      if (justDragTimerRef.current !== null) clearTimeout(justDragTimerRef.current);
      justDragTimerRef.current = immediate
        ? ((justDraggedRef.current = false), null)
        : setTimeout(() => { justDragTimerRef.current = null; justDraggedRef.current = false; }, 0);
    };
    const onUp = () => cleanup(false);
    const onCancel = () => cleanup(true);
    dragCleanupRef.current = () => cleanup(true);
    window.addEventListener(moveEvt, onMove);
    window.addEventListener(upEvt, onUp);
    if (kind === 'pointer') window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  }, [getWindowSize]);

  const onDragPointer = useCallback((e: JSX.TargetedPointerEvent<HTMLDivElement>) => startDrag('pointer', e), [startDrag]);
  const onDragMouse = useCallback((e: JSX.TargetedMouseEvent<HTMLDivElement>) => startDrag('mouse', e), [startDrag]);
  const onTriggerClick = useCallback(() => { if (trigger) openAndTranslate(trigger.text, trigger.rect); }, [openAndTranslate, trigger]);

  const triggerSpeechLang: LanguageCode | null = trigger
    ? settings.sourceLanguage !== 'auto' ? settings.sourceLanguage : detectSpeechLanguageHeuristic(trigger.text)
    : null;
  const onTriggerSpeak = useCallback(() => {
    if (!trigger) return;
    const lang = settingsRef.current.sourceLanguage !== 'auto' ? settingsRef.current.sourceLanguage : detectSpeechLanguageHeuristic(trigger.text);
    handleSpeakRow('selection', trigger.text, lang);
  }, [handleSpeakRow, settingsRef, trigger]);

  return (
    <div ref={uiRootRef} class="tm-root">
      {trigger && !windowOpen && (
        <FloatingTrigger
          locale={resolveLocale(settings.uiLanguage)}
          buttonRef={(el) => { triggerElRef.current = el; }}
          position={trigger.position}
          iconUrl={session.iconUrl}
          onTrigger={onTriggerClick}
          onSpeak={isInstalledAudioLanguage(triggerSpeechLang, ttsModelInstalled) ? onTriggerSpeak : undefined}
          speakStatus={ttsState.targetKey === 'selection' ? ttsState.status : 'idle'}
        />
      )}
      {windowOpen && (
        <TranslationWindow
          {...session.windowProps}
          windowRef={(el) => { windowElRef.current = el; }}
          position={windowPosition}
          onClose={closeWindow}
          onStartDragPointer={onDragPointer}
          onStartDragMouse={onDragMouse}
        />
      )}
    </div>
  );
}
