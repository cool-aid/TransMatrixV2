import * as ort from 'onnxruntime-web/wasm';
import {
  DEFAULT_SUPERTONIC_STEPS,
  DEFAULT_TTS_VOICE,
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
  SUPERTONIC_SAMPLE_RATE,
  type SupertonicLanguageCode,
  type SupertonicVoiceId,
  sanitizeSupertonicVoice,
} from './languages';
import {
  type SupertonicConfig,
  type SupertonicVoiceStyleJson,
  getStoredSupertonicModel,
} from './packageStore';
import { chunkSupertonicText, encodeSupertonicText } from './supertonicText';

export type SupertonicEngineStatus = 'loading' | 'playing' | 'idle' | 'error';

export interface SupertonicSpeakParams {
  requestId: string;
  text: string;
  language: SupertonicLanguageCode;
  speed: number;
  voice?: SupertonicVoiceId;
}

export type SupertonicStatusCallback = (
  requestId: string,
  status: SupertonicEngineStatus,
  error?: string,
) => void;

interface LoadedStyleTensors {
  ttl: ort.Tensor;
  dp: ort.Tensor;
}

interface LoadedSupertonicRuntime {
  config: SupertonicConfig;
  unicodeIndexer: number[];
  dpSession: ort.InferenceSession;
  textEncSession: ort.InferenceSession;
  vectorEstSession: ort.InferenceSession;
  vocoderSession: ort.InferenceSession;
  voiceStylesRaw: Record<SupertonicVoiceId, SupertonicVoiceStyleJson>;
  voiceStyleCache: Map<SupertonicVoiceId, LoadedStyleTensors>;
}

function flattenNumbers(input: unknown, out: number[] = []): number[] {
  if (typeof input === 'number') {
    out.push(input);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      flattenNumbers(item, out);
    }
  }
  return out;
}

function buildStyleTensors(styleJson: SupertonicVoiceStyleJson): LoadedStyleTensors {
  const ttlDims = styleJson.style_ttl.dims;
  const dpDims = styleJson.style_dp.dims;
  const ttlData = new Float32Array(flattenNumbers(styleJson.style_ttl.data));
  const dpData = new Float32Array(flattenNumbers(styleJson.style_dp.data));

  return {
    ttl: new ort.Tensor('float32', ttlData, ttlDims),
    dp: new ort.Tensor('float32', dpData, dpDims),
  };
}

/**
 * Generates standard normal Gaussian noise (`xt`) and the corresponding `latentMask`
 * for Supertonic 3 flow-matching denoising.
 */
export function sampleSupertonicNoisyLatent(
  durationSec: number,
  sampleRate: number,
  baseChunkSize: number,
  chunkCompressFactor: number,
  latentDim: number,
): {
  xtData: Float32Array;
  xtShape: [number, number, number];
  latentMaskData: Float32Array;
  latentMaskShape: [number, number, number];
} {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0.1;
  const wavLen = Math.max(1, Math.floor(safeDuration * sampleRate));
  const chunkSize = baseChunkSize * chunkCompressFactor;
  const latentLen = Math.max(1, Math.floor((wavLen + chunkSize - 1) / chunkSize));
  const latentChannels = latentDim * chunkCompressFactor;

  const xtData = new Float32Array(latentChannels * latentLen);
  const latentMaskData = new Float32Array(latentLen);
  latentMaskData.fill(1.0);

  for (let i = 0; i < xtData.length; i += 1) {
    const u1 = Math.max(0.0001, Math.random());
    const u2 = Math.random();
    xtData[i] = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  }

  return {
    xtData,
    xtShape: [1, latentChannels, latentLen],
    latentMaskData,
    latentMaskShape: [1, 1, latentLen],
  };
}

/**
 * Runs the 4-stage Supertonic 3 ONNX TTS pipeline inside the MV3 offscreen document
 * via `onnxruntime-web/wasm`, loading model weights from IndexedDB and streaming
 * 44.1 kHz mono audio through the Web Audio API.
 */
export class SupertonicOffscreenEngine {
  private runtime: LoadedSupertonicRuntime | null = null;
  private loadingPromise: Promise<LoadedSupertonicRuntime> | null = null;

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

