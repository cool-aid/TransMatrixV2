import * as ort from 'onnxruntime-web/wasm';
import {
  DEFAULT_SUPERTONIC_STEPS, DEFAULT_TTS_VOICE, MAX_TTS_SPEED, MIN_TTS_SPEED,
  SUPERTONIC_SAMPLE_RATE, type SupertonicLanguageCode, type SupertonicVoiceId, sanitizeSupertonicVoice,
} from './languages';
import { type SupertonicConfig, type SupertonicVoiceStyleJson, getStoredSupertonicModel } from './packageStore';
import { chunkSupertonicText, encodeSupertonicText } from './supertonicText';

export type SupertonicEngineStatus = 'loading' | 'playing' | 'idle' | 'error';
export interface SupertonicSpeakParams {
  requestId: string; text: string; language: SupertonicLanguageCode; speed: number; voice?: SupertonicVoiceId;
}
export type SupertonicStatusCallback = (requestId: string, status: SupertonicEngineStatus, error?: string) => void;

interface LoadedStyleTensors { ttl: ort.Tensor; dp: ort.Tensor; }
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

const flattenNumbers = (input: unknown): number[] =>
  Array.isArray(input)
    ? (input.flat(Infinity) as unknown[]).filter((v): v is number => typeof v === 'number')
    : typeof input === 'number' ? [input] : [];

const f32 = (data: Float32Array | number[], dims: number[]): ort.Tensor =>
  new ort.Tensor('float32', data instanceof Float32Array ? data : new Float32Array(data), dims);

export function sampleSupertonicNoisyLatent(
  durationSec: number, sampleRate: number, baseChunkSize: number, chunkCompressFactor: number, latentDim: number,
): { xtData: Float32Array; xtShape: [number, number, number]; latentMaskData: Float32Array; latentMaskShape: [number, number, number]; } {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0.1;
  const wavLen = Math.max(1, Math.floor(safeDuration * sampleRate));
  const chunkSize = baseChunkSize * chunkCompressFactor;
  const latentLen = Math.max(1, Math.floor((wavLen + chunkSize - 1) / chunkSize));
  const latentChannels = latentDim * chunkCompressFactor;

  const xtData = new Float32Array(latentChannels * latentLen);
  const latentMaskData = new Float32Array(latentLen).fill(1.0);
  for (let i = 0; i < xtData.length; i += 1) {
    xtData[i] = Math.sqrt(-2.0 * Math.log(Math.max(0.0001, Math.random()))) * Math.cos(2.0 * Math.PI * Math.random());
  }
  return { xtData, xtShape: [1, latentChannels, latentLen], latentMaskData, latentMaskShape: [1, 1, latentLen] };
}

export class SupertonicOffscreenEngine {
  private runtime: LoadedSupertonicRuntime | null = null;
  private loadingPromise: Promise<LoadedSupertonicRuntime> | null = null;
  private audioContext: AudioContext | null = null;
  private activeRequestId: string | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private generation = 0;

  private async ensureModelLoaded(): Promise<LoadedSupertonicRuntime> {
    if (this.runtime) return this.runtime;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
        ort.env.wasm.wasmPaths = chrome.runtime.getURL('ort/');
      }
      ort.env.wasm.numThreads = 1;
      const stored = await getStoredSupertonicModel();
      if (!stored) throw new Error('Supertonic 3 TTS model is not installed. Install it in the TransMatrix popup.');

