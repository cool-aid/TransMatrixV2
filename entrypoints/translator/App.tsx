import { useCallback, useEffect, useState } from 'preact/hooks';
import { PENDING_TRANSLATION_STORAGE_KEY } from '@/lib/constants';
import { localeToLangTag, resolveLocale, translate } from '@/lib/i18n';
import type { RuntimeMessage } from '@/lib/messaging/protocol';
import type { TranslationOrchestrator } from '@/lib/pipeline';
import type { TtsClient } from '@/lib/tts';
import { TranslationWindow } from '../content/components/TranslationWindow';
import { useTranslationSession } from '../content/useTranslationSession';

export { PENDING_TRANSLATION_STORAGE_KEY };

export interface TranslatorAppProps {
  orchestrator?: TranslationOrchestrator;
  ttsClient?: TtsClient;
  initialText?: string;
}

const noop = () => undefined;

export function TranslatorApp({ orchestrator, ttsClient, initialText }: TranslatorAppProps) {
  const session = useTranslationSession(orchestrator, ttsClient);
  const [hasText, setHasText] = useState(false);
  const locale = resolveLocale(session.settings.uiLanguage);

  useEffect(() => {
    if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = localeToLangTag(locale);
  }, [locale]);

  const translateText = useCallback((rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setHasText(true);
    void session.startTranslation(trimmed, { reset: true });
  }, [session.startTranslation]);

  useEffect(() => {
    void (async () => {
      let text = initialText?.trim() ?? '';
      if (!text && typeof window !== 'undefined') text = new URLSearchParams(window.location.search).get('text')?.trim() ?? '';
      if (!text && typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
        try {
          const pending = (await chrome.storage.session.get(PENDING_TRANSLATION_STORAGE_KEY))?.[PENDING_TRANSLATION_STORAGE_KEY];
          if (typeof pending === 'string') text = pending.trim();
        } catch { /* ignore */ }
      }
      if (text && session.mountedRef.current) translateText(text);
    })();
  }, [initialText, session.mountedRef, translateText]);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage?.addListener) return;
    const onMessage = (message: unknown): void => {
      const msg = message && typeof message === 'object' ? (message as Partial<RuntimeMessage>) : null;
      if (msg?.type === 'TRANSLATE_SELECTION' && typeof msg.text === 'string' && msg.text.trim()) translateText(msg.text);
    };
    chrome.runtime.onMessage.addListener(onMessage);
    return () => { try { chrome.runtime?.onMessage?.removeListener?.(onMessage); } catch { /* ignore */ } };
  }, [translateText]);

  const handleClose = useCallback(() => {
    session.orchestrator.cancel();
    session.ttsClient.stop();
    if (typeof window !== 'undefined') window.close?.();
  }, [session.orchestrator, session.ttsClient]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') handleClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  return (
    <div class="tm-root tm-standalone-root">
      {hasText ? (
        <TranslationWindow {...session.windowProps} windowRef={noop} position={{ x: 0, y: 0 }} onClose={handleClose} onStartDragPointer={noop} onStartDragMouse={noop} />
      ) : (
        <div class="tm-standalone-empty" role="status">
          {translate(locale, 'standaloneEmpty', translate(locale, 'contextMenuTranslate'))}
        </div>
      )}
    </div>
  );
}
