import * as ort from 'onnxruntime-web/wasm';
import type { MeloLanguageCode } from './languages';
import {
  type MeloG2pResources,
  parseLexiconText,
  parseTokensText,
  splitTextIntoSentences,
  textToMeloSequence,
} from './meloG2p';
import {
  type MeloModelMetadata,
  getStoredMeloPackage,
} from './packageStore';

export type MeloEngineStatus = 'loading' | 'playing' | 'idle' | 'error';

export interface MeloSpeakParams {
  requestId: string;
  text: string;
  language: MeloLanguageCode;
  speed: number;
}

export type MeloStatusCallback = (
  requestId: string,
  status: MeloEngineStatus,
  error?: string,
) => void;

interface LoadedLanguageSession {
  language: MeloLanguageCode;
  session: ort.InferenceSession;
  metadata: MeloModelMetadata;
  g2p: MeloG2pResources;
}

/**
 * Runs MeloTTS ONNX models inside the MV3 offscreen document via `onnxruntime-web/wasm`,
 * loading installed language packages from IndexedDB and streaming 44.1 kHz audio
 * through the Web Audio API.
 */
export class MeloOffscreenEngine {
  private loaded: LoadedLanguageSession | null = null;
  private loadingPromise: Promise<LoadedLanguageSession> | null = null;
  private loadingLanguage: MeloLanguageCode | null = null;

  private audioContext: AudioContext | null = null;
  private activeRequestId: string | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private generation = 0;

