const OPEN_THINK_TAG = '<think>';
const CLOSE_THINK_TAG = '</think>';

export interface ThinkingStreamCallbacks {
  onThinkingChange: (active: boolean) => void;
  onContentDelta: (delta: string) => void;
}

export interface ThinkingStreamParser {
  pushContent: (chunk: string) => void;
  pushReasoning: (chunk: string) => void;
  flush: () => void;
}

/**
 * Removes all `<think>...</think>` blocks (including multiline and unclosed trailing blocks)
 * and trims surrounding whitespace.
 */
export function stripThinkingBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

/**
 * Creates a stateful streaming parser that handles both separate reasoning deltas
 * (`reasoning_content` / `reasoning`) and inline `<think>...</think>` tags split across chunks.
 */
export function createThinkingStreamParser(
  callbacks: ThinkingStreamCallbacks,
): ThinkingStreamParser {
  let buffer = '';
  let inThinkTag = false;
  let inReasoningChannel = false;
  let currentlyThinking = false;

  const setThinking = (active: boolean): void => {
    if (currentlyThinking !== active) {
      currentlyThinking = active;
      callbacks.onThinkingChange(active);
    }
  };

  const emitContent = (text: string): void => {
    if (!text) return;
    inReasoningChannel = false;
    setThinking(false);
    callbacks.onContentDelta(text);
  };

  const processBuffer = (): void => {
    while (buffer.length > 0) {
      const lower = buffer.toLowerCase();

      if (inThinkTag) {
        const closeIdx = lower.indexOf(CLOSE_THINK_TAG);
        if (closeIdx !== -1) {
          buffer = buffer.slice(closeIdx + CLOSE_THINK_TAG.length);
          inThinkTag = false;
          inReasoningChannel = false;
          setThinking(false);
          continue;
        }

        const lastLt = buffer.lastIndexOf('<');
        if (lastLt !== -1 && CLOSE_THINK_TAG.startsWith(lower.slice(lastLt))) {
          buffer = buffer.slice(lastLt);
        } else {
          buffer = '';
        }
        return;
      }

      const openIdx = lower.indexOf(OPEN_THINK_TAG);
      if (openIdx !== -1) {
        const before = buffer.slice(0, openIdx);
        if (before) {
          emitContent(before);
        }
        buffer = buffer.slice(openIdx + OPEN_THINK_TAG.length);
        inThinkTag = true;
        setThinking(true);
        continue;
      }

      const lastLt = buffer.lastIndexOf('<');
      if (lastLt === -1) {
        const toEmit = buffer;
        buffer = '';
        emitContent(toEmit);
        return;
      }

      const before = buffer.slice(0, lastLt);
      if (before) {
        emitContent(before);
      }

      const tail = buffer.slice(lastLt);
      if (OPEN_THINK_TAG.startsWith(tail.toLowerCase())) {
        buffer = tail;
        return;
      }

      buffer = '';
      emitContent(tail);
      return;
    }
  };

  return {
    pushReasoning(chunk: string): void {
      if (!chunk) return;
      inReasoningChannel = true;
      setThinking(true);
    },

    pushContent(chunk: string): void {
      if (!chunk) return;
      buffer += chunk;
      processBuffer();
    },

    flush(): void {
      if (inThinkTag) {
        buffer = '';
        inThinkTag = false;
      } else if (buffer.length > 0) {
        const remaining = buffer;
        buffer = '';
        emitContent(remaining);
      }
      inReasoningChannel = false;
      setThinking(false);
    },
  };
}
