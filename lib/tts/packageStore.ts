import { SUPERTONIC_HF_BASE_URL, SUPERTONIC_MODEL_ID, SUPERTONIC_VOICE_IDS, type SupertonicVoiceId } from './languages';

export const SUPERTONIC_INSTALLED_STORAGE_KEY = 'tm_supertonic3_installed';

const IDB_NAME = 'transmatrix-supertonic3-v2';
const IDB_MANIFEST_STORE = 'models';
const IDB_CHUNK_STORE = 'chunks';
const IDB_CHUNK_BYTES = 16 * 1024 * 1024;

export interface SupertonicConfig {
  tts_version?: string;
  ae: { sample_rate: number; base_chunk_size: number; chunk_compress_factor?: number; ldim?: number };
  ttl: { latent_dim: number; chunk_compress_factor: number };
  dp?: { latent_dim?: number; chunk_compress_factor?: number };
}
export interface SupertonicVoiceStyleTensorData { dims: number[]; data: unknown; }
export interface SupertonicVoiceStyleJson { style_ttl: SupertonicVoiceStyleTensorData; style_dp: SupertonicVoiceStyleTensorData; }
type OnnxAssetKey = 'durationPredictor' | 'textEncoder' | 'vectorEstimator' | 'vocoder';

interface StoredSupertonicBase {
  id: typeof SUPERTONIC_MODEL_ID;
  config: SupertonicConfig;
  unicodeIndexer: number[];
  voiceStyles: Record<SupertonicVoiceId, SupertonicVoiceStyleJson>;
  sizeBytes: number;
  installedAt: number;
}
interface StoredSupertonicManifest extends StoredSupertonicBase {
  chunkCounts: Record<OnnxAssetKey, number>;
  byteLengths: Record<OnnxAssetKey, number>;
}
export interface StoredSupertonicModel extends StoredSupertonicBase {
  durationPredictorBuffer: ArrayBuffer;
  textEncoderBuffer: ArrayBuffer;
  vectorEstimatorBuffer: ArrayBuffer;
  vocoderBuffer: ArrayBuffer;
}
export interface TtsModelDownloadProgress {
  phase: 'downloading' | 'saving' | 'installed' | 'error' | 'cancelled';
  loaded: number; total: number; ratio: number; currentFile?: string; error?: string;
}

const ONNX_ASSETS: ReadonlyArray<{ key: OnnxAssetKey; label: string; path: string; approxBytes: number }> = [
  { key: 'durationPredictor', label: 'Duration predictor', path: 'onnx/duration_predictor.onnx', approxBytes: 3_700_147 },
  { key: 'textEncoder', label: 'Text encoder', path: 'onnx/text_encoder.onnx', approxBytes: 36_416_150 },
  { key: 'vectorEstimator', label: 'Vector estimator', path: 'onnx/vector_estimator.onnx', approxBytes: 256_534_781 },
  { key: 'vocoder', label: 'Vocoder', path: 'onnx/vocoder.onnx', approxBytes: 101_424_195 },
];
const TOTAL_APPROX_BYTES = ONNX_ASSETS.reduce((acc, a) => acc + a.approxBytes, 3_200_000);
const chunkKey = (assetKey: OnnxAssetKey, i: number): string => `${SUPERTONIC_MODEL_ID}:${assetKey}:${i}`;

const idbReq = <T>(req: IDBRequest<T>, errMsg: string): Promise<T> =>
  new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error ?? new Error(errMsg)); });

const idbTx = (tx: IDBTransaction, errMsg: string): Promise<void> =>
  new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error ?? new Error(errMsg)); });

async function withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available in this context.');
  const req = indexedDB.open(IDB_NAME, 1);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains(IDB_MANIFEST_STORE)) db.createObjectStore(IDB_MANIFEST_STORE, { keyPath: 'id' });
    if (!db.objectStoreNames.contains(IDB_CHUNK_STORE)) db.createObjectStore(IDB_CHUNK_STORE, { keyPath: 'key' });
  };
  const db = await idbReq(req, 'Failed to open Supertonic 3 model database.');
  try { return await fn(db); } finally { db.close(); }
}