      const opts: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'] };
      const s: ort.InferenceSession[] = [];
      for (const buf of [stored.durationPredictorBuffer, stored.textEncoderBuffer, stored.vectorEstimatorBuffer, stored.vocoderBuffer]) {
        s.push(await ort.InferenceSession.create(new Uint8Array(buf), opts));
      }
      return (this.runtime = {
        config: stored.config, unicodeIndexer: stored.unicodeIndexer,
        dpSession: s[0]!, textEncSession: s[1]!, vectorEstSession: s[2]!, vocoderSession: s[3]!,
        voiceStylesRaw: stored.voiceStyles, voiceStyleCache: new Map(),
      });
    })().finally(() => { this.loadingPromise = null; });
    return this.loadingPromise;
  }

  private getStyleTensors(runtime: LoadedSupertonicRuntime, voiceId: SupertonicVoiceId): LoadedStyleTensors {
    const safeVoice = sanitizeSupertonicVoice(voiceId);
    const cached = runtime.voiceStyleCache.get(safeVoice);
    if (cached) return cached;
    const raw = runtime.voiceStylesRaw[safeVoice] ?? runtime.voiceStylesRaw[DEFAULT_TTS_VOICE];
    if (!raw) throw new Error(`Voice style "${safeVoice}" is missing from the installed Supertonic 3 model.`);
    const built = { ttl: f32(flattenNumbers(raw.style_ttl.data), raw.style_ttl.dims), dp: f32(flattenNumbers(raw.style_dp.data), raw.style_dp.dims) };
    runtime.voiceStyleCache.set(safeVoice, built);
    return built;
  }

  async unload(): Promise<void> {
    const prev = this.runtime;
    this.runtime = null;
    if (!prev) return;
    for (const s of [prev.dpSession, prev.textEncSession, prev.vectorEstSession, prev.vocoderSession]) await s.release().catch(() => {});
  }

  stop(requestId?: string, onStatus?: SupertonicStatusCallback): void {
    if (requestId && this.activeRequestId && requestId !== this.activeRequestId) return;
    const prevId = this.activeRequestId;
    this.generation += 1;
    this.activeRequestId = null;
    for (const src of this.activeSources) {
      try { src.onended = null; src.stop(); src.disconnect(); } catch { /* ignore */ }
    }
    this.activeSources.clear();
    if (prevId && onStatus) onStatus(prevId, 'idle');
  }

  private async synthesizeChunk(
    runtime: LoadedSupertonicRuntime, chunk: string, language: SupertonicLanguageCode,
    voice: SupertonicVoiceId, speed: number, myGen: number,
  ): Promise<Float32Array> {
    const empty = new Float32Array(0);
    const encoded = encodeSupertonicText(chunk, language, runtime.unicodeIndexer);
    if (encoded.length === 0) return empty;

    const style = this.getStyleTensors(runtime, voice);
    const textIds = new ort.Tensor('int64', encoded.textIds, [1, encoded.length]);
    const textMask = f32(encoded.textMask, [1, 1, encoded.length]);

    const dpOut = await runtime.dpSession.run({ text_ids: textIds, style_dp: style.dp, text_mask: textMask });
    if (myGen !== this.generation) return empty;
    const durTensor = dpOut.duration ?? Object.values(dpOut)[0];
    const rawDur = durTensor && durTensor.data.length > 0 ? Number(durTensor.data[0]) : 0;
    const safeSpeed = Math.min(MAX_TTS_SPEED, Math.max(MIN_TTS_SPEED, Number.isFinite(speed) ? speed : 1.0));

    const encOut = await runtime.textEncSession.run({ text_ids: textIds, style_ttl: style.ttl, text_mask: textMask });
    const textEmb = encOut.text_emb ?? Object.values(encOut)[0];
    if (myGen !== this.generation || !textEmb) return empty;

    const { xtData, xtShape, latentMaskData, latentMaskShape } = sampleSupertonicNoisyLatent(
      rawDur > 0 ? rawDur / safeSpeed : 0.2,
      runtime.config.ae?.sample_rate || SUPERTONIC_SAMPLE_RATE,
      runtime.config.ae?.base_chunk_size || 512,
      runtime.config.ttl?.chunk_compress_factor || 6,
      runtime.config.ttl?.latent_dim || 24,
    );
    const latentMask = f32(latentMaskData, latentMaskShape);
    const totalStep = f32([DEFAULT_SUPERTONIC_STEPS], [1]);
    let latent = f32(xtData, xtShape);

    for (let step = 0; step < DEFAULT_SUPERTONIC_STEPS; step += 1) {
      if (myGen !== this.generation) return empty;
      const vecOut = await runtime.vectorEstSession.run({
        noisy_latent: latent, text_emb: textEmb, style_ttl: style.ttl,
        latent_mask: latentMask, text_mask: textMask, current_step: f32([step], [1]), total_step: totalStep,
      });
      const denoised = vecOut.denoised_latent ?? Object.values(vecOut)[0];
      if (!denoised || !(denoised.data instanceof Float32Array)) return empty;
      latent = f32(new Float32Array(denoised.data), xtShape);
    }
    if (myGen !== this.generation) return empty;

    const vocOut = await runtime.vocoderSession.run({ latent });
    const wav = vocOut.wav_tts ?? Object.values(vocOut)[0];
    return wav && wav.data instanceof Float32Array ? wav.data : empty;
  }

  async speak(params: SupertonicSpeakParams, onStatus: SupertonicStatusCallback): Promise<void> {
    const trimmed = params.text.trim();
    if (!trimmed) return onStatus(params.requestId, 'idle');

    this.stop(undefined, onStatus);
    const myGen = ++this.generation;
    this.activeRequestId = params.requestId;
    onStatus(params.requestId, 'loading');

    try {
      const runtime = await this.ensureModelLoaded();
      if (myGen !== this.generation) return;

      const sampleRate = runtime.config.ae?.sample_rate || SUPERTONIC_SAMPLE_RATE;
      if (!this.audioContext || this.audioContext.state === 'closed') this.audioContext = new AudioContext({ sampleRate });
      const ctx = this.audioContext;
      if (ctx.state === 'suspended') await ctx.resume();
      if (myGen !== this.generation) return;

      const voice = sanitizeSupertonicVoice(params.voice);
      let nextStart = ctx.currentTime + 0.04;
      let started = false;
      let lastNode: AudioBufferSourceNode | null = null;

      for (const chunk of chunkSupertonicText(trimmed, params.language)) {
        if (myGen !== this.generation) return;
        const samples = await this.synthesizeChunk(runtime, chunk, params.language, voice, params.speed, myGen);
        if (myGen !== this.generation || samples.length === 0) continue;

        const buffer = ctx.createBuffer(1, samples.length, sampleRate);
        buffer.copyToChannel(new Float32Array(samples), 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);

        const startAt = Math.max(nextStart, ctx.currentTime + 0.02);
        nextStart = startAt + buffer.duration + 0.08;
        this.activeSources.add(source);
        source.onended = () => this.activeSources.delete(source);
        if (!started) { started = true; onStatus(params.requestId, 'playing'); }
        source.start(startAt);
        lastNode = source;
      }

      if (myGen !== this.generation) return;
      if (!lastNode) { this.activeRequestId = null; return onStatus(params.requestId, 'idle'); }

      await new Promise<void>((resolve) => {
        const prev = lastNode.onended;
        lastNode.onended = (ev) => { prev?.call(lastNode, ev); resolve(); };
      });
      if (myGen === this.generation) { this.activeRequestId = null; onStatus(params.requestId, 'idle'); }
    } catch (err) {
      if (myGen === this.generation) {
        this.activeRequestId = null;
        onStatus(params.requestId, 'error', err instanceof Error ? err.message : String(err));
      }
    }
  }
}