  private async ensureModelLoaded(): Promise<LoadedSupertonicRuntime> {
    if (this.runtime) {
      return this.runtime;
    }

    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    this.loadingPromise = (async () => {
      this.configureOrt();
      const stored = await getStoredSupertonicModel();
      if (!stored) {
        throw new Error(
          'Supertonic 3 TTS model is not installed. Install it in the TransMatrix popup.',
        );
      }

      const sessionOptions: ort.InferenceSession.SessionOptions = {
        executionProviders: ['wasm'],
      };

      const dpSession = await ort.InferenceSession.create(
        new Uint8Array(stored.durationPredictorBuffer),
        sessionOptions,
      );
      const textEncSession = await ort.InferenceSession.create(
        new Uint8Array(stored.textEncoderBuffer),
        sessionOptions,
      );
      const vectorEstSession = await ort.InferenceSession.create(
        new Uint8Array(stored.vectorEstimatorBuffer),
        sessionOptions,
      );
      const vocoderSession = await ort.InferenceSession.create(
        new Uint8Array(stored.vocoderBuffer),
        sessionOptions,
      );

      const loaded: LoadedSupertonicRuntime = {
        config: stored.config,
        unicodeIndexer: stored.unicodeIndexer,
        dpSession,
        textEncSession,
        vectorEstSession,
        vocoderSession,
        voiceStylesRaw: stored.voiceStyles,
        voiceStyleCache: new Map(),
      };
      this.runtime = loaded;
      return loaded;
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  private getStyleTensors(
    runtime: LoadedSupertonicRuntime,
    voiceId: SupertonicVoiceId,
  ): LoadedStyleTensors {
    const safeVoice = sanitizeSupertonicVoice(voiceId);
    const cached = runtime.voiceStyleCache.get(safeVoice);
    if (cached) {
      return cached;
    }

    const raw =
      runtime.voiceStylesRaw[safeVoice] ?? runtime.voiceStylesRaw[DEFAULT_TTS_VOICE];
    if (!raw) {
      throw new Error(`Voice style "${safeVoice}" is missing from the installed Supertonic 3 model.`);
    }

    const built = buildStyleTensors(raw);
    runtime.voiceStyleCache.set(safeVoice, built);
    return built;
  }

  /**
   * Unloads all cached ONNX sessions (e.g. when the user removes the model).
   */
  async unload(): Promise<void> {
    const prev = this.runtime;
    this.runtime = null;
    if (!prev) return;

    const sessions = [
      prev.dpSession,
      prev.textEncSession,
      prev.vectorEstSession,
      prev.vocoderSession,
    ];
    for (const session of sessions) {
      try {
        await session.release();
      } catch {
        // Ignore release errors.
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

  stop(requestId?: string, onStatus?: SupertonicStatusCallback): void {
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
    runtime: LoadedSupertonicRuntime,
    chunk: string,
    language: SupertonicLanguageCode,
    voice: SupertonicVoiceId,
    speed: number,
    myGen: number,
  ): Promise<Float32Array> {
    const encoded = encodeSupertonicText(chunk, language, runtime.unicodeIndexer);
    if (encoded.length === 0) {
      return new Float32Array(0);
    }

    const style = this.getStyleTensors(runtime, voice);
    const textIdsTensor = new ort.Tensor('int64', encoded.textIds, [1, encoded.length]);
    const textMaskTensor = new ort.Tensor('float32', encoded.textMask, [1, 1, encoded.length]);

    // 1. Duration predictor
    const dpOutputs = await runtime.dpSession.run({
      text_ids: textIdsTensor,
      style_dp: style.dp,
      text_mask: textMaskTensor,
    });
    if (myGen !== this.generation) {
      return new Float32Array(0);
    }

    const durationTensor = dpOutputs.duration ?? Object.values(dpOutputs)[0];
    const rawDuration =
      durationTensor && durationTensor.data.length > 0 ? Number(durationTensor.data[0]) : 0;
    const safeSpeed = Math.min(
      MAX_TTS_SPEED,
      Math.max(MIN_TTS_SPEED, Number.isFinite(speed) ? speed : 1.0),
    );
    const scaledDuration = rawDuration > 0 ? rawDuration / safeSpeed : 0.2;

    // 2. Text encoder
    const textEncOutputs = await runtime.textEncSession.run({
      text_ids: textIdsTensor,
      style_ttl: style.ttl,
      text_mask: textMaskTensor,
    });
    if (myGen !== this.generation) {
      return new Float32Array(0);
    }

    const textEmb = textEncOutputs.text_emb ?? Object.values(textEncOutputs)[0];
    if (!textEmb) {
      return new Float32Array(0);
    }

    // 3. Flow-matching denoising loop via vector estimator
    const sampleRate = runtime.config.ae?.sample_rate || SUPERTONIC_SAMPLE_RATE;
    const baseChunkSize = runtime.config.ae?.base_chunk_size || 512;
    const chunkCompress = runtime.config.ttl?.chunk_compress_factor || 6;
    const latentDim = runtime.config.ttl?.latent_dim || 24;

    const { xtData, xtShape, latentMaskData, latentMaskShape } = sampleSupertonicNoisyLatent(
      scaledDuration,
      sampleRate,
      baseChunkSize,
      chunkCompress,
      latentDim,
    );

    const latentMaskTensor = new ort.Tensor('float32', latentMaskData, latentMaskShape);
    const totalStepTensor = new ort.Tensor(
      'float32',
      new Float32Array([DEFAULT_SUPERTONIC_STEPS]),
      [1],
    );

    let currentLatentTensor = new ort.Tensor('float32', xtData, xtShape);

    for (let step = 0; step < DEFAULT_SUPERTONIC_STEPS; step += 1) {
      if (myGen !== this.generation) {
        return new Float32Array(0);
      }
      const currentStepTensor = new ort.Tensor('float32', new Float32Array([step]), [1]);
      const vectorOutputs = await runtime.vectorEstSession.run({
        noisy_latent: currentLatentTensor,
        text_emb: textEmb,
        style_ttl: style.ttl,
        latent_mask: latentMaskTensor,
        text_mask: textMaskTensor,
        current_step: currentStepTensor,
        total_step: totalStepTensor,
      });

      const denoised = vectorOutputs.denoised_latent ?? Object.values(vectorOutputs)[0];
      if (!denoised || !(denoised.data instanceof Float32Array)) {
        return new Float32Array(0);
      }
      currentLatentTensor = new ort.Tensor('float32', new Float32Array(denoised.data), xtShape);
    }

    if (myGen !== this.generation) {
      return new Float32Array(0);
    }

    // 4. Vocoder
    const vocoderOutputs = await runtime.vocoderSession.run({
      latent: currentLatentTensor,
    });
    const wavTensor = vocoderOutputs.wav_tts ?? Object.values(vocoderOutputs)[0];
    if (!wavTensor || !(wavTensor.data instanceof Float32Array)) {
      return new Float32Array(0);
    }

    return wavTensor.data;
  }

  async speak(params: SupertonicSpeakParams, onStatus: SupertonicStatusCallback): Promise<void> {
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
      const runtime = await this.ensureModelLoaded();
      if (myGen !== this.generation) {
        return;
      }

      const sampleRate = runtime.config.ae?.sample_rate || SUPERTONIC_SAMPLE_RATE;
      const ctx = this.ensureAudioContext(sampleRate);
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (myGen !== this.generation) {
        return;
      }

      const voice = sanitizeSupertonicVoice(params.voice);
      const chunks = chunkSupertonicText(trimmed, params.language);
      let nextStartTime = ctx.currentTime + 0.04;
      let startedPlaying = false;
      let lastNode: AudioBufferSourceNode | null = null;

      for (const chunk of chunks) {
        if (myGen !== this.generation) {
          return;
        }

        const samples = await this.synthesizeChunk(
          runtime,
          chunk,
          params.language,
          voice,
          params.speed,
          myGen,
        );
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
        nextStartTime = startAt + buffer.duration + 0.08;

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