async function saveAssetChunks(db: IDBDatabase, assetKey: OnnxAssetKey, buffer: ArrayBuffer): Promise<number> {
  const bytes = new Uint8Array(buffer);
  const count = Math.max(1, Math.ceil(bytes.byteLength / IDB_CHUNK_BYTES));
  for (let i = 0; i < count; i += 1) {
    const key = chunkKey(assetKey, i);
    const tx = db.transaction(IDB_CHUNK_STORE, 'readwrite');
    tx.objectStore(IDB_CHUNK_STORE).put({ key, data: bytes.slice(i * IDB_CHUNK_BYTES, (i + 1) * IDB_CHUNK_BYTES) });
    await idbTx(tx, `Failed to store chunk "${key}".`);
  }
  return count;
}

async function readAssetChunks(db: IDBDatabase, assetKey: OnnxAssetKey, count: number, byteLength: number): Promise<ArrayBuffer> {
  const out = new Uint8Array(byteLength);
  let offset = 0;
  for (let i = 0; i < count; i += 1) {
    const key = chunkKey(assetKey, i);
    const req = db.transaction(IDB_CHUNK_STORE, 'readonly').objectStore(IDB_CHUNK_STORE).get(key);
    const rec = (await idbReq(req, `Failed to read chunk "${key}".`)) as { data: Uint8Array } | undefined;
    if (!rec) throw new Error(`Missing model chunk "${assetKey}:${i}". Reinstall the Supertonic 3 model.`);
    out.set(rec.data, offset);
    offset += rec.data.byteLength;
  }
  return out.buffer;
}

export const isSupertonicModelInstalledInIdb = (): Promise<boolean> =>
  withDb(async (db) =>
    (await idbReq(db.transaction(IDB_MANIFEST_STORE, 'readonly').objectStore(IDB_MANIFEST_STORE).getKey(SUPERTONIC_MODEL_ID), 'Failed to check Supertonic 3 installation state.')) === SUPERTONIC_MODEL_ID,
  );

export const getStoredSupertonicModel = (): Promise<StoredSupertonicModel | null> =>
  withDb(async (db) => {
    const m = (await idbReq(
      db.transaction(IDB_MANIFEST_STORE, 'readonly').objectStore(IDB_MANIFEST_STORE).get(SUPERTONIC_MODEL_ID),
      'Failed to read Supertonic 3 manifest from IndexedDB.',
    )) as StoredSupertonicManifest | undefined;
    if (!m) return null;
    const bufs = {} as Record<OnnxAssetKey, ArrayBuffer>;
    for (const { key } of ONNX_ASSETS) bufs[key] = await readAssetChunks(db, key, m.chunkCounts[key], m.byteLengths[key]);
    return {
      id: m.id, config: m.config, unicodeIndexer: m.unicodeIndexer, voiceStyles: m.voiceStyles,
      durationPredictorBuffer: bufs.durationPredictor, textEncoderBuffer: bufs.textEncoder,
      vectorEstimatorBuffer: bufs.vectorEstimator, vocoderBuffer: bufs.vocoder,
      sizeBytes: m.sizeBytes, installedAt: m.installedAt,
    };
  });

export const deleteStoredSupertonicModel = (): Promise<void> =>
  withDb((db) => {
    const tx = db.transaction([IDB_MANIFEST_STORE, IDB_CHUNK_STORE], 'readwrite');
    tx.objectStore(IDB_MANIFEST_STORE).clear();
    tx.objectStore(IDB_CHUNK_STORE).clear();
    return idbTx(tx, 'Failed to delete Supertonic 3 model from IndexedDB.');
  });

async function fetchOk(url: string, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  return res;
}
const fetchJson = async <T>(url: string, signal?: AbortSignal): Promise<T> => (await (await fetchOk(url, signal)).json()) as T;

async function fetchBinaryWithProgress(
  url: string, onChunk: (loaded: number, total: number) => void, signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const res = await fetchOk(url, signal);
  const total = Number.parseInt(res.headers.get('content-length') ?? '0', 10) || 0;
  if (!res.body) { const buf = await res.arrayBuffer(); onChunk(buf.byteLength, total || buf.byteLength); return buf; }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0, lastBytes = 0, lastAt = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    if (!next.value) continue;
    chunks.push(next.value);
    loaded += next.value.byteLength;
    const now = Date.now();
    if (loaded - lastBytes >= 131_072 || now - lastAt >= 200 || (total > 0 && loaded >= total)) {
      lastBytes = loaded; lastAt = now; onChunk(loaded, total);
    }
  }
  onChunk(loaded, total || loaded);
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
  return merged.buffer;
}