  private configureOrt(): void {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
      ort.env.wasm.wasmPaths = chrome.runtime.getURL('ort/');
    }
    // Single-threaded WASM avoids SharedArrayBuffer/COOP/COEP restrictions in MV3 offscreen pages.
    ort.env.wasm.numThreads = 1;
  }

  private async ensureLanguageLoaded(language: MeloLanguageCode): Promise<LoadedLanguageSession> {
    if (this.loaded && this.loaded.language === language) {
      return this.loaded;
    }

    if (this.loadingPromise && this.loadingLanguage === language) {
      return this.loadingPromise;
    }

    // Release previous language session to keep memory bounded
    if (this.loaded) {
      const prev = this.loaded;
      this.loaded = null;
      try {
        await prev.session.release();
      } catch {
        // Ignore release errors
      }
    }

    this.loadingLanguage = language;
    this.loadingPromise = (async () => {
      this.configureOrt();
      const pkg = await getStoredMeloPackage(language);
      if (!pkg) {
        throw new Error(
          `MeloTTS language package "${language}" is not installed. Install it in the TransMatrix popup.`,
        );
      }

      const tokens = parseTokensText(pkg.tokensText);
      const lexicon = parseLexiconText(pkg.lexiconText);
      const modelBytes = new Uint8Array(pkg.modelBuffer);

      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ['wasm'],
      });

      const entry: LoadedLanguageSession = {
        language,
        session,
        metadata: pkg.metadata,
        g2p: {
          language,
          metadata: pkg.metadata,
          tokens,
          lexicon,
        },
      };
      this.loaded = entry;
      return entry;
    })().finally(() => {
      if (this.loadingLanguage === language) {
        this.loadingPromise = null;
        this.loadingLanguage = null;
      }
    });

    return this.loadingPromise;
  }

  /**
   * Unloads a cached language session (e.g. when the user uninstalls that language package).
   */
  async unloadLanguage(language: MeloLanguageCode): Promise<void> {
    if (this.loaded && this.loaded.language === language) {
      const prev = this.loaded;
      this.loaded = null;
      try {
        await prev.session.release();
      } catch {
        // Ignore release errors
      }
    }
  }

  private ensureAudioContext(sampleRate: number): AudioContext {
    if (!this.audioContext || this.audioContext.state === 'closed') {
      this.audioContext = new AudioContext({ sampleRate });
    }
    return this.audioContext;
  }

  private stopAudioSources(): void {
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped nodes.
      }
    }
    this.activeSources.clear();
  }

  stop(requestId?: string, onStatus?: MeloStatusCallback): void {
    if (requestId && this.activeRequestId && requestId !== this.activeRequestId) {
      return;
    }
    const previousId = this.activeRequestId;
    this.generation += 1;
    this.activeRequestId = null;
    this.stopAudioSources();

    if (previousId && onStatus) {
      onStatus(previousId, 'idle');
    }
  }

  private async synthesizeChunk(
    loaded: LoadedLanguageSession,
    tokenIds: number[],
    tones: number[],
    speed: number,
  ): Promise<Float32Array> {
    const len = tokenIds.length;
    const xData = BigInt64Array.from(tokenIds, (v) => BigInt(v));
    const tonesData = BigInt64Array.from(tones, (v) => BigInt(v));
    const xLengthsData = BigInt64Array.from([BigInt(len)]);
    const sidData = BigInt64Array.from([BigInt(loaded.metadata.speaker_id ?? 0)]);

    const safeSpeed = Math.min(2.0, Math.max(0.5, Number.isFinite(speed) ? speed : 1.0));
    const lengthScale = 1.0 / safeSpeed;

    const feeds: Record<string, ort.Tensor> = {
      x: new ort.Tensor('int64', xData, [1, len]),
      x_lengths: new ort.Tensor('int64', xLengthsData, [1]),
      tones: new ort.Tensor('int64', tonesData, [1, len]),
      sid: new ort.Tensor('int64', sidData, [1]),
      noise_scale: new ort.Tensor('float32', new Float32Array([0.6]), [1]),
      length_scale: new ort.Tensor('float32', new Float32Array([lengthScale]), [1]),
      noise_scale_w: new ort.Tensor('float32', new Float32Array([0.8]), [1]),
    };

    const output = await loaded.session.run(feeds);
    const yTensor = output.y ?? Object.values(output)[0];
    if (!yTensor || !(yTensor.data instanceof Float32Array)) {
      return new Float32Array(0);
    }
    return yTensor.data;
  }

  async speak(params: MeloSpeakParams, onStatus: MeloStatusCallback): Promise<void> {
    const trimmed = params.text.trim();
    if (!trimmed) {
      onStatus(params.requestId, 'idle');
      return;
    }

    this.stop(undefined, onStatus);

    const myGen = ++this.generation;
    this.activeRequestId = params.requestId;
    onStatus(params.requestId, 'loading');

    try {
      const loaded = await this.ensureLanguageLoaded(params.language);
      if (myGen !== this.generation) {
        return;
      }

      const sampleRate = loaded.metadata.sample_rate || 44100;
      const ctx = this.ensureAudioContext(sampleRate);
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (myGen !== this.generation) {
        return;
      }

      const sentences = splitTextIntoSentences(trimmed);
      let nextStartTime = ctx.currentTime + 0.04;
      let startedPlaying = false;
      let lastNode: AudioBufferSourceNode | null = null;

      for (const sentence of sentences) {
        if (myGen !== this.generation) {
          return;
        }

        const seq = await textToMeloSequence(sentence, loaded.g2p);
        if (myGen !== this.generation) {
          return;
        }
        if (seq.tokenIds.length === 0) {
          continue;
        }

        const samples = await this.synthesizeChunk(loaded, seq.tokenIds, seq.tones, params.speed);
        if (myGen !== this.generation) {
          return;
        }
        if (samples.length === 0) {
          continue;
        }

        const buffer = ctx.createBuffer(1, samples.length, sampleRate);
        buffer.copyToChannel(new Float32Array(samples), 0);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);

        const startAt = Math.max(nextStartTime, ctx.currentTime + 0.02);
        nextStartTime = startAt + buffer.duration;

        this.activeSources.add(source);
        source.onended = () => {
          this.activeSources.delete(source);
        };

        if (!startedPlaying) {
          startedPlaying = true;
          onStatus(params.requestId, 'playing');
        }

        source.start(startAt);
        lastNode = source;
      }

      if (myGen !== this.generation) {
        return;
      }

      if (!lastNode) {
        this.activeRequestId = null;
        onStatus(params.requestId, 'idle');
        return;
      }

      await new Promise<void>((resolve) => {
        const finalNode = lastNode;
        const prevOnEnded = finalNode.onended;
        finalNode.onended = (ev) => {
          prevOnEnded?.call(finalNode, ev);
          resolve();
        };
      });

      if (myGen === this.generation) {
        this.activeRequestId = null;
        onStatus(params.requestId, 'idle');
      }
    } catch (err) {
      if (myGen === this.generation) {
        this.activeRequestId = null;
        const message = err instanceof Error ? err.message : String(err);
        onStatus(params.requestId, 'error', message);
      }
    }
  }
}
