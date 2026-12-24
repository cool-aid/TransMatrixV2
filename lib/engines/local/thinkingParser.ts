const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

export interface ThinkingStreamCallbacks {
  onThinkingChange: (active: boolean) => void;
  onContentDelta: (delta: string) => void;
}
export interface ThinkingStreamParser {
  pushContent: (chunk: string) => void;
  pushReasoning: (chunk: string) => void;
  flush: () => void;
}

export function stripThinkingBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/gi, '').trim();
}

export function createThinkingStreamParser(callbacks: ThinkingStreamCallbacks): ThinkingStreamParser {
  let buffer = '';
  let inThinkTag = false;
  let currentlyThinking = false;

  const setThinking = (active: boolean): void => {
    if (currentlyThinking !== active) {
      currentlyThinking = active;
      callbacks.onThinkingChange(active);
    }
  };
  const emit = (text: string): void => {
    if (!text) return;
    setThinking(false);
    callbacks.onContentDelta(text);
  };

  const processBuffer = (): void => {
    while (buffer.length > 0) {
      const lower = buffer.toLowerCase();
      if (inThinkTag) {
        const closeIdx = lower.indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          buffer = buffer.slice(closeIdx + CLOSE_TAG.length);
          inThinkTag = false;
          setThinking(false);
          continue;
        }
        const lastLt = buffer.lastIndexOf('<');
        buffer = lastLt !== -1 && CLOSE_TAG.startsWith(lower.slice(lastLt)) ? buffer.slice(lastLt) : '';
        return;
      }
      const openIdx = lower.indexOf(OPEN_TAG);
      if (openIdx !== -1) {
        emit(buffer.slice(0, openIdx));
        buffer = buffer.slice(openIdx + OPEN_TAG.length);
        inThinkTag = true;
        setThinking(true);
        continue;
      }
      const lastLt = buffer.lastIndexOf('<');
      if (lastLt === -1) { const out = buffer; buffer = ''; emit(out); return; }
      emit(buffer.slice(0, lastLt));
      const tail = buffer.slice(lastLt);
      if (OPEN_TAG.startsWith(tail.toLowerCase())) { buffer = tail; return; }
      buffer = '';
      emit(tail);
      return;
    }
  };

  return {
    pushReasoning(chunk) { if (chunk) setThinking(true); },
    pushContent(chunk) { if (chunk) { buffer += chunk; processBuffer(); } },
    flush() {
      if (inThinkTag) { buffer = ''; inThinkTag = false; }
      else if (buffer) { const rem = buffer; buffer = ''; emit(rem); }
      setThinking(false);
    },
  };
}