export async function downloadAndInstallSupertonicModel(
  onProgress?: (progress: TtsModelDownloadProgress) => void, signal?: AbortSignal,
): Promise<void> {
  let estimatedTotal = TOTAL_APPROX_BYTES;
  let completedBytes = 0;
  const report = (loaded: number, currentFile: string): void => {
    const total = Math.max(estimatedTotal, loaded, 1);
    onProgress?.({ phase: 'downloading', loaded, total, ratio: Math.min(0.99, loaded / total), currentFile });
  };

  report(0, 'Config & voice presets');
  const config = await fetchJson<SupertonicConfig>(`${SUPERTONIC_HF_BASE_URL}/onnx/tts.json`, signal);
  report((completedBytes += 8_253), 'Tokenizer');
  const unicodeIndexer = await fetchJson<number[]>(`${SUPERTONIC_HF_BASE_URL}/onnx/unicode_indexer.json`, signal);
  report((completedBytes += 277_676), `Voice presets (0/${SUPERTONIC_VOICE_IDS.length})`);

  const voiceStyles = {} as Record<SupertonicVoiceId, SupertonicVoiceStyleJson>;
  const queue = [...SUPERTONIC_VOICE_IDS];
  let voicesDone = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length > 0) {
        const id = queue.shift()!;
        voiceStyles[id] = await fetchJson<SupertonicVoiceStyleJson>(`${SUPERTONIC_HF_BASE_URL}/voice_styles/${id}.json`, signal);
        report((completedBytes += 291_500), `Voice presets (${++voicesDone}/${SUPERTONIC_VOICE_IDS.length})`);
      }
    }),
  );

  await withDb(async (db) => {
    const chunkCounts = {} as Record<OnnxAssetKey, number>;
    const byteLengths = {} as Record<OnnxAssetKey, number>;
    for (const asset of ONNX_ASSETS) {
      let adjusted = false;
      report(completedBytes, asset.label);
      const buffer = await fetchBinaryWithProgress(
        `${SUPERTONIC_HF_BASE_URL}/${asset.path}`,
        (loaded, total) => {
          if (!adjusted && total > 0) { estimatedTotal += total - asset.approxBytes; adjusted = true; }
          report(completedBytes + loaded, asset.label);
        },
        signal,
      );
      if (!adjusted) estimatedTotal += buffer.byteLength - asset.approxBytes;
      completedBytes += buffer.byteLength;
      byteLengths[asset.key] = buffer.byteLength;
      report(completedBytes, `Saving ${asset.label}`);
      chunkCounts[asset.key] = await saveAssetChunks(db, asset.key, buffer);
    }

    onProgress?.({ phase: 'saving', loaded: completedBytes, total: completedBytes, ratio: 0.99, currentFile: 'Finalizing local storage' });
    const manifest: StoredSupertonicManifest = {
      id: SUPERTONIC_MODEL_ID, config, unicodeIndexer, voiceStyles,
      chunkCounts, byteLengths, sizeBytes: completedBytes, installedAt: Date.now(),
    };
    const tx = db.transaction(IDB_MANIFEST_STORE, 'readwrite');
    tx.objectStore(IDB_MANIFEST_STORE).put(manifest);
    await idbTx(tx, 'Failed to store Supertonic 3 manifest in IndexedDB.');
  });

  onProgress?.({ phase: 'installed', loaded: completedBytes, total: completedBytes, ratio: 1 });
}

export async function loadTtsModelInstalled(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return false;
  return (await chrome.storage.local.get(SUPERTONIC_INSTALLED_STORAGE_KEY))[SUPERTONIC_INSTALLED_STORAGE_KEY] === true;
}

export async function saveTtsModelInstalled(installed: boolean): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SUPERTONIC_INSTALLED_STORAGE_KEY]: Boolean(installed) });
  }
}

export function subscribeTtsModelInstalled(onChange: (installed: boolean) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' && SUPERTONIC_INSTALLED_STORAGE_KEY in changes) {
      onChange(changes[SUPERTONIC_INSTALLED_STORAGE_KEY]?.newValue === true);
    }
  };
  try {
    const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
    if (!onChanged?.addListener) return () => {};
    onChanged.addListener(listener);
  } catch { return () => {}; }
  return () => { try { chrome.storage?.onChanged?.removeListener?.(listener); } catch { /* ignore */ } };
}
